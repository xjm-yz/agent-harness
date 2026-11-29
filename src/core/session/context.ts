/**
 * ============================================================================
 * session 模块的 Cordis 上下文（Context）
 * ----------------------------------------------------------------------------
 * 职责：
 *   把「创建根上下文」和「装载会话服务」收敛成一个入口，
 *   让业务侧只需要拿到一个可用的 ctx，就能通过 ctx.sessions 创建会话。
 *
 * 为什么是 async？
 *   Cordis 的插件加载是异步的：ctx.plugin() 只是启动一个 fiber，
 *   要 await 之后 ctx.sessions 才保证可用（否则读到 undefined）。
 *   这个限制必须暴露在接口上，而不是用 setTimeout 之类的技巧掩盖。
 *
 * 想自己掌控上下文时，也可以直接：
 *   const ctx = new Context();
 *   await ctx.plugin(SessionStore);
 * ============================================================================
 */

import { Context } from '@deepseek-ai/cordis';

import { SessionStore } from './store.js';

/**
 * 创建根上下文并装载会话服务（等价于 new Context() + await ctx.plugin(SessionStore)）。
 *
 * @returns 已装好 `ctx.sessions` 的根上下文
 *
 * @example
 * const ctx = await createSessionContext();
 * const session = ctx.sessions.create({ systemPrompt: '你是一个助手' });
 * session.append({ role: 'user', content: '你好' });
 */
export async function createSessionContext(): Promise<Context> {
  const ctx = new Context();
  // await 之后插件才算加载完成，ctx.sessions 才可用
  await ctx.plugin(SessionStore);
  return ctx;
}
