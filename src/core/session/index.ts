/**
 * ============================================================================
 * session 模块统一出口
 * ----------------------------------------------------------------------------
 * 其它模块（agent-loop / llm / tools / 业务入口）只需要从
 * 'src/core/session/index.js' 导入，不必关心内部文件如何拆分：
 *   - types.ts        纯类型与数据契约
 *   - surface.ts      SessionSurface 会话门面（唯一持有可变会话状态）
 *   - store.ts        SessionStore Cordis 服务（ctx.sessions，管理多个会话）
 *   - context.ts      createSessionContext（根上下文 + 装载会话服务）
 *   - tool-history.ts ToolHistory 工具调用记录器
 *
 * 注意：本文件只做转发，不要在这里写任何业务逻辑，
 * 否则又会出现「模块入口变成临时脚本」的混乱。
 * ============================================================================
 */

export {
  SessionSurface,
  selectHistoryWindow,
  DEFAULT_SESSION_PROMPT,
  DEFAULT_MAX_HISTORY_MESSAGES,
  DEFAULT_MODEL,
} from './surface.js';

export { SessionStore } from './store.js';

export { createSessionContext } from './context.js';

export { ToolHistory } from './tool-history.js';

export type {
  MessageRole,
  ResolvedSessionConfig,
  Session,
  SessionConfig,
  SessionMessage,
  SessionStatus,
  ToolCall,
  ToolCallRecord,
  ToolCallStatus,
  ToolDefinition,
  ToolParameterProperty,
  ToolParameterSchema,
} from './types.js';
