/**
 * ============================================================================
 * 会话（Session）核心类型定义
 * ----------------------------------------------------------------------------
 * 职责：
 *   1. 统一描述一次 Agent 会话所需的全部数据结构：历史消息、运行状态、
 *      工具调用记录、会话配置等。
 *   2. 作为 core 层各模块之间共享的「数据契约」，避免每个模块各写一套结构。
 *
 * 设计原则：
 *   - 本文件只放类型和常量，不放任何运行时逻辑，因此可以被任意模块安全导入
 *     （包括 LLM 适配层、工具层、循环层），不会产生循环依赖。
 *   - 消息结构刻意与 OpenAI Chat Completions 的消息结构保持兼容，
 *     这样 LLM 适配层（src/core/llm）几乎零转换就能把它发给模型。
 * ============================================================================
 */

/**
 * 消息角色：
 * - system：系统提示词（人设 + 工具说明 + 运行规则）
 * - user：用户输入
 * - assistant：大模型的输出（可能是自然语言，也可能是工具调用请求）
 * - tool：本地工具执行后的结果，需要回填给模型
 */
export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

/** 大模型发起的一次工具调用请求（与 OpenAI function calling 结构对齐） */
export interface ToolCall {
  /** 本次调用的唯一 id；工具结果消息需要用 tool_call_id 与它配对 */
  id: string;
  /** 调用类型，目前只支持 function */
  type: 'function';
  function: {
    /** 工具名，必须能在 ToolRegistry 中查到对应实现 */
    name: string;
    /** 模型给出的参数，是 JSON 字符串（可能不合法，需要安全解析） */
    arguments: string;
  };
}

/** 会话中的一条消息 */
export interface SessionMessage {
  /** 消息角色 */
  role: MessageRole;
  /** 文本内容；assistant 只发起工具调用时通常为 null */
  content: string | null;
  /** 仅 assistant 消息可能有：模型请求调用的工具列表 */
  tool_calls?: ToolCall[];
  /** 仅 tool 消息有：对应哪一次工具调用 */
  tool_call_id?: string;
  /** 仅 tool 消息有：工具名，便于日志排查（OpenAI 协议中非必填） */
  name?: string;
}

/** 工具调用记录的状态 */
export type ToolCallStatus = 'pending' | 'success' | 'error';

/**
 * 一条工具调用历史记录。
 * 由 ToolHistory 在「发起调用 -> 拿到结果」的过程中维护，
 * 用于调试、审计，以及在需要时把历史调用摘要注入上下文。
 */
export interface ToolCallRecord {
  /** 对应的 ToolCall.id，用于把记录和消息关联起来 */
  callId: string;
  /** 工具名 */
  name: string;
  /** 模型返回的原始参数（JSON 字符串，未解析） */
  rawArguments: string;
  /** 解析后的参数；JSON 非法时为 null */
  arguments: Record<string, unknown> | null;
  /** 当前状态：pending=执行中，success=成功，error=失败 */
  status: ToolCallStatus;
  /** 调用开始时间（时间戳，毫秒） */
  startedAt: number;
  /** 调用结束时间（时间戳，毫秒） */
  finishedAt?: number;
  /** 耗时（毫秒） */
  durationMs?: number;
  /** 工具返回的内容（成功时） */
  result?: string;
  /** 错误信息（失败时） */
  error?: string;
}

/** JSON Schema 里的单个参数描述 */
export interface ToolParameterProperty {
  /** 参数类型 */
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  /** 参数说明，会写进 System Prompt 供模型理解 */
  description?: string;
}

/** 工具参数的整体 JSON Schema（简化版，够描述 function calling 即可） */
export interface ToolParameterSchema {
  type: 'object';
  properties: Record<string, ToolParameterProperty>;
  /** 必填参数名列表 */
  required?: string[];
  /** 允许附加其它 JSON Schema 字段（如 additionalProperties） */
  [key: string]: unknown;
}

/**
 * 工具定义：只描述「这个工具是什么、怎么调用」，
 * 具体执行逻辑由 ToolRegistry.executors 提供，两者通过 name 对应。
 */
export interface ToolDefinition {
  /** 工具名，必须与模型返回的 function.name 完全一致 */
  name: string;
  /** 给模型看的能力描述，决定模型何时调用它 */
  description: string;
  /** 参数结构（JSON Schema） */
  parameters: ToolParameterSchema;
}

/**
 * 会话运行状态机：
 * idle -> preparing -> thinking -> (tool_calling -> thinking)* -> completed
 *                                                           \-> failed
 */
export type SessionStatus =
  | 'idle' // 空闲，等待用户输入
  | 'preparing' // 正在组装 System Prompt / 上下文
  | 'thinking' // 正在等待大模型返回
  | 'tool_calling' // 正在执行工具
  | 'completed' // 本轮任务完成
  | 'failed'; // 出错（模型调用失败或达到循环上限）

/** 创建会话时可选的配置项 */
export interface SessionConfig {
  /** 会话 id，不传则自动生成 UUID */
  id?: string;
  /** 系统提示词（人设），不传使用默认值 */
  systemPrompt?: string;
  /** 保留的最大历史消息条数（不含 system 消息），超出会自动截断 */
  maxHistoryMessages?: number;
  /** 使用的模型名，会透传给 LLM 适配层 */
  model?: string;
  /** 附加的会话元数据，业务侧可自由存放 */
  metadata?: Record<string, unknown>;
}

/** 补全默认值之后的会话配置（id 由 Session 本身持有，因此这里排除） */
export type ResolvedSessionConfig = Required<Omit<SessionConfig, 'id' | 'metadata'>>;

/** 一次会话的完整数据结构 */
export interface Session {
  /** 会话唯一 id */
  id: string;
  /** 当前运行状态 */
  status: SessionStatus;
  /** 创建时间（时间戳，毫秒） */
  createdAt: number;
  /** 最近更新时间（时间戳，毫秒） */
  updatedAt: number;
  /** 补全默认值后的配置 */
  config: ResolvedSessionConfig;
  /** 历史消息（不含 system，system 每次由 preparation 重新组装） */
  messages: SessionMessage[];
  /** 工具调用历史记录（与 messages 相互独立，便于审计） */
  toolHistory: ToolCallRecord[];
  /** 会话元数据 */
  metadata: Record<string, unknown>;
}
