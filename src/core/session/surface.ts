/**
 * ============================================================================
 * 会话门面（SessionSurface）
 * ----------------------------------------------------------------------------
 * 职责：
 *   对「一次会话」做统一管理，是 core 层里唯一持有可变会话状态的地方：
 *     - 消息的添加与读取（append / getHistory）
 *     - 运行状态的流转（setStatus）
 *     - 历史记录截断（truncateHistory / selectHistoryWindow）
 *     - 工具调用记录的持有者（toolHistory）
 *     - 生成快照（snapshot）方便日志、持久化、调试
 *
 * 设计原则：
 *   - 对外只暴露方法，不暴露内部可变数组，避免外部随手 push 破坏消息结构。
 *   - 消息本身不存 system 消息：System Prompt 属于「每轮都要重新组装的上下文」，
 *     由 agent-loop/preparation.ts 负责，在发送给模型时才拼到最前面。
 *   - 截断策略必须保证「assistant(tool_calls) + tool(结果)」成对出现，
 *     否则 OpenAI 协议会报错（找不到对应的 tool_call_id）。
 * ============================================================================
 */

import { randomUUID } from 'node:crypto';

import { ToolHistory } from './tool-history.js';
import type {
  ResolvedSessionConfig,
  Session,
  SessionConfig,
  SessionMessage,
  SessionStatus,
  ToolCall,
} from './types.js';

/** 默认系统提示词（业务可以通过 SessionConfig.systemPrompt 覆盖） */
export const DEFAULT_SESSION_PROMPT =
  '你是一个乐于助人的智能助手。请用简洁、准确的中文回答用户问题。';

/** 默认保留的历史消息条数（不含 system 消息） */
export const DEFAULT_MAX_HISTORY_MESSAGES = 30;

/** 默认模型名（联网搜索工具仅支持 deepseek-flash，默认与之对齐） */
export const DEFAULT_MODEL = 'deepseek-flash';

/** 历史窗口允许的最小长度，太小会导致工具调用链被截断 */
const MIN_HISTORY_MESSAGES = 2;

/**
 * 从消息数组中挑出「最近的 limit 条」作为上下文窗口。
 *
 * 关键点：
 *   1. 从尾部往前取，保证最近的对话一定保留；
 *   2. 如果窗口的第一条是 tool 消息，说明它对应的 assistant(tool_calls)
 *      已经被裁掉，这种「孤立工具结果」必须一起丢掉，否则模型会报
 *      tool_call_id 不存在的错误。
 *
 * 这个函数是纯函数，方便单独测试。
 */
export function selectHistoryWindow(
  messages: readonly SessionMessage[],
  limit: number,
): SessionMessage[] {
  if (limit <= 0 || messages.length === 0) return [];

  const window = messages.slice(-limit);

  // 丢掉窗口开头、找不到父级 assistant 消息的 tool 结果
  while (window.length > 0 && window[0]?.role === 'tool') {
    window.shift();
  }

  return window;
}

export class SessionSurface {
  /** 会话完整状态（唯一可变的数据源） */
  private readonly session: Session;

  /** 工具调用历史记录器，随会话一起生命周期 */
  private readonly toolHistoryStore: ToolHistory;

  constructor(config: SessionConfig = {}) {
    const now = Date.now();

    const resolvedConfig: ResolvedSessionConfig = {
      systemPrompt: config.systemPrompt ?? DEFAULT_SESSION_PROMPT,
      maxHistoryMessages: Math.max(
        MIN_HISTORY_MESSAGES,
        config.maxHistoryMessages ?? DEFAULT_MAX_HISTORY_MESSAGES,
      ),
      model: config.model ?? DEFAULT_MODEL,
    };

    this.session = {
      id: config.id ?? randomUUID(),
      status: 'idle',
      createdAt: now,
      updatedAt: now,
      config: resolvedConfig,
      messages: [],
      toolHistory: [],
      metadata: { ...config.metadata },
    };

    this.toolHistoryStore = new ToolHistory();
  }

  /** 会话 id */
  get id(): string {
    return this.session.id;
  }

  /** 当前运行状态 */
  get status(): SessionStatus {
    return this.session.status;
  }

