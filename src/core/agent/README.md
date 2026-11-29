# agent 模块

Agent 层的职责是「把会话、模型、工具组装成一个可被调度的 Agent」，并对外提供统一的注册与分发入口。
模块内按单一职责拆成五个文件：

```text
index.ts           统一出口 + AgentRegistry（Cordis 服务 ctx.agents）
model-selection.ts 依据 Agent 配置 / 任务特征挑选模型
projection.ts      把 Agent 定义投影成运行期可直接消费的视图
dispatch.ts        接收请求，选出 Agent 并交给它执行
types.ts           纯类型与数据契约（不含运行时代码）
```

> 下文代码片段用于说明机制，具体签名以各文件实现为准。

## AgentRegistry 如何提供 `ctx.agents`

`AgentRegistry` 继承 Cordis 的 `Service`，在构造函数里用服务名 `agents` 注册到上下文，
因此任何拿到 `ctx` 的插件都可以直接写 `ctx.agents`；同时通过模块类型增强让这个属性带类型：

```ts
declare module '@deepseek-ai/cordis' {
  interface Context {
    agents: AgentRegistry;
  }
}

export class AgentRegistry extends Service {
  constructor(ctx: Context) {
    super(ctx, 'agents');
    // 随插件 fiber 卸载一起清理，避免卸载后仍持有 factory 引用
    ctx.effect(() => () => this.factories.clear());
  }
}
```

要点：

- **装载是异步的**：`ctx.plugin(AgentRegistry)` 只是启动一个 fiber，必须 `await` 之后 `ctx.agents` 才可用，
  否则会拿到 `undefined`（这与 `session` 模块的 `ctx.sessions` 是同一套约束）；
- **生命周期由 Cordis 托管**：插件卸载（父 fiber 销毁或 `ctx.registry.delete(AgentRegistry)`）时服务从
  `ctx` 上移除，注册表随之清空，测试之间不会串状态；
- **依赖方向单一**：业务侧只需要 `ctx.agents`，不需要知道 Agent 是怎么构造出来的。

### 工厂委托机制

注册表只负责「谁注册了哪个 Agent」，**不负责构造 Agent**。构造逻辑被委托给注册时传入的工厂：

```ts
type AgentFactory = (context: Context) => AgentProjection;

export class AgentRegistry extends Service {
  private readonly factories = new Map<string, AgentFactory>();

  /** 注册 / 覆盖一个 Agent 工厂，键是 Agent 标识 */
  register(id: string, factory: AgentFactory): void {
    this.factories.set(id, factory);
  }

  /** 解析 Agent：查表后把构造完全委托给工厂 */
  resolve(id: string): AgentProjection {
    const factory = this.factories.get(id);
    if (!factory) throw new Error(`未注册的 agent：${id}`);
    return factory(this.ctx);
  }
}
```

这样拆分的收益：

1. **注册表稳定**：`AgentRegistry` 不 import 任何具体 Agent 实现，新增 Agent 只注册新工厂，注册表零改动；
2. **构造集中**：模型选择（`model-selection.ts`）与视图投影（`projection.ts`）都在工厂里完成，
   注册表不参与、也不缓存这些细节；
3. **可测试**：测试里注册一个返回假投影的工厂即可，不需要真实模型或网络；
4. **失败显式**：未注册时直接抛错，不做静默兜底，避免「以为在用 A，实际跑的是默认 Agent」。

## 依赖图

实线表示运行时 `import`（值导入），`-.->` 表示仅类型导入（`import type`）。

```mermaid
flowchart TD
    index["index.ts<br/>统一出口 + AgentRegistry"]
    dispatch["dispatch.ts<br/>请求分发"]
    selection["model-selection.ts<br/>模型选择"]
    projection["projection.ts<br/>视图投影"]
    types["types.ts<br/>纯类型契约"]

    index -->|"re-export"| dispatch
    index -->|"re-export"| selection
    index -->|"re-export"| projection
    index -.->|"export type"| types

    dispatch -->|"选模型"| selection
    dispatch -->|"取视图"| projection
    dispatch -.->|"契约"| types

    selection -.->|"契约"| types
    projection -.->|"契约"| types
```

结构特征：

- `types.ts` 是唯一的叶子节点，只被依赖、不依赖别人，因此可以被任意模块（含适配层、测试）安全导入；
- `index.ts` 只做转发与服务注册，不写业务逻辑，避免「模块入口变成临时脚本」；
- `dispatch.ts` 是唯一同时依赖 `model-selection.ts` 与 `projection.ts` 的文件——它负责把两者拼成一次执行，
  因此也最容易变复杂，新增编排逻辑应优先考虑放进这两个被依赖文件而不是继续堆在 `dispatch.ts`；
- `model-selection.ts` 与 `projection.ts` 互不依赖，可以各自独立替换与单测。

## 核心职责

| 文件 | 核心职责 |
| --- | --- |
| `index.ts` | 模块统一出口：转发其余四个文件的公开导出；定义 `AgentRegistry` 并以 `sessions` 同款的 `Service` 方式注册 `ctx.agents`，负责工厂注册表与卸载清理，业务侧只从这里导入 |
| `model-selection.ts` | 模型选择策略：根据 Agent 配置与本次请求特征（能力、成本、上下文长度等）决定使用哪个模型，输出可直接透传给 LLM 适配层的模型名 / 参数，不含网络请求 |
| `projection.ts` | 视图投影：把 Agent 的静态定义（prompt、工具清单、模型配置等）投影成运行期消费的 `AgentProjection` 视图，屏蔽内部存储结构，保证下游拿到的是只读、可直接使用的一份数据 |
| `dispatch.ts` | 请求分发：接收一次调度请求，解析目标 Agent、调用 `projection` 取视图并交给 `model-selection` 定模型，最终驱动 Agent 执行并返回结果 / 事件；是模块内唯一的编排点 |
| `types.ts` | 纯类型与数据契约：`AgentFactory` / `AgentProjection` / 调度请求与结果等结构定义，只含类型与常量、无运行时代码，被其余四个文件共用，避免各模块各写一套结构 |
