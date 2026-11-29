/**
 * ============================================================================
 * 会话层单元测试（tests/session.spec.ts）
 * ----------------------------------------------------------------------------
 * 覆盖三部分：
 *   - selectHistoryWindow：历史窗口与「工具调用成对」规则；
 *   - SessionSurface：状态、自动截断、append 写入口；
 *   - SessionStore：Cordis 服务注册、id 冲突、卸载清理、inject 依赖。
 *
 * 运行方式：pnpm test（内部用 tsx 驱动 Node 内置测试运行器）
 * 断言库：Node 内置 node:assert/strict，不引入第三方测试框架。
 *
 * 约定：
 *   - 只测公开接口，不测私有实现细节；
 *   - 纯函数与状态机边界优先（如历史截断的「工具调用成对」规则）；
 *   - 不触网、不依赖真实模型，需要模型时用假实现替换。
 * ============================================================================
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Context } from '@deepseek-ai/cordis';

import {
  SessionStore,
  SessionSurface,
  createSessionContext,
  selectHistoryWindow,
} from '../src/core/session/index.js';
import type { SessionMessage } from '../src/core/session/index.js';

/** 构造一条测试消息，避免每个用例重复写字面量 */
function message(role: SessionMessage['role'], content: string | null): SessionMessage {
  return { role, content };
}

describe('selectHistoryWindow', () => {
  it('保留最近的 limit 条消息', () => {
    const history = [message('user', 'a'), message('assistant', 'b'), message('user', 'c')];

    assert.deepEqual(selectHistoryWindow(history, 2), [history[1], history[2]]);
  });

  it('丢弃窗口开头找不到父级 assistant 的 tool 消息', () => {
    const history: SessionMessage[] = [
      message('user', '抓取网页'),
      message('assistant', null),
      { role: 'tool', content: 'ok', tool_call_id: 'call_1', name: 'fetchWebPage' },
      message('assistant', '完成'),
    ];

    assert.deepEqual(selectHistoryWindow(history, 2), [history[3]]);
  });

  it('limit 非法或没有历史时返回空数组', () => {
    assert.deepEqual(selectHistoryWindow([message('user', 'a')], 0), []);
    assert.deepEqual(selectHistoryWindow([], 10), []);
  });
});

describe('SessionSurface', () => {
  it('新建会话处于 idle 状态且没有消息', () => {
    const session = new SessionSurface();

    assert.equal(session.status, 'idle');
    assert.equal(session.size, 0);
    assert.ok(session.id.length > 0);
  });

  it('超过 maxHistoryMessages 时自动截断', () => {
    const session = new SessionSurface({ maxHistoryMessages: 2 });

    session.appendUser('第一条');
    session.appendAssistant('第二条');
    session.appendUser('第三条');

    assert.equal(session.size, 2);
    assert.deepEqual(
      session.messages.map((item) => item.content),
      ['第二条', '第三条'],
    );
  });

  it('append 是统一写入口，可写入 user 消息', () => {
    const session = new SessionSurface({ id: 'append-demo' });

    const stored = session.append({ role: 'user', content: '你好' });

    assert.equal(stored.role, 'user');
    assert.equal(stored.content, '你好');
    assert.deepEqual(
      session.getHistory().map((item) => [item.role, item.content]),
      [['user', '你好']],
    );
  });
});

describe('SessionStore（Cordis 服务）', () => {
  it('ctx.plugin(SessionStore) 注册后可通过 ctx.sessions 管理会话', async () => {
    const ctx = new Context();
    await ctx.plugin(SessionStore);

    const session = ctx.sessions.create({ id: 's-1' });

    assert.equal(ctx.sessions.get('s-1'), session);
    assert.equal(ctx.sessions.size, 1);
    assert.deepEqual(
      ctx.sessions.list().map((item) => item.id),
      ['s-1'],
    );
    assert.equal(ctx.sessions.delete('s-1'), true);
    assert.equal(ctx.sessions.get('s-1'), undefined);
  });

  it('重复的会话 id 会抛错，避免静默覆盖', async () => {
    const ctx = await createSessionContext();
    ctx.sessions.create({ id: 'dup' });

    assert.throws(() => ctx.sessions.create({ id: 'dup' }), /会话 id 已存在/);
  });

  it('卸载插件后 sessions 服务随之消失', async () => {
    const ctx = new Context();
    await ctx.plugin(SessionStore);
    ctx.sessions.create({ id: 's-2' });

    ctx.registry.delete(SessionStore);

    assert.equal(ctx.get('sessions'), undefined);
  });

  it('其它插件可通过 inject 依赖 sessions（加载顺序由注入关系决定）', async () => {
    const ctx = new Context();
    let syncedSize = 0;

    // 先注册消费方、后注册 store：consumer 会等 sessions 可用后再执行
    ctx.plugin({
      name: 'session-consumer',
      inject: ['sessions'],
      apply(inner: Context) {
        const session = inner.sessions.create({ id: 'from-plugin' });
        session.append({ role: 'user', content: '由插件写入的消息' });
        syncedSize = session.size;
      },
    });
    await ctx.plugin(SessionStore);

    assert.equal(syncedSize, 1);
    assert.deepEqual(
      ctx.sessions.list().map((item) => item.id),
      ['from-plugin'],
    );
  });

  it('createSessionContext 返回可直接写入的上下文', async () => {
    const ctx = await createSessionContext();
    const session = ctx.sessions.create({ id: 'ctx-demo' });

    session.append({ role: 'user', content: '你好' });

    assert.deepEqual(
      session.getHistory().map((item) => item.content),
      ['你好'],
    );
  });
});
