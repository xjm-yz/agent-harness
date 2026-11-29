#!/usr/bin/env python3
"""
交互式终端 Agent：LLM 生成多条搜索 query -> Tavily 并行搜索 -> DeepSeek 汇总回答。

依赖：requests、tavily-python
密钥：全部来自环境变量（DEEPSEEK_API_KEY、TAVILY_API_KEY）
运行：python agent.py
"""

import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

import requests
from tavily import TavilyClient


def load_dotenv(path=".env"):
    """极简 .env 读取：KEY=VALUE 逐行写入环境变量（已存在的环境变量优先）。"""
    try:
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip("'\""))


load_dotenv()

DEEPSEEK_BASE_URL = os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com").rstrip("/")
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "deepseek-chat")
SESSION_FILE = Path("session.json")
MAX_STEPS = 6
MAX_RESULTS = 5
CONTENT_LIMIT = 800

YELLOW = "\033[33m"
GREEN = "\033[32m"
RESET = "\033[0m"

SYSTEM_PROMPT = """你是一个联网搜索助手。你可以调用 web_search 工具搜索互联网。

要求：
1. 面对需要最新信息的问题，先发起搜索再回答。请在【一次回复里并行发起 2-4 个】不同角度的查询（多个 tool_calls），不要一次只搜一个。
2. 查询要具体、互补，例如分别覆盖：核心事实、对比/数据、最新进展。
3. 拿到搜索结果后，用中文直接回答用户，合并去重，并标注引用来源 URL。
4. 如果结果不足以回答，可以再发起一轮搜索；不需要搜索的闲聊直接回答。
"""

WEB_SEARCH_TOOL = {
    "type": "function",
    "function": {
        "name": "web_search",
        "description": "用 Tavily 搜索互联网。一次回答可并行发起多个不同角度的查询。",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "搜索关键词，尽量具体"},
            },
            "required": ["query"],
        },
    },
}

HELP_TEXT = """可用命令：
  /help    显示本帮助
  Ctrl+C   退出（自动保存 session.json）

直接输入问题即可，例如：最近有哪些值得关注的 AI Agent 框架？"""

_tavily_client = None


def colorize(text, color):
    return f"{color}{text}{RESET}" if sys.stdout.isatty() else text


def get_tavily_client():
    global _tavily_client
    if _tavily_client is None:
        api_key = os.environ.get("TAVILY_API_KEY")
        if not api_key:
            raise RuntimeError("缺少 TAVILY_API_KEY 环境变量")
        _tavily_client = TavilyClient(api_key=api_key)
    return _tavily_client


def deepseek_chat(messages):
    """调用 DeepSeek Chat Completions，返回 assistant message 字典。"""
    api_key = os.environ.get("DEEPSEEK_API_KEY")
    if not api_key:
        raise RuntimeError("缺少 DEEPSEEK_API_KEY 环境变量")

    payload = {
        "model": DEEPSEEK_MODEL,
        "messages": messages,
        "tools": [WEB_SEARCH_TOOL],
        "tool_choice": "auto",
    }
    response = requests.post(
        f"{DEEPSEEK_BASE_URL}/chat/completions",
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        json=payload,
        timeout=120,
    )
    if response.status_code >= 400:
        raise RuntimeError(f"DeepSeek 请求失败 {response.status_code}: {response.text[:300]}")
    return response.json()["choices"][0]["message"]


def run_search(query):
    """执行一次 Tavily 搜索，完成后绿色打印耗时。"""
    started = time.perf_counter()
    ok, error = True, ""
    try:
        data = get_tavily_client().search(query=query, max_results=MAX_RESULTS, search_depth="basic")
        results = data.get("results") or []
        if not results:
            return "没有搜索到结果。"
        blocks = []
        for index, item in enumerate(results, 1):
            content = (item.get("content") or "").replace("\n", " ").strip()
            blocks.append(
                f"[{index}] {item.get('title', '')}\nURL: {item.get('url', '')}\n{content[:CONTENT_LIMIT]}"
            )
        return "\n\n".join(blocks)
    except Exception as exc:  # 工具失败也要回填给模型，不能中断循环
        ok, error = False, str(exc)
        return f"搜索失败：{error}"
    finally:
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        suffix = "" if ok else f"（失败：{error[:80]}）"
        print(colorize(f"web-search 耗时 {elapsed_ms}ms{suffix}", GREEN), flush=True)


