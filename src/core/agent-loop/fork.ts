/**
 * ============================================================================
 * Agent 主循环（fork）
 * ----------------------------------------------------------------------------
 * 职责：
 *   实现 Agent 的核心循环：思考 -> 调用工具 -> 接收结果 -> 继续思考，
 *   直到模型给出最终回答、达到步数上限或发生错误。
 *
 * 为什么叫 fork？
 *   借鉴 Codex 的命名：一次「fork」代表从当前会话派生出一条执行分支
 *   （一轮完整的推理 / 工具链路），分支结束后把结果写回会话。
 *
 * 依赖倒置设计：
 *   本模块不直接 import 任何具体模型 SDK 或工具实现，只依赖两个接口：
 *     - ModelClient：如何和模型对话（由 src/core/llm 适配）
 *     - ToolRegistry：有哪些工具、怎么执行（由业务侧注册）
 *   这样循环逻辑可以单元测试（注入假模型 / 假工具），也方便替换模型厂商。
 * ============================================================================
 */

import { prepareContext } from './preparation.js';
import type { SessionSurface } from '../session/surface.js';
import type { SessionMessage, ToolCall, ToolCallRecord, ToolDefinition } from '../session/types.js';

/** 默认最大循环步数，防止模型无限调用工具 */
export const DEFAULT_MAX_STEPS = 8;

/** 模型一次回复的归一化结果 */
export interface ModelReply {
  /** 自然语言内容；只有工具调用时为 null */
  content: string | null;
  /** 模型请求调用的工具列表（没有则为空数组） */
  toolCalls: ToolCall[];
}

/** 发给模型的一次请求 */
export interface ModelRequest {
  /** 本次使用的模型名，来自会话配置（SessionSurface.config.model） */
  model: string;
  /** 完整消息序列（含 system） */
  messages: SessionMessage[];
  /** 可用工具定义 */
  tools: ToolDefinition[];
}

/** 模型客户端接口：由具体厂商适配层实现（如 src/core/llm/deepseek.ts） */
export interface ModelClient {
  chat(request: ModelRequest): Promise<ModelReply>;
}

/** 工具执行器：接收解析后的参数与原始 JSON 字符串，返回要回填给模型的文本 */
export type ToolExecutor = (args: Record<string, unknown>, rawArguments: string) => Promise<string>;

/** 工具注册表：定义（给模型看）与实现（给本地执行）通过 name 关联 */
export interface ToolRegistry {
  definitions: ToolDefinition[];
  executors: Record<string, ToolExecutor>;
}

/** 循环过程中向外抛出的进度事件，方便上层打印日志或驱动 UI */
export type AgentLoopEvent =
  | { type: 'step_start'; step: number; messageCount: number }
  | { type: 'assistant_message'; step: number; message: SessionMessage }
  | { type: 'tool_call_start'; step: number; call: ToolCall }
  | { type: 'tool_call_end'; step: number; record: ToolCallRecord }
  | { type: 'completed'; steps: number; content: string }
  | { type: 'failed'; steps: number; error: string }
  | { type: 'max_steps'; steps: number };

/** 循环结束状态：completed=正常作答，failed=出错，max_steps=达到步数上限 */
export type AgentLoopStatus = 'completed' | 'failed' | 'max_steps';

/** 循环结束后的汇总结果 */
export interface AgentLoopResult {
  status: AgentLoopStatus;
  /** 模型最后给出的自然语言内容（可能为空串） */
  content: string;
  /** 实际执行的循环步数 */
  steps: number;
  /** 累计工具调用次数 */
  toolCalls: number;
  /** 失败原因（status 为 failed / max_steps 时存在） */
  error?: string;
}

/** runAgentLoop 的配置项 */
export interface AgentLoopOptions {
  /** 模型客户端（必填，由入口注入） */
  model: ModelClient;
  /** 工具注册表；不传表示本次不支持工具调用 */
  tools?: ToolRegistry;
  /** 最大循环步数，默认 DEFAULT_MAX_STEPS */
  maxSteps?: number;
  /** 进度回调；回调内部抛错不会影响主循环 */
  onEvent?: (event: AgentLoopEvent) => void;
  /**
   * 强制联网的额外指令。默认开启，要求模型任何问题都先搜索再回答。
   * 传空串可关闭（例如做纯聊天场景）。
   */
  forceSearchPrompt?: string;
}

/** 默认的强制联网指令（与 prep 里的通用规则不冲突：这里是场景约束） */
export const DEFAULT_FORCE_SEARCH_PROMPT =
  '## 本场景强制约束\n' +
  '你是一个联网搜索助手，自身没有可靠的实时知识。\n' +
  '1. 任何涉及事实、时间、人物、价格、版本、新闻的问题，必须先调用 search_web 工具；\n' +
  '2. 拿到搜索结果后，如果有具体网页值得深入，调用 webfetch 或 deep_crawler 读取正文；\n' +
  '3. 只有搜索结果确实为空、且你明确说明了「未能检索到」，才允许凭常识回答；\n' +
  '4. 回答里请标注信息来源（标题或 URL），不要编造未出现在结果中的链接与数据。';

