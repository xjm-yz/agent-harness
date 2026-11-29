/**
 * ============================================================================
 * 端到端示例：用户提问 -> Agent 主循环 -> 调用爬虫工具 -> 模型总结
 * ----------------------------------------------------------------------------
 * 这个文件是「各模块如何组装」的参考实现：
 *   createSessionContext（Cordis 上下文 + 会话服务） +
 *   runAgentLoop（循环） + DeepSeekModelClient（模型适配） +
 *   createCrawlerToolRegistry（工具注册表）
 *
 * 运行：pnpm demo:crawler（需要 .env 中配置 DEEPSEEK_API_KEY）
 * ============================================================================
 */

import { runAgentLoop, type AgentLoopEvent } from '../core/agent-loop/index.js';
import { createDeepSeekModelClient } from '../core/llm/deepseek.js';
import { createSessionContext } from '../core/session/index.js';
import { createAllToolsRegistry } from '../core/tools/index.js';
import { createCrawlerToolRegistry } from '../core/tools/index.js';

/** 这次演示用的用户提问 */
const USER_PROMPT = '请帮我抓取 https://example.com 这个网页，并总结一下里面讲了什么。';

/** 把主循环抛出的进度事件打印成可读日志 */
function printEvent(event: AgentLoopEvent): void {
  switch (event.type) {
    case 'step_start':
      console.log(`\n─── 第 ${event.step} 步开始（历史消息 ${event.messageCount} 条）───`);
      break;

    case 'assistant_message':
      if (event.message.content) {
        console.log(`🤖 模型：${event.message.content}`);
      }
      break;

    case 'tool_call_start':
      console.log(`🔧 调用工具 ${event.call.function.name}(${event.call.function.arguments})`);
      break;

    case 'tool_call_end':
      console.log(
        `📦 工具 ${event.record.name} ${event.record.status}，耗时 ${event.record.durationMs ?? 0}ms`,
      );
      break;

    case 'failed':
      console.error(`❌ 第 ${event.steps} 步失败：${event.error}`);
      break;

    case 'max_steps':
      console.warn(`⚠️ 达到最大步数 ${event.steps}，任务可能未完成`);
      break;
  }
}

async function main(): Promise<void> {
  // 通过 Cordis 上下文拿到会话服务：ctx.sessions 由 SessionStore 插件提供
  const ctx = await createSessionContext();

  const session = ctx.sessions.create({
    systemPrompt:
      '你是一个可以抓取网页的信息助手。请先抓取用户给出的网页，再基于抓取结果用中文总结重点。',
  });
  session.append({ role: 'user', content: USER_PROMPT });

  console.log('用户提问：', USER_PROMPT);

  const result = await runAgentLoop(session, {
    model: createDeepSeekModelClient(),
    tools: createCrawlerToolRegistry(),
    maxSteps: 6,
    onEvent: printEvent,
  });

  console.log(`\n🟢 结束状态：${result.status}｜步数：${result.steps}｜工具调用：${result.toolCalls} 次`);
  console.log(`🤖 最终回复：\n${result.content}`);

  console.log('\n─── 工具调用记录 ───');
  console.log(session.toolHistory.toSummary(10));

  if (result.status !== 'completed') {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error('运行失败：', error);
  process.exitCode = 1;
});
