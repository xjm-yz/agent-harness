/**
 * ============================================================================
 * session 模块最小示例（不联网）
 * ----------------------------------------------------------------------------
 * 演示 Cordis 依赖注入风格的三步：
 *   1. createSessionContext()：创建根上下文并装载 SessionStore 插件；
 *   2. ctx.sessions.create()：创建会话；
 *   3. session.append()：     追加 user 消息，再读回历史。
 *
 * 运行：pnpm demo:session
 * ============================================================================
 */

import { createSessionContext } from '../core/session/index.js';

const ctx = await createSessionContext();

const session = ctx.sessions.create({
  id: 'demo-session',
  systemPrompt: '你是一个简洁的中文助手。',
});

// 唯一的写入口：append 一条 user 消息
const userMessage = session.append({
  role: 'user',
  content: '你好，请介绍一下会话层负责什么。',
});

console.log('会话 id：', session.id);
console.log('写入的消息：', userMessage);
console.log('历史消息：', session.getHistory());
console.log('仓库里的会话数：', ctx.sessions.size);