  /** 会话配置（只读，防止外部篡改） */
  get config(): Readonly<ResolvedSessionConfig> {
    return this.session.config;
  }

  /** 当前消息条数 */
  get size(): number {
    return this.session.messages.length;
  }

  /** 消息的只读视图（不要在这里做 push / splice） */
  get messages(): readonly SessionMessage[] {
    return this.session.messages;
  }

  /** 工具调用历史记录器（记录动作由 agent-loop 触发） */
  get toolHistory(): ToolHistory {
    return this.toolHistoryStore;
  }

  /** 更新运行状态，同时刷新 updatedAt */
  setStatus(status: SessionStatus): void {
    this.session.status = status;
    this.touch();
  }

  /**
   * 追加一条消息（本模块唯一的写入口）。
   * - 入参会被浅拷贝，避免外部后续修改影响会话内部数据；
   * - 追加后如果超过 maxHistoryMessages，会自动做一次历史截断，
   *   防止长时间运行的 Agent 把上下文撑爆。
   *
   * 为什么只留一个 append？
   *   消息的 role / tool_calls / tool_call_id 之间是有配对约束的，
   *   统一入口才能在写入时统一做拷贝与截断，避免外部直接 push 破坏结构。
   */
  append(message: SessionMessage): SessionMessage {
    const stored: SessionMessage = { ...message };
    // 只在真的带工具调用时才挂 tool_calls，避免快照 / 日志里出现 undefined 字段
    if (message.tool_calls) {
      stored.tool_calls = message.tool_calls.map((call) => ({ ...call }));
    }
    this.session.messages.push(stored);
    this.touch();
    this.truncateHistory();
    return stored;
  }

  /** 追加一条用户消息，等价于 append({ role: 'user', content }) */
  appendUser(content: string): SessionMessage {
    return this.append({ role: 'user', content });
  }

  /** 追加一条模型消息（可能带工具调用请求） */
  appendAssistant(content: string | null, toolCalls: ToolCall[] = []): SessionMessage {
    return this.append({
      role: 'assistant',
      content,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    });
  }

  /** 追加一条工具执行结果消息（必须带 tool_call_id 才能和请求配对） */
  appendToolResult(toolCall: ToolCall, content: string): SessionMessage {
    return this.append({
      role: 'tool',
      tool_call_id: toolCall.id,
      name: toolCall.function.name,
      content,
    });
  }

  /**
   * 读取历史消息。
   * @param limit 本次最多取多少条；默认使用会话配置的 maxHistoryMessages
   */
  getHistory(limit: number = this.session.config.maxHistoryMessages): SessionMessage[] {
    return structuredClone(selectHistoryWindow(this.session.messages, limit));
  }

  /**
   * 就地截断历史记录，只保留最近 limit 条（并去掉孤立的 tool 消息）。
   * @returns 本次被裁掉的消息条数
   */
  truncateHistory(limit: number = this.session.config.maxHistoryMessages): number {
    const kept = selectHistoryWindow(this.session.messages, limit);
    const removed = this.session.messages.length - kept.length;
    if (removed > 0) {
      this.session.messages = kept;
      this.touch();
    }
    return removed;
  }

  /** 写入一个会话元数据字段 */
  setMetadata(key: string, value: unknown): void {
    this.session.metadata[key] = value;
    this.touch();
  }

  /**
   * 生成会话快照（深拷贝）。
   * 适合打印日志、落盘持久化、或在 UI 层展示当前完整状态。
   */
  snapshot(): Session {
    const snapshot = structuredClone(this.session);
    // 工具调用历史由 ToolHistory 独立维护，这里合并进快照，保证快照数据完整
    snapshot.toolHistory = this.toolHistoryStore.getAllCopy();
    return snapshot;
  }

  /** 重置会话：清空消息、工具历史、元数据，并回到 idle 状态 */
  reset(): void {
    this.session.messages = [];
    this.session.toolHistory = [];
    this.session.metadata = {};
    this.session.status = 'idle';
    this.toolHistoryStore.clear();
    this.touch();
  }

  /** 刷新更新时间 */
  private touch(): void {
    this.session.updatedAt = Date.now();
  }
}
