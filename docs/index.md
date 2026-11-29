# 文档入口

`agent-harness` 是一个分层的 Agent 运行时，由 `session`（状态）、`llm`（模型适配）、`tools`（能力）、
`agent-loop`（编排）四部分组成。本目录按模块放使用说明与设计说明。

| 文档 | 说明 |
| --- | --- |
| [session/index.md](./session/index.md) | 会话层参考：`ctx.sessions` 服务、`SessionSurface` 门面、消息读写、截断与状态机 |
| [session/assembler.md](./session/assembler.md) | 流式输出装配层（`BlockAssembler`）设计说明；当前模型调用仍是一次性返回 |

可运行示例：

```bash
pnpm demo:session   # 会话层最小示例，不联网
pnpm demo:crawler   # 完整 Agent（抓取网页并总结），需要 DEEPSEEK_API_KEY
```

## 30 秒上手

会话层只有三步：**拿到上下文 → 创建会话 → 追加消息**。

```ts
import { createSessionContext } from './src/core/session/index.js';

// 1. 根上下文：装载会话服务 ctx.sessions（Cordis 插件，await 之后才可用）
const ctx = await createSessionContext();

// 2. 创建会话：不传 id 会自动生成 UUID
const session = ctx.sessions.create({
  id: 'chat-1',
  systemPrompt: '你是一个简洁的中文助手。',
});

// 3. 追加一条 user 消息
session.append({ role: 'user', content: '你好，请介绍一下会话层负责什么。' });

console.log(session.getHistory()); // [{ role: 'user', content: '你好，请介绍一下会话层负责什么。' }]
```

上面的代码与 `src/demo/session-demo.ts` 等价，可直接运行 `pnpm demo:session` 对照输出。
（`import` 路径按你的文件位置调整；示例文件位于 `src/demo/`，所以它写的是 `../core/session/index.js`。）

## 用 `append()` 追加 user 消息

### 为什么只有一个写入口

`session.append()` 是会话层唯一的写入口，所有角色都走它。原因是消息字段之间存在**配对约束**：

- `role: 'tool'` 的消息必须带 `tool_call_id`，且前面必须已经有对应 `assistant.tool_calls`；
- `role: 'assistant'` 的 `content` 只发起工具调用时可以是 `null`，其它角色都应有文本；
- 一旦外部绕过入口直接改数组，很容易写出「孤立 tool 消息」，OpenAI 协议会直接报错。

所以统一入口在写入时一并完成：浅拷贝、刷新 `updatedAt`、按 `maxHistoryMessages` 自动截断。

### 签名

```ts
append(message: SessionMessage): SessionMessage
```

`SessionMessage` 字段：

| 字段 | 类型 | 适用角色 | 说明 |
| --- | --- | --- | --- |
| `role` | `'system' \| 'user' \| 'assistant' \| 'tool'` | 全部 | 消息角色 |
| `content` | `string \| null` | 全部 | 文本内容；assistant 仅发起工具调用时为 `null` |
| `tool_calls` | `ToolCall[]`（可选） | assistant | 模型请求调用的工具 |
| `tool_call_id` | `string`（可选） | tool | 对应哪一次工具调用 |
| `name` | `string`（可选） | tool | 工具名，便于日志排查 |

一条 **user 消息**只需要两个字段：

```ts
const stored = session.append({ role: 'user', content: '帮我查一下今天北京的天气' });
```

`content` 类型上允许 `null`（这样才能表达 assistant 的工具调用消息），但 user 消息**不要**传 `null`：
模型侧会把它兜底成空串，等于让模型猜你在问什么。

### 示例 1：单轮

```ts
const session = ctx.sessions.create({ id: 'single-turn' });

session.append({ role: 'user', content: '把「你好」翻译成英文。' });
session.append({ role: 'assistant', content: 'Hello.' });

console.log(session.size);        // 2
console.log(session.getHistory()); // [{ role: 'user', ... }, { role: 'assistant', ... }]
```

