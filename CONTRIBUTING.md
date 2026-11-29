# 开发准则（CONTRIBUTING）

本文件面向所有参与本仓库开发的人与 AI 助手，规则与 [`AGENTS.md`](./AGENTS.md) 保持一致，
两者冲突时以本文件为准，并同步修正 `AGENTS.md`。

## 1. 改动前先建检查点

- 每次动手改代码前，先执行一次 `git commit` 作为检查点；工作区干净时，当前 `HEAD` 本身就是检查点，无需制造空提交。
- 检查点提交信息建议使用 `chore: checkpoint before <本次要做的改动>`。
- 一次提交只做一件事：检查点提交与业务改动分开，方便回滚。

```bash
git status                 # 确认工作区状态
git add -A && git commit -m "chore: checkpoint before <改动描述>"
```

## 2. 改代码必须同步文档

代码变更与文档、配置是同一次改动的组成部分，不允许分离提交：

| 改动内容 | 必须同步的位置 |
| --- | --- |
| 目录结构 / 模块职责 | `README.md` 的「目录结构」「模块依赖方向」，以及 `docs/session/index.md` 的「文件结构」 |
| 会话读写 API / 用法 | `docs/index.md`（`append()` 指南）与 `docs/session/index.md`（方法表） |
| 脚本、依赖、Node 版本 | `package.json`、`README.md` 的「常用命令」，以及 `.nvmrc` / `.node-version` |
| 环境变量 | `.env.example`（含注释说明）与 `README.md` 的「环境变量」 |
| 对外契约（类型 / 接口） | `src/core/**/types.ts` 的注释与对应模块文档段 |
| 开发流程与规则 | `CONTRIBUTING.md` 与 `AGENTS.md` |

文档里出现的命令必须能真实跑通；过期说明等同于缺陷。新增示例时优先在 `src/demo/` 落地一个可运行文件，
再在文档里引用它（例如 `pnpm demo:session` 对应 `src/demo/session-demo.ts`）。

## 3. 依赖与运行环境

- 统一使用 **pnpm** 管理依赖：`pnpm add` / `pnpm add -D` / `pnpm install`；不要用 `npm` 或 `yarn` 安装依赖，避免产生 `package-lock.json` / `yarn.lock` 这类冲突锁文件。
- Node 版本锁定 **22**（见 `.nvmrc`、`.node-version` 与 `package.json` 的 `engines`）；升级 Node 需同步修改这三处。
- 不要提交 `node_modules/`、`.local/`、`.env` 等已被 `.gitignore` 忽略的内容。

```bash
pnpm install
pnpm typecheck
pnpm test
```

## 4. 代码风格：ponytail 风格

「ponytail」= 像马尾辫一样简单利落：**能短不长，能删不加，保持最小、清晰、可维护**。

- 最小实现：只为当前需求写代码，不为想象中的未来预留抽象层与配置项。
- 单一职责：一个文件、一个函数只做一件事；模块入口 `index.ts` 只做转发。
- 显式优先：类型写清楚，避免 `any`；函数命名直述行为，不写需要注释才能看懂的技巧代码。
- 少即是多：能复用已有工具函数就不新写；能用标准库就不引第三方依赖。
- 改动可读：提交 diff 应当短小、聚焦，便于 review 与回滚。
- 保持整洁：不留注释掉的死代码、调试输出与临时脚本（临时脚本请放 `.local/`，不要入库）。

## 5. 测试

- 单元测试放在 `tests/`，文件名统一 `*.spec.ts`，使用 Node 内置的 `node:test` + `node:assert/strict`。
- 测试只依赖公开接口，优先覆盖纯函数与状态机边界（例如历史截断的配对规则），不触网、不依赖真实模型。
- 新增功能与修复缺陷都应带上对应的测试用例，并保证 `pnpm test` 全绿。

```bash
pnpm test          # tsx --test "tests/**/*.spec.ts"
pnpm typecheck     # tsc --noEmit
```

## 6. 提交信息

采用 Conventional Commits 前缀，正文说明「为什么改」：

```
feat(core): 新增会话快照能力
fix(session): 修复历史截断后 tool 消息孤立的问题
chore: checkpoint before <改动描述>
docs: 补充 Node 版本锁定说明
```
