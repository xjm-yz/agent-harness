# session 模块参考

会话层负责「一次对话的全部状态」：消息历史、运行状态、工具调用记录、会话配置。它是整个运行时的
**最底层**——不 import 任何其它 core 模块，只被上层取用。

```text
demo
 ├─► createSessionContext() ──► ctx.sessions.create() ──► session
 └─► runAgentLoop(session, modelClient, toolRegistry)
        ├─► agent-loop/preparation.ts  读 session.getHistory() 组装 [system, ...history]
        ├─► agent-loop/fork.ts         写回 session.appendAssistant / appendToolResult
        └─► llm（ModelClient 实现，DeepSeek）

tools ──► 只 import type { ToolDefinition }（不反向依赖 agent-loop）
```

## 文件结构

| 文件 | 内容 | 是否持有可变状态 |
| --- | --- | --- |
| `types.ts` | 纯类型与数据契约（`SessionMessage` / `Session` / `SessionConfig` …） | 否 |
| `surface.ts` | `SessionSurface` 会话门面、`selectHistoryWindow`、默认常量 | **是**（唯一） |
| `store.ts` | `SessionStore`（Cordis 服务 `sessions`） | 是（会话表） |
| `context.ts` | `createSessionContext()`：根上下文 + 装载会话服务 | 否 |
| `tool-history.ts` | `ToolHistory` 工具调用记录器 | 是（记录数组） |

所有导出汇总在 `src/core/session/index.ts`，其它模块只从这个入口导入。

## Cordis 集成

`SessionStore` 继承 `Service` 并以 `sessions` 为服务名注册：

```ts
export class SessionStore extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sessions');                  // 挂到 ctx.sessions
    ctx.effect(() => () => this.clear());     // fiber 卸载时清空会话
  }
}
```

`store.ts` 里同时做了模块类型增强，所以 `ctx.sessions` 是有类型的：

```ts
declare module '@deepseek-ai/cordis' {
  interface Context {
    sessions: SessionStore;
  }
}
```

### 三种加载方式

**1. 直接用工厂（业务入口推荐）**

```ts
const ctx = await createSessionContext();
const session = ctx.sessions.create({ systemPrompt: '你是简洁的中文助手。' });
```

**2. 自己掌控上下文（还要注册其它插件时）**

```ts
import { Context } from '@deepseek-ai/cordis';
import { SessionStore } from './src/core/session/index.js';

const ctx = new Context();
await ctx.plugin(SessionStore);
```

**3. 其它插件声明依赖（Cordis 负责加载顺序）**

```ts
ctx.plugin({
  name: 'chat-consumer',
  inject: ['sessions'],          // sessions 就绪后才执行 apply
  apply(ctx) {
    const session = ctx.sessions.create({ id: 'from-plugin' });
    session.append({ role: 'user', content: '由插件写入的消息' });
  },
});
await ctx.plugin(SessionStore);  // 后注册也没问题，consumer 会等
```

`inject` 让加载顺序由依赖关系决定，不用手工排序；`tests/session.spec.ts` 里有对应用例。

> ⚠️ `ctx.plugin()` 是异步的：必须 `await` 之后 `ctx.sessions` 才存在。这也是
> `createSessionContext()` 返回 `Promise<Context>` 的原因——不隐藏这个约束。

### 生命周期

插件卸载（`ctx.registry.delete(SessionStore)` 或父 fiber 销毁）时：

1. `sessions` 服务从 `ctx` 上移除；
2. `ctx.effect` 里的清理函数执行 `clear()`，会话表清空。

测试之间不会串状态，业务侧也不需要手动清理。

## `SessionStore` API

| 成员 | 签名 | 说明 |
| --- | --- | --- |
| `create` | `create(config?: SessionConfig): SessionSurface` | 创建并纳入仓库；`id` 重复时**抛错**，避免静默覆盖历史 |
| `get` | `get(id: string): SessionSurface \| undefined` | 按 id 查找 |
| `list` | `list(): readonly SessionSurface[]` | 全部会话，按创建顺序 |
| `delete` | `delete(id: string): boolean` | 移除会话，返回是否真的删了 |
| `clear` | `clear(): void` | 清空全部会话（卸载时自动调用） |
| `size` | `number` | 会话数量 |

## `SessionSurface` API

### 只读属性

| 成员 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `string` | 会话 id（未指定则自动 UUID） |
| `status` | `SessionStatus` | 当前运行状态 |
| `config` | `Readonly<ResolvedSessionConfig>` | 补全默认值后的配置 |
| `size` | `number` | 当前消息条数 |
| `messages` | `readonly SessionMessage[]` | 消息只读视图（不拷贝，别改） |
| `toolHistory` | `ToolHistory` | 工具调用记录器 |

### 方法

| 方法 | 签名 | 说明 |
| --- | --- | --- |
| `append` | `(message: SessionMessage) => SessionMessage` | **唯一写入口**：浅拷贝 + 刷新时间 + 自动截断 |
| `appendUser` | `(content: string) => SessionMessage` | `append({ role: 'user', content })` 的简写 |
| `appendAssistant` | `(content: string \| null, toolCalls?: ToolCall[]) => SessionMessage` | 模型回复；只发起工具调用时 `content` 传 `null` |
| `appendToolResult` | `(toolCall: ToolCall, content: string) => SessionMessage` | 工具结果，自动填 `tool_call_id` / `name` |
| `getHistory` | `(limit?: number) => SessionMessage[]` | 深拷贝 + 窗口裁剪，默认用 `config.maxHistoryMessages` |
| `truncateHistory` | `(limit?: number) => number` | 就地裁剪，返回被裁掉的条数 |
| `setStatus` | `(status: SessionStatus) => void` | 状态流转并刷新 `updatedAt` |
| `setMetadata` | `(key: string, value: unknown) => void` | 写一个元数据字段 |
| `snapshot` | `() => Session` | 整个会话的深拷贝（含工具调用记录） |
| `reset` | `() => void` | 清空消息 / 工具记录 / 元数据，回到 `idle` |