### 示例 2：多轮

```ts
session.append({ role: 'user', content: '用一句话解释什么是 Agent。' });
session.append({
  role: 'assistant',
  content: 'Agent 是能调用工具、分步完成目标并自行判断何时结束的程序。',
});
session.append({ role: 'user', content: '那 session 层在 Agent 里负责什么？' });

for (const message of session.getHistory()) {
  console.log(`${message.role}: ${message.content}`);
}
```

等价写法（更短，省掉手写 `role`）：

```ts
session.appendUser('用一句话解释什么是 Agent。');
session.appendAssistant('Agent 是能调用工具、分步完成目标并自行判断何时结束的程序。');
session.appendUser('那 session 层在 Agent 里负责什么？');
```

### 示例 3：工具调用链（必须成对写入）

模型请求调用工具时，`assistant` 消息带 `tool_calls`；工具执行完把结果以 `role: 'tool'` 回填。
两者**必须成对**，而且 `tool_call_id` 要与上面那条 assistant 消息里的 `id` 一致：

```ts
const call = {
  id: 'call_1',
  type: 'function' as const,
  function: { name: 'fetchWebPage', arguments: '{"url":"https://example.com"}' },
};

session.append({ role: 'assistant', content: null, tool_calls: [call] });
session.append({
  role: 'tool',
  tool_call_id: call.id,
  name: call.function.name,
  content: '（网页正文）',
});
```

或者用封装好的方法，`tool_call_id` / `name` 自动从 `call` 里取，少写两个字段、不会写错：

```ts
session.append({ role: 'assistant', content: null, tool_calls: [call] });
session.appendToolResult(call, '（网页正文）'); // 与上面的 tool 消息二选一，别两条都写
```

### 写入之后发生了什么

1. **拷贝**：入参被浅拷贝，`tool_calls` 逐项拷贝，返回的是入库副本；之后改你手里那个对象不影响会话。
2. **时间戳**：`updatedAt` 刷新（`snapshot()` 里能看到）。
3. **自动截断**：超过 `maxHistoryMessages`（默认 30，最小 2）时立刻裁到窗口大小；
   若窗口第一条是 `tool` 消息（父级 assistant 已被裁掉），它也会一起丢掉。

### 读回历史

| 用法 | 行为 | 场景 |
| --- | --- | --- |
| `session.getHistory(limit?)` | 深拷贝 + 窗口裁剪（剔除孤立 tool 消息） | 发给模型、跨模块传递 |
| `session.messages` | 只读视图，**不拷贝** | 日志、调试；不要直接 `push` / `splice` |
| `session.snapshot()` | 整个会话的深拷贝（含工具调用记录） | 落盘、埋点、UI 展示 |

`getHistory()` 默认按会话配置的 `maxHistoryMessages` 取，可以临时传更小的值：

```ts
const recent = session.getHistory(10); // 只取最近 10 条
```

### 常见坑

| 现象 | 原因 / 处理 |
| --- | --- |
| `Cannot read properties of undefined (reading 'create')` | 没 `await` 插件加载：`await createSessionContext()` 或 `await ctx.plugin(SessionStore)` 之后才能用 `ctx.sessions` |
| `会话 id 已存在：xxx` | `ctx.sessions.create()` 不允许覆盖已有会话，先 `ctx.sessions.delete(id)` 或换 id |
| 模型报错找不到 `tool_call_id` | 手写了 `role: 'tool'` 却没先写带 `tool_calls` 的 assistant 消息 |
| 历史条数比写入的少 | 触发了自动截断（`maxHistoryMessages`，或 `truncateHistory()` 显式调用） |

### 边界：`append` 不写 system 消息

会话只保存「对话消息」，**不保存 System Prompt**。System Prompt 依赖本次注册了哪些工具，
由 `agent-loop/preparation.ts` 的 `prepareContext()` 每轮重新组装，顺序固定为 `[system, ...history]`
再交给模型。详见 [session/index.md](./session/index.md)。
