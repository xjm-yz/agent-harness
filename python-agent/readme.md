# Python 交互式搜索 Agent

复刻 agent-harness 的 web-search 效果：用户提问 → LLM 生成多条搜索 query → Tavily 并行搜索 → DeepSeek 汇总结果回答。

## 特性
- `> ` 提示符的交互式终端；`/help` 查看帮助，`Ctrl+C` 退出。
- `web_search` 工具：发起时黄色打印 `web-search {"query": "xxx"}`，完成后绿色打印 `web-search 耗时 xxms`。
- 原生工具调用循环（OpenAI 兼容 `tools` / `tool_calls`），**不使用 MCP**；同一轮多个 query 用线程池并行搜索。
- 密钥全部从环境变量读取，不硬编码。
- 每轮对话自动保存到 `session.json`，下次启动自动恢复。

## 依赖
- `requests`、`tavily-python`

## 安装
```bash
pip install -r requirements.txt
```

## 配置（环境变量）
| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 是 | DeepSeek 密钥 |
| `TAVILY_API_KEY` | 是 | Tavily 密钥 |
| `DEEPSEEK_MODEL` | 否 | 默认 `deepseek-chat` |
| `DEEPSEEK_BASE_URL` | 否 | 默认 `https://api.deepseek.com` |

可直接 `export`，也可复制 `.env.example` 为 `.env`（脚本启动时自动读取）：
```bash
cp .env.example .env
# 编辑 .env 填入真实密钥
```

## 运行
```bash
python agent.py
```
示例：
```
> 最近有哪些值得关注的 AI Agent 框架？
web-search {"query": "2025 AI Agent framework comparison"}
web-search {"query": "open source agent framework latest"}
web-search 耗时 812ms
web-search 耗时 903ms
...（DeepSeek 汇总回答）
```

`session.json` 结构：
```json
{
  "updated_at": "2026-11-23T17:20:00+08:00",
  "model": "deepseek-chat",
  "messages": [ { "role": "user", "content": "..." }, { "role": "assistant", "content": "..." } ]
}
```
（工具中间消息会在下次启动时被裁剪，只保留到最后一次完整回答，避免残留半截工具链。）