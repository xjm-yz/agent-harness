/**
 * ============================================================================
 * DeepSeek 模型适配层（ModelClient 实现）
 * ----------------------------------------------------------------------------
 * 职责：
 *   把 agent-loop 的 ModelClient 契约落地：接收「会话消息 + 工具定义」，
 *   翻译成 OpenAI Chat Completions 请求，再把模型回复归一化成 ModelReply。
 *
 * 为什么需要这一层？
 *   - agent-loop 只认识 ModelClient 接口，不认识任何厂商 SDK；
 *     换模型厂商（DeepSeek -> 其它）只需要改这里，主循环零改动。
 *   - SessionMessage / ToolDefinition 已经刻意与 OpenAI 协议对齐，
 *     所以这里只需要做少量字段映射（null 兜底、tool_calls 结构转换）。
 * ============================================================================
 */

import dotenv from 'dotenv';
import OpenAI from 'openai';

import type { ModelClient, ModelReply, ModelRequest } from '../agent-loop/fork.js';
import { DEFAULT_MODEL } from '../session/index.js';
import type { SessionMessage, ToolCall, ToolDefinition } from '../session/types.js';

dotenv.config();

/** DeepSeek 默认接口地址 */
export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

/** 创建 DeepSeek 客户端时的可选项 */
export interface DeepSeekModelClientOptions {
  /** API Key，默认读取环境变量 DEEPSEEK_API_KEY */
  apiKey?: string;
  /** 接口地址，默认 DEEPSEEK_BASE_URL */
  baseURL?: string;
  /** 默认模型名；单次请求的 ModelRequest.model 优先级更高 */
  model?: string;
  /** 已构造好的 OpenAI 客户端，便于测试时注入假实现 */
  client?: OpenAI;
}

/**
 * 把内部 SessionMessage 翻译成 OpenAI 的消息参数。
 *
 * 关键点：
 *   - system / user / tool 的 content 在协议里必须是字符串，这里统一兜底成 ''；
 *   - assistant 带 tool_calls 时，content 允许为 null，但 tool_calls 结构必须完整，
 *     否则下一轮 tool 消息会因为找不到 tool_call_id 而报错。
 */
function toMessageParam(
  message: SessionMessage,
): OpenAI.Chat.Completions.ChatCompletionMessageParam {
  switch (message.role) {
    case 'system':
      return { role: 'system', content: message.content ?? '' };

    case 'user':
      return { role: 'user', content: message.content ?? '' };

    case 'assistant': {
      if (!message.tool_calls || message.tool_calls.length === 0) {
        return { role: 'assistant', content: message.content ?? '' };
      }
      return {
        role: 'assistant',
        content: message.content,
        tool_calls: message.tool_calls.map((call) => ({
          id: call.id,
          type: 'function' as const,
          function: {
            name: call.function.name,
            arguments: call.function.arguments,
          },
        })),
      };
    }

    case 'tool':
      return {
        role: 'tool',
        tool_call_id: message.tool_call_id ?? '',
        content: message.content ?? '',
      };
  }
}

/** 把内部 ToolDefinition 翻译成 OpenAI 的 tools 参数 */
function toChatTool(tool: ToolDefinition): OpenAI.Chat.Completions.ChatCompletionTool {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

/**
 * 把模型回复归一化成 ModelReply。
 * - content 为空串（只有工具调用时常见）统一转成 null；
 * - 目前只保留 function 类型的工具调用，其它类型直接忽略。
 */
function toModelReply(message: OpenAI.Chat.Completions.ChatCompletionMessage): ModelReply {
  const toolCalls: ToolCall[] = (message.tool_calls ?? []).flatMap((call) => {
    if (call.type !== 'function') return [];
    return [
      {
        id: call.id,
        type: 'function' as const,
        function: {
          name: call.function.name,
          arguments: call.function.arguments,
        },
      },
    ];
  });

  const content = message.content && message.content.trim().length > 0 ? message.content : null;
  return { content, toolCalls };
}

/** DeepSeek 的 ModelClient 实现，可被 runAgentLoop 直接使用 */
export class DeepSeekModelClient implements ModelClient {
  private readonly client: OpenAI;

  private readonly defaultModel: string;

  constructor(options: DeepSeekModelClientOptions = {}) {
    const apiKey = options.apiKey ?? process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error('缺少 DeepSeek API Key：请设置环境变量 DEEPSEEK_API_KEY（可写入 .env）');
    }

    this.client =
      options.client ?? new OpenAI({ apiKey, baseURL: options.baseURL ?? DEEPSEEK_BASE_URL });
    this.defaultModel = options.model ?? DEFAULT_MODEL;
  }

  /** 发起一次对话请求，返回归一化后的模型回复 */
  async chat(request: ModelRequest): Promise<ModelReply> {
    const params: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
      model: request.model || this.defaultModel,
      messages: request.messages.map(toMessageParam),
    };

    // 没有注册工具时不传 tools，避免部分模型厂商对空数组报错
    if (request.tools.length > 0) {
      params.tools = request.tools.map(toChatTool);
    }

    const completion = await this.client.chat.completions.create(params);
    const choice = completion.choices[0];
    if (!choice) {
      throw new Error('模型没有返回任何候选回复（choices 为空）');
    }

    return toModelReply(choice.message);
  }
}

/** 工厂函数：业务入口一般用这个创建模型客户端 */
export function createDeepSeekModelClient(
  options: DeepSeekModelClientOptions = {},
): ModelClient {
  return new DeepSeekModelClient(options);
}
