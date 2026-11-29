/**
 * ============================================================================
 * 上下文组装（preparation）
 * ----------------------------------------------------------------------------
 * 职责：
 *   在每一轮「请求大模型」之前，把本次要发送的内容准备好：
 *     1. 组装 System Prompt：人设 + 可用工具清单 + 工具调用规则 + 附加指令；
 *     2. 取会话历史（已截断、已剔除孤立 tool 消息）作为上下文消息；
 *     3. 保证输出顺序为 [system, ...history]，可以直接交给 LLM 适配层。
 *
 * 为什么要把 System Prompt 放在这里而不是写死在 session 里？
 *   - System Prompt 依赖「本次注册了哪些工具」，工具集是可变的；
 *   - 每轮都可能追加临时指令（extraInstructions），需要动态拼装；
 *   - session 只负责存「对话消息」，不负责「提示词工程」，职责更清晰。
 * ============================================================================
 */

import type { SessionSurface } from '../session/surface.js';
import type { SessionMessage, ToolDefinition } from '../session/types.js';

/** 组装上下文时的可选项 */
export interface PrepareOptions {
  /** 本次可用的工具定义，会被写进 System Prompt 并以 tools 参数发给模型 */
  tools?: ToolDefinition[];
  /** 本轮额外指令（例如「请优先使用中文回答」「注意控制输出长度」） */
  extraInstructions?: string;
  /** 覆盖会话配置中的 systemPrompt（一次性覆盖，不修改会话） */
  systemPrompt?: string;
}

/** 组装好的上下文，可直接交给 ModelClient.chat */
export interface PreparedContext {
  /** 最终使用的 System Prompt（便于日志排查） */
  systemPrompt: string;
  /** 实际发送给模型的消息序列，第 0 条一定是 system */
  messages: SessionMessage[];
}

/** 把工具定义渲染成 System Prompt 里的可读清单 */
function renderToolList(tools: ToolDefinition[]): string {
  if (tools.length === 0) return '（当前没有注册任何工具）';

  return tools
    .map((tool) => {
      const required = new Set(tool.parameters.required ?? []);
      const params = Object.entries(tool.parameters.properties)
        .map(([name, property]) => {
          const optionalMark = required.has(name) ? '' : '（可选）';
          const desc = property.description ? `：${property.description}` : '';
          return `    - ${name}: ${property.type}${optionalMark}${desc}`;
        })
        .join('\n');
      return `- ${tool.name}：${tool.description}\n  参数：\n${params || '    （无参数）'}`;
    })
    .join('\n');
}

/**
 * 组装 System Prompt。
 * 结构固定为：人设 -> 工具清单 -> 调用规则 -> 额外指令，
 * 这样模型更容易稳定理解「我有哪些能力、应该怎么用」。
 */
export function buildSystemPrompt(options: {
  basePrompt: string;
  tools?: ToolDefinition[];
  extraInstructions?: string;
}): string {
  const { basePrompt, tools = [], extraInstructions } = options;

  const sections: string[] = [basePrompt.trim()];

  sections.push(`## 可用工具\n${renderToolList(tools)}`);

  sections.push(
    [
      '## 工具调用规则',
      '1. 仅当现有信息不足以回答时，才调用工具；能直接回答就直接回答。',
      '2. 每次工具调用的参数必须是合法 JSON，且严格包含必填字段。',
      '3. 收到工具结果后，请基于结果继续推理；信息足够时直接给出最终回答，不要重复调用同一个工具。',
      '4. 如果工具执行失败或没有可用工具，请说明原因，禁止编造工具返回的内容。',
    ].join('\n'),
  );

  if (extraInstructions && extraInstructions.trim().length > 0) {
    sections.push(`## 额外要求\n${extraInstructions.trim()}`);
  }

  return sections.join('\n\n');
}

/**
 * 组装本次请求的完整上下文。
 *
 * @param session 当前会话（提供历史消息和默认配置）
 * @param options 工具清单与临时指令
 * @returns system 消息 + 截断后的历史消息
 */
export function prepareContext(
  session: SessionSurface,
  options: PrepareOptions = {},
): PreparedContext {
  const systemPrompt = buildSystemPrompt({
    basePrompt: options.systemPrompt ?? session.config.systemPrompt,
    tools: options.tools,
    extraInstructions: options.extraInstructions,
  });

  const history = session.getHistory();
  const messages: SessionMessage[] = [{ role: 'system', content: systemPrompt }, ...history];

  return { systemPrompt, messages };
}

/**
 * 把工具调用摘要拼成一条可选的「行为回顾」消息。
 * 默认不启用；当会话很长、历史被截断时，可以用它提醒模型「之前做过什么」，
 * 避免模型因为丢失早期上下文而重复调用工具。
 */
export function buildToolHistoryMessage(session: SessionSurface, limit: number = 5): SessionMessage | null {
  const summary = session.toolHistory.toSummary(limit);
  if (session.toolHistory.size === 0) return null;
  return {
    role: 'system',
    content: `## 已执行过的工具调用\n${summary}`,
  };
}