用法示例见 [文档入口](../index.md#用-append-追加-user-消息)。

## 自动截断与窗口裁剪

`selectHistoryWindow(messages, limit)` 是纯函数，`getHistory()` 与 `truncateHistory()` 共用它：

```ts
import { selectHistoryWindow } from '../src/core/session/index.js';

const history = [
  { role: 'user', content: '抓取 example.com' },
  { role: 'assistant', content: null, tool_calls: [call] },
  { role: 'tool', tool_call_id: 'call_1', content: '（网页正文）' },
];

selectHistoryWindow(history, 3); // 三条都保留
selectHistoryWindow(history, 1); // => []：只剩工具结果，父级 assistant 已被裁掉
```

规则：

1. 从尾部取最近 `limit` 条（`limit <= 0` 直接返回空数组）；
2. 若窗口第一条是 `tool` 消息，说明父级 `assistant(tool_calls)` 已被裁掉，逐条丢弃，
   直到窗口以非 `tool` 消息开头；
3. `SessionSurface` 把 `maxHistoryMessages` 的下限钳到 `2`（`MIN_HISTORY_MESSAGES`），
   避免窗口小到装不下一次「调用 + 结果」。

## 状态机

```text
idle ──► preparing ──► thinking ──► tool_calling ──┐
                          ▲                        │
                          └────────────────────────┘
                          │
                          ├──► completed
                          └──► failed
```

| 状态 | 含义 |
| --- | --- |
| `idle` | 空闲，等待用户输入（新建 / `reset()` 后） |
| `preparing` | 正在组装 System Prompt 与上下文 |
| `thinking` | 等待模型返回 |
| `tool_calling` | 正在执行工具 |
| `completed` | 本轮完成 |
| `failed` | 模型调用失败或达到循环上限 |

状态只由 `setStatus()` 修改，`agent-loop/fork.ts` 是唯一驱动方；会话层不判断「下一步该做什么」。

## 配置与默认值

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `id` | `randomUUID()` | 会话标识；重复会被 `SessionStore.create` 拒绝 |
| `systemPrompt` | `DEFAULT_SESSION_PROMPT` | 人设；每轮由 `prepareContext()` 拼上工具清单后发送 |
| `maxHistoryMessages` | `30`（`DEFAULT_MAX_HISTORY_MESSAGES`） | 保留条数，最低 `2` |
| `model` | `deepseek-chat`（`DEFAULT_MODEL`） | 透传给 LLM 适配层 |
| `metadata` | `{}` | 业务自定义字段 |

```ts
const session = ctx.sessions.create({
  id: 'chat-1',
  systemPrompt: '你是一个抓取网页并总结的信息助手。',
  maxHistoryMessages: 20,
  model: 'deepseek-chat',
  metadata: { userId: 'u-1', channel: 'cli' },
});

session.setMetadata('traceId', 'trace-42');
console.log(session.snapshot().metadata); // { userId: 'u-1', channel: 'cli', traceId: 'trace-42' }
```

## `ToolHistory` API

记录「模型要调什么、参数是什么、耗时多久、结果如何」，与消息历史分开保存
（耗时、错误栈对模型没用，混进上下文只会浪费 token）。

| 方法 | 说明 |
| --- | --- |
| `start(call)` | 执行前落一条 `pending`；参数 JSON 非法时 `arguments` 记 `null`，不抛错 |
| `succeed(callId, result)` | 补结果与耗时 |
| `fail(callId, error)` | 补错误信息与耗时 |
| `get(callId)` | 按 `callId` 查单条 |
| `getAll()` / `getAllCopy()` | 只读视图 / 深拷贝 |
| `getLatest(limit = 5)` | 最近 n 条（深拷贝） |
| `toSummary(limit = 5)` | 文本摘要，可直接打印或注入上下文 |
| `clear()` | 清空（`reset()` 会调用） |
| `size` | 记录条数 |

`toSummary()` 输出形如：

```text
- [success] fetchWebPage({"url":"https://example.com"}) -> 3000 字符 (128ms)
- [error] fetchWebPage({"url":""}) -> 参数错误：缺少 url 字段 (2ms)
```

## 与上下层的衔接

| 场景 | 入口 |
| --- | --- |
| 每轮请求前组装 `[system, ...history]` | `agent-loop/preparation.ts` 的 `prepareContext(session, { tools })` |
| 写回模型回复 | `session.appendAssistant(reply.content, reply.toolCalls)` |
| 写回工具结果 | `session.appendToolResult(call, output)` |
| 生成「历史行为回顾」消息 | `agent-loop/preparation.ts` 的 `buildToolHistoryMessage(session)` |

会话层不知道模型是谁、工具怎么执行，只提供状态与读写接口。

## 示例与测试

- 最小可运行示例：`src/demo/session-demo.ts`（`pnpm demo:session`，不联网）
- 完整 Agent 示例：`src/demo/crawler-demo.ts`（`pnpm demo:crawler`，需要 `DEEPSEEK_API_KEY`）
- 单元测试：`tests/session.spec.ts`（`pnpm test`）
- 流式输出装配层设计：[assembler.md](./assembler.md)
