import { createDeepSeekModelClient } from '../core/llm/deepseek.js';
import { createAllToolsRegistry, describeSearchBackend } from '../core/tools/index.js';
import { runAgentLoop } from '../core/agent-loop/fork.js';
import { createSessionContext } from '../core/session/context.js';
import type { Context } from '@deepseek-ai/cordis';

const MODEL = 'deepseek-flash';
const query = process.argv[2] ?? '巴黎世家风格西游记服装图片链接';

console.log('BACKEND:', describeSearchBackend());
const ctx = (await createSessionContext()) as Context;
// @ts-ignore
const session = ctx.sessions.create({ model: MODEL });
session.append({ role: 'user', content: query });

const model = createDeepSeekModelClient({ model: MODEL });
const tools = createAllToolsRegistry();

const result = await runAgentLoop(session, {
  model,
  tools,
  onEvent: (event: any) => {
    if (event.type === 'tool_call_start') {
      console.log('TOOL_CALL:', event.call.function.name, event.call.function.arguments);
    } else if (event.type === 'tool_call_end') {
      console.log('TOOL_END:', event.record?.status, (event.record?.result ?? '').slice(0, 120).replace(/\n/g, ' '));
    }
  },
});

console.log('=== FINAL ANSWER ===');
console.log(result.content.slice(0, 800));