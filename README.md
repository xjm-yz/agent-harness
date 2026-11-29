# agent-harness

一个最小可用的 Agent 运行框架：**会话状态 + 主循环 + 模型适配 + 工具注册表**。
四个部分通过接口解耦，可单独替换（换模型厂商只改 `src/core/llm/`）。

## 目录结构

```
src/core/session/          会话层：唯一持有可变会话状态的地方
  types.ts                 消息 / 工具 / 会话配置的数据契约（纯类型，可安全被任何模块导入）
  surface.ts               SessionSurface 会话门面（消息读写、状态流转、历史截断、快照）
  store.ts                 SessionStore：Cordis 服务 ctx.sessions，管理多个会话的生命周期
  context.ts               createSessionContext：根上下文 + 装载会话服务
  tool-history.ts          ToolHistory 工具调用记录器（参数、耗时、结果、错误）
  index.ts                 模块出口，只做转发，不写业务逻辑

src/core/agent-loop/       Agent 循环层：只依赖接口，不认识任何模型 SDK
  fork.ts                  runAgentLoop：思考 -> 调用工具 -> 回填结果 -> 继续思考
  preparation.ts           每轮组装 System Prompt（人设 + 工具清单 + 规则 + 额外指令）
  index.ts                 模块出口，对外暴露循环与 ModelClient / ToolRegistry 契约

src/core/llm/
  deepseek.ts              DeepSeek 适配层，实现 ModelClient（消息/工具协议转换）

src/core/tools/
  crawler.ts               fetchWebPage 工具实现
  index.ts                 工具定义 + 执行器 -> ToolRegistry

src/demo/crawler-demo.ts   端到端示例：抓取网页并总结（需要 DEEPSEEK_API_KEY）
src/demo/session-demo.ts   会话层最小示例：ctx.sessions.create + append（不联网）

docs/index.md              文档入口 + 「用 append() 追加 user 消息」
docs/session/index.md      会话层 API 参考（SessionStore / SessionSurface / 截断 / 状态机）
docs/session/assembler.md  流式输出装配层（BlockAssembler）设计；当前仍是非流式

tests/session.spec.ts       单元测试（node:test）：历史窗口、会话门面、Cordis 服务
```

## 模块依赖方向

```
demo ──> createSessionContext() ──> ctx.sessions（SessionStore 服务）
  │
  ├──> agent-loop ──> session（只 import type：读历史 / 写回消息）
  ├──> llm ─────────> 实现 ModelClient 契约
  └──> tools ───────> 实现 ToolRegistry 契约
```

- `session` 不认识 `llm` / `tools`，只存数据，并以 Cordis 服务 `ctx.sessions` 对外暴露；
- `agent-loop` 不 import 任何具体模型 SDK，便于注入假模型做单元测试；
- `llm` / `tools` 属于适配层，向上实现 `agent-loop` 定义的契约。

## 常用命令

```bash
pnpm install       # 安装依赖（Node 22，见 .nvmrc / .node-version）
pnpm typecheck     # tsc --noEmit 全量类型检查
pnpm test          # 运行 tests/ 下的 *.spec.ts（node:test）
pnpm demo:session  # 会话层最小示例（不联网）
pnpm demo:crawler  # 运行端到端示例（需要配置 DEEPSEEK_API_KEY）
```


## 环境变量

复制 `.env.example` 为 `.env` 并填入 key（`.env` 已被 `.gitignore` 忽略）：

```
DEEPSEEK_API_KEY=sk-xxx
```

## 一次请求的流程

1. 业务侧 `createSessionContext()` 拿到 `ctx.sessions`，`create()` 建会话后用
   `session.append({ role: 'user', content })` 写入用户输入；
2. `runAgentLoop` 每轮调用 `prepareContext`，组装 `[system, ...history]`；
3. `ModelClient.chat` 返回 `ModelReply`（自然语言 或 工具调用请求）；
4. 有工具调用：`ToolHistory.start` → 执行器 → `succeed/fail` → 以 `role=tool` 消息回填；
5. 没有工具调用：标记 `completed` 并返回最终回答。

## 文档

| 文档 | 内容 |
| --- | --- |
| [`docs/index.md`](./docs/index.md) | 文档入口，含「用 `append()` 追加 user 消息」完整指南 |
| [`docs/session/index.md`](./docs/session/index.md) | 会话层 API 参考：`ctx.sessions`、`SessionSurface`、截断规则、状态机 |
| [`docs/session/assembler.md`](./docs/session/assembler.md) | 流式输出装配层设计（BlockAssembler，尚未实现） |

## 开发约定

完整准则（检查点提交、文档同步、提交信息、ponytail 风格）见 [`CONTRIBUTING.md`](./CONTRIBUTING.md)。

- Node 版本锁定 22（`.nvmrc` / `.node-version` / `package.json` 的 `engines`），缩进与换行规则见 `.editorconfig`；
- 单元测试放在 `tests/*.spec.ts`，使用 `node:test` + `node:assert/strict`，通过 `pnpm test` 运行；
- 相对导入必须带 `.js` 后缀（`moduleResolution: NodeNext`）；
- 模块 `index.ts` 只做转发，业务脚本放在 `src/demo/` 等位置；
- 会话统一通过 `ctx.sessions`（Cordis 服务）获取，写入统一走 `append()`
  （`appendUser` / `appendAssistant` / `appendToolResult` 是简写），不要直接改 `session.messages`；
- 历史截断必须保证 `assistant(tool_calls)` 与 `tool` 消息成对出现，否则模型会报
  `tool_call_id` 不存在；
- 每轮 System Prompt 由 `agent-loop/preparation.ts` 重新组装，session 里不存 system 消息。
