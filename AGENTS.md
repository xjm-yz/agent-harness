# 项目约定

完整开发准则见 [`CONTRIBUTING.md`](./CONTRIBUTING.md)，本文件只保留要点。

## 开发须知
- 每次改动前，先创建一个 Git commit 作为检查点。
- 修改代码时，必须同步更新受影响的文档和配置。
- 代码开发过程中，必须持续对齐项目产品需求。
- 代码风格采用 ponytail 风格：保持最小、清晰、可维护（能短不长，能删不加）。

## 依赖与环境
- 使用 pnpm 管理依赖。
- Node 版本锁定 22，见 `.nvmrc` / `.node-version` / `package.json` 的 `engines`。

## 文档
- 使用文档位于 `docs/`，入口 `docs/index.md`；会话层参考 `docs/session/index.md`。
- 文档中的代码与命令必须能真实跑通（示例对应 `src/demo/*.ts` 与 `package.json` 的脚本）。

## 测试
- 单元测试位于 `tests/`，文件名 `*.spec.ts`，使用 Node 内置 `node:test`。
- 改动后至少运行 `pnpm test` 与 `pnpm typecheck`。
