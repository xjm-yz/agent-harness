# 流式输出装配层（BlockAssembler）

> **现状：尚未落地。** 当前 `DeepSeekModelClient.chat()` 发的是非流式请求
> （`ChatCompletionCreateParamsNonStreaming`），一次拿到完整 `choice.message`，
> 所以 `session.append*()` 直接收完整消息。本文描述接入流式后必须补上的装配层，
> 以及它对会话层接口的约束——代码落地前，这里只是设计约束，不是已实现行为。

## 问题：流式输出不是「一条消息」

模型流式返回（SSE）的特点：

- 正文按 token 分片：`delta.content` 每次只有一小段；
- 工具调用也分片：`delta.tool_calls[i].index` 标识「第几个调用」，`function.arguments`
  是**逐段拼接的 JSON 字符串**——首片通常只给 `id` + `name`，后续片只给 `arguments` 片段；
- 一次回复可能同时包含正文和多个工具调用；
- 网络中断时你会拿到半截 `arguments`，直接 `JSON.parse` 必然抛错。

而 `SessionMessage` 要求的是**完整、自洽的一条消息**：`content` 是完整字符串，
`tool_calls[].function.arguments` 是完整合法 JSON 字符串。否则下一轮请求会被协议层拒绝
（`tool_call_id` 找不到、参数解析失败）。

结论：中间需要一个状态机，把 chunk 流装配成「完整消息块」，再由上层写入会话。

## 分层

```text
SSE chunks ──► BlockAssembler ──► 完整 SessionMessage ──► session.append()
   (llm)          纯状态机              (装配产物)              (session)
```

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| `llm` | 发请求、解析 SSE、把厂商 chunk 归一化成 `StreamChunk` | 拼接、判断消息边界 |
| `BlockAssembler` | 累积分片、判断块结束、校验 JSON、产出完整消息 | 网络 IO、重试、写会话 |
| `session` | 存储、截断、读取 | 增量拼接 |

## 块（Block）的定义

**一个块 = 一次可以独立提交给 `session.append()` 的完整消息。**

| 块 | 产物 | 结束条件 |
| --- | --- | --- |
| 正文 | `{ role: 'assistant', content }` | 收到 `finish_reason` / 流结束 |
| 工具调用 | `{ role: 'assistant', content: null, tool_calls: [...] }` | 各 index 的 `arguments` 都能 parse 且收到 finish |
| 工具结果 | `{ role: 'tool', tool_call_id, name, content }` | 工具执行结束，由上层 `appendToolResult()` 写入，**不经过** assembler |

设计取舍：**一次模型回复只产出一条 assistant 消息**（正文与全部 `tool_calls` 合并在同一条）。
拆成多条会切断「tool 结果 → 父级 assistant」的配对，自动截断时更容易被裁散。

## 状态机

```text
        chunk.content
idle ─────────────────► text ──finish──► emit ──► idle
  │                      │
  │  chunk.toolCall      │ new index
  └──────────────────────┴──► tool_call(index=n) ──finish──► emit ──► idle
```

关键规则：

1. `delta.tool_calls[i].index` 是**块内序号**，不是数组下标；出现新 index 就开新槽位。
2. `id` / `name` 只在首片出现，后续片必须沿用已缓存的值（流式分片经常不回传）。
3. `arguments` 用**字符串累加**，不要在每片 parse；`finish` 时 parse 一次。
4. 流结束时若 parse 失败 → 该块判为 `invalid`，**不写入会话**：宁可本轮报错，也不要写半截 JSON。
5. 正文与工具调用可同时存在：`content` 保留正文，`tool_calls` 保留调用列表，合并成一条交出去。

## 契约草案（代码尚未实现）

```ts
// 由 llm 层产出的归一化分片，屏蔽厂商差异
export interface StreamChunk {
  /** 正文增量 */
  content?: string;
  /** 工具调用增量 */
  toolCall?: {
    index: number;
    id?: string;
    name?: string;
    /** 片段，不是完整 JSON */
    arguments?: string;
  };
  /** 'stop' | 'tool_calls' | 'length' … */
  finishReason?: string;
}

export class BlockAssembler {
  /** 追加一个分片；若本次刚好装配完成一个块就返回它，否则返回 null */
  push(chunk: StreamChunk): SessionMessage | null;

  /** 流结束：冲刷未完成的块；JSON 非法时返回 null（原因通过 error 暴露） */
  finish(): SessionMessage | null;
}
```

为什么 `push()` 返回消息而不是回调？写入会话的时机应由调用方决定
（先落库再 emit，或先 emit 再落库），状态机保持纯函数式、可单测、不持有 session 引用。

## 对会话层的影响

- **接口不变**：`append()` 接收的仍是完整 `SessionMessage`，assembler 只是它的上游；
- 流式模式下**禁止每个 chunk 都调 `appendAssistant()`**——那会把一条回复拆成几百条历史消息，
  直接撑爆 `maxHistoryMessages`；
- 增量渲染（打字机效果）用事件流驱动，不要用 `getHistory()` 轮询。

## 落地顺序（TODO）

1. `src/core/llm/deepseek.ts` 增加 `chatStream()`：`stream: true`，逐 chunk 归一化成 `StreamChunk`；
2. 新增 `src/core/session/assembler.ts` 实现 `BlockAssembler`，先写四类单测：
   纯文本、多工具调用交错、`arguments` 非法、流中断；
3. `src/core/agent-loop/fork.ts` 增加流式分支：边 `push` 边 emit 增量事件，块完成时 `session.append()`；
4. 回头更新本文「现状」段落与 [session/index.md](./index.md) 的衔接表。

## 与现有代码的对应关系

| 本文概念 | 现有代码 |
| --- | --- |
| 装配产物（完整消息） | `SessionMessage`（`src/core/session/types.ts`） |
| 写入入口 | `SessionSurface.append()`（`src/core/session/surface.ts`） |
| 非流式基线 | `DeepSeekModelClient.chat()`（`src/core/llm/deepseek.ts`） |
| 事件流 | `AgentLoopEvent`（`src/core/agent-loop/fork.ts`） |
| 历史窗口裁剪 | `selectHistoryWindow()`（与流式无关，但同样受配对约束） |
