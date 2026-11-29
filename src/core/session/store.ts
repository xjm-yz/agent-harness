/**
 * ============================================================================
 * 会话仓库（SessionStore）：Cordis 服务 `sessions`
 * ----------------------------------------------------------------------------
 * 职责：
 *   把「一个进程里可能有多个会话」收敛成一个服务：
 *     - 由 ctx.plugin(SessionStore) 注册为 ctx.sessions，随 fiber 卸载自动移除；
 *     - create / get / list / delete / clear 管理会话的生命周期；
 *     - 只负责「持有与查找」，可变状态仍然放在 SessionSurface 里。
 *
 * 为什么继承 Service 而不是导出普通对象？
 *   - Service 会把实例挂到 ctx 上，其它插件可以声明 inject: ['sessions']，
 *     由 Cordis 负责加载顺序与卸载清理；
 *   - 插件 fiber 卸载时会话自动离开仓库，测试之间不会串状态。
 *
 * 依赖注入约定：
 *   本模块没有任何 import 自 agent-loop / llm / tools，
 *   只是被动地被其它模块通过 ctx.sessions 取用。
 * ============================================================================
 */

import { Service } from '@deepseek-ai/cordis';
import type { Context } from '@deepseek-ai/cordis';

import { SessionSurface } from './surface.js';
import type { SessionConfig } from './types.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 会话仓库，由 ctx.plugin(SessionStore) 提供；插件卸载后自动消失 */
    sessions: SessionStore;
  }
}

export class SessionStore extends Service {
  /** 会话表：id -> 会话实例，遍历顺序即创建顺序 */
  private readonly entries = new Map<string, SessionSurface>();

  constructor(ctx: Context) {
    super(ctx, 'sessions');
    // 随插件 fiber 一起清理，避免卸载之后仍持有会话引用
    ctx.effect(() => () => this.clear());
  }

  /** 当前持有的会话数量 */
  get size(): number {
    return this.entries.size;
  }

  /**
   * 创建一个会话并纳入仓库。
   *
   * @param config 会话配置；传 id 时可以指定会话标识，不传则自动生成 UUID
   * @returns 新建的会话门面（后续所有读写都通过它进行）
   * @throws 当 config.id 与已有会话重复时抛错，避免静默覆盖已有历史
   */
  create(config: SessionConfig = {}): SessionSurface {
    const session = new SessionSurface(config);
    if (this.entries.has(session.id)) {
      throw new Error(`会话 id 已存在：${session.id}`);
    }
    this.entries.set(session.id, session);
    return session;
  }

  /** 按 id 取会话，不存在时返回 undefined */
  get(id: string): SessionSurface | undefined {
    return this.entries.get(id);
  }

  /** 全部会话的只读视图（按创建顺序） */
  list(): readonly SessionSurface[] {
    return [...this.entries.values()];
  }

  /** 移除会话，返回是否真的删除了 */
  delete(id: string): boolean {
    return this.entries.delete(id);
  }

  /** 清空全部会话；插件卸载时由 ctx.effect 自动调用 */
  clear(): void {
    this.entries.clear();
  }
}
