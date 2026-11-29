/**
 * ============================================================================
 * agent-loop 模块统一出口
 * ----------------------------------------------------------------------------
 * 对外暴露两类东西：
 *   - 运行时：runAgentLoop（主循环）、prepareContext / buildSystemPrompt（上下文组装）
 *   - 契约：ModelClient（模型适配层实现）、ToolRegistry（工具注册表实现）
 *
 * 业务入口只依赖本文件，不需要知道循环内部拆成了 fork.ts / preparation.ts。
 * ============================================================================
 */

export { runAgentLoop, DEFAULT_MAX_STEPS } from './fork.js';

export type {
  AgentLoopEvent,
  AgentLoopOptions,
  AgentLoopResult,
  AgentLoopStatus,
  ModelClient,
  ModelReply,
  ModelRequest,
  ToolExecutor,
  ToolRegistry,
} from './fork.js';

export {
  buildSystemPrompt,
  prepareContext,
  buildToolHistoryMessage,
} from './preparation.js';

export type { PrepareOptions, PreparedContext } from './preparation.js';