/** 把 unknown 类型的异常转成可读字符串 */
function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 执行单个工具调用，把所有异常都收敛成「失败结果」反馈给模型，而不是中断循环 */
async function executeToolCall(
  call: ToolCall,
  record: ToolCallRecord,
  tools: ToolRegistry | undefined,
): Promise<{ ok: true; output: string } | { ok: false; error: string }> {
  const executor = tools?.executors[call.function.name];
  if (!tools || !executor) {
    return { ok: false, error: `未注册的工具：${call.function.name}` };
  }
  if (!record.arguments) {
    return { ok: false, error: `工具参数不是合法的 JSON 对象：${call.function.arguments}` };
  }

  try {
    const output = await executor(record.arguments, call.function.arguments);
    return { ok: true, output };
  } catch (error) {
    return { ok: false, error: toErrorMessage(error) };
  }
}

/**
 * 运行一次 Agent 循环（会直接读写传入的 session）。
 *
 * 流程：
 *   1. preparing：组装 System Prompt + 历史上下文；
 *   2. thinking：调用模型，拿到回复；
 *   3. 模型没要求调用工具 -> 把回复写入会话，标记 completed，结束；
 *   4. 模型要求调用工具 -> 逐个执行，记录到 ToolHistory，
 *      把结果以 tool 消息写回会话，回到第 1 步继续思考；
 *   5. 超过 maxSteps 或出错时，标记对应状态并返回。
 */
export async function runAgentLoop(
  session: SessionSurface,
  options: AgentLoopOptions,
): Promise<AgentLoopResult> {
  const {
    model,
    tools,
    maxSteps = DEFAULT_MAX_STEPS,
    onEvent,
    forceSearchPrompt = DEFAULT_FORCE_SEARCH_PROMPT,
  } = options;

  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new Error(`maxSteps 必须是大于 0 的整数，当前值：${maxSteps}`);
  }

  const emit = (event: AgentLoopEvent): void => {
    if (!onEvent) return;
    try {
      onEvent(event);
    } catch {
      // 事件回调属于观测逻辑，不应影响 Agent 主流程
    }
  };

  let toolCallCount = 0;
  let lastContent = '';

  for (let step = 1; step <= maxSteps; step++) {
    session.setStatus('preparing');
    emit({ type: 'step_start', step, messageCount: session.size });

    let reply: ModelReply;
    try {
      const prepared = prepareContext(session, {
        tools: tools?.definitions,
        extraInstructions: forceSearchPrompt || undefined,
      });

      // prepareContext 已保证第 0 条是 system；这里不再手工拼接，避免重复注入

      session.setStatus('thinking');
      reply = await model.chat({
        model: session.config.model,
        messages: prepared.messages,
        tools: tools?.definitions ?? [],
      });
    } catch (error) {
      const message = toErrorMessage(error);
      session.setStatus('failed');
      emit({ type: 'failed', steps: step, error: message });
      return {
        status: 'failed',
        content: lastContent,
        steps: step,
        toolCalls: toolCallCount,
        error: message,
      };
    }

    // 把模型回复写入会话历史（即使只有工具调用也要写，保证消息链路完整）
    const assistantMessage = session.appendAssistant(reply.content, reply.toolCalls);
    if (reply.content) lastContent = reply.content;
    emit({ type: 'assistant_message', step, message: assistantMessage });

    // 没有工具调用 -> 本轮任务完成
    if (reply.toolCalls.length === 0) {
      session.setStatus('completed');
      emit({ type: 'completed', steps: step, content: reply.content ?? '' });
      return {
        status: 'completed',
        content: reply.content ?? '',
        steps: step,
        toolCalls: toolCallCount,
      };
    }

    // 有工具调用 -> 逐个执行并回填结果
    session.setStatus('tool_calling');
    for (const call of reply.toolCalls) {
      toolCallCount += 1;
      emit({ type: 'tool_call_start', step, call });

      const record = session.toolHistory.start(call);
      const outcome = await executeToolCall(call, record, tools);

      const finalRecord = outcome.ok
        ? session.toolHistory.succeed(call.id, outcome.output)
        : session.toolHistory.fail(call.id, outcome.error);

      // 工具结果以 role=tool 消息回填，必须带 tool_call_id 与请求配对
      session.appendToolResult(
        call,
        outcome.ok ? outcome.output : `工具执行失败：${outcome.error}`,
      );

      emit({ type: 'tool_call_end', step, record: finalRecord ?? record });
    }
    // 循环继续：下一轮模型会看到工具结果并继续思考
  }

  // 达到步数上限仍未收敛
  const error = `达到最大循环次数（${maxSteps}），任务可能未完成`;
  session.setStatus('failed');
  emit({ type: 'max_steps', steps: maxSteps });
  return {
    status: 'max_steps',
    content: lastContent,
    steps: maxSteps,
    toolCalls: toolCallCount,
    error,
  };
}