def execute_tool_calls(tool_calls):
    """并行执行本轮全部工具调用，返回 tool 消息列表（顺序与调用一致）。"""
    jobs = []
    for call in tool_calls:
        raw = call["function"].get("arguments") or "{}"
        try:
            args = json.loads(raw)
        except json.JSONDecodeError:
            args = {}
        query = str(args.get("query", "")).strip()
        if call["function"]["name"] != "web_search" or not query:
            jobs.append((call, None))
            continue
        print(colorize(f"web-search {json.dumps({'query': query}, ensure_ascii=False)}", YELLOW), flush=True)
        jobs.append((call, query))

    outputs = {}
    pending = [(call, query) for call, query in jobs if query]
    if pending:
        with ThreadPoolExecutor(max_workers=len(pending)) as pool:
            futures = {pool.submit(run_search, query): call["id"] for call, query in pending}
            for future in as_completed(futures):
                outputs[futures[future]] = future.result()

    messages = []
    for call, query in jobs:
        content = outputs.get(call["id"], "搜索失败") if query else "未知工具或缺少 query"
        messages.append({"role": "tool", "tool_call_id": call["id"], "content": content})
    return messages


def answer(conversation):
    """原生工具调用循环：模型思考 -> 并行工具 -> 回填结果 -> 继续思考。"""
    for _ in range(MAX_STEPS):
        message = deepseek_chat(conversation)
        assistant = {"role": "assistant", "content": message.get("content")}
        calls = message.get("tool_calls") or []
        if calls:
            assistant["tool_calls"] = calls
        conversation.append(assistant)

        if not calls:
            return message.get("content") or ""
        conversation.extend(execute_tool_calls(calls))
    return "（已达到最大工具调用步数，未能完成回答）"


def save_session(history):
    """把对话历史写入 session.json（跳过 system 消息）。"""
    data = {
        "updated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "model": DEEPSEEK_MODEL,
        "messages": history,
    }
    try:
        SESSION_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError as error:
        print(f"警告：session.json 保存失败（{error}）", file=sys.stderr)


def load_session():
    """读取历史，只保留到最近一次完整回答为止，避免残留半截工具链。"""
    if not SESSION_FILE.exists():
        return []
    try:
        messages = json.loads(SESSION_FILE.read_text(encoding="utf-8")).get("messages") or []
    except (OSError, json.JSONDecodeError):
        print("警告：session.json 无法解析，已忽略。", file=sys.stderr)
        return []

    cutoff = -1
    for index, message in enumerate(messages):
        if message.get("role") == "assistant" and not message.get("tool_calls"):
            cutoff = index
    return messages[: cutoff + 1] if cutoff >= 0 else []


def main():
    history = load_session()
    conversation = [{"role": "system", "content": SYSTEM_PROMPT}] + history

    print(f"搜索 Agent 已启动（模型 {DEEPSEEK_MODEL}）。输入 /help 查看帮助，Ctrl+C 退出。")
    if history:
        print(f"已恢复上次会话（{len(history)} 条消息）。")

    while True:
        try:
            question = input("> ").strip()
        except (KeyboardInterrupt, EOFError):
            save_session(conversation[1:])
            print("\n已退出。")
            return

        if not question:
            continue
        if question == "/help":
            print(HELP_TEXT)
            continue

        conversation.append({"role": "user", "content": question})
        save_session(conversation[1:])
        try:
            reply = answer(conversation)
        except KeyboardInterrupt:
            save_session(conversation[1:])
            print("\n已退出。")
            return
        except Exception as error:
            print(f"出错了：{error}")
            continue

        print(reply)
        save_session(conversation[1:])


if __name__ == "__main__":
    main()