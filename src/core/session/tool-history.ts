/**
 * ============================================================================
 * 工具调用历史记录器（ToolHistory）
 * ----------------------------------------------------------------------------
 * 职责：
 *   记录大模型每一次工具调用：谁被调用、参数是什么、耗时多久、结果或错误是什么。
 *
 * 为什么单独抽一个文件？
 *   1. 消息历史（SessionMessage[]）只关心「发给模型看的内容」，
 *      而工具记录的字段（耗时、原始参数、错误栈）对模型没用，混在一起会污染上下文。
 *   2. 调试 / 审计 / 后续做「工具成功率统计」「失败重试」时，
 *      有一个独立、结构化的记录源会方便很多。
 *
 * 使用方式（由 agent-loop/fork.ts 驱动）：
 *   const record = history.start(call);      // 执行前：落一条 pending 记录
 *   history.succeed(call.id, result);        // 成功后：补结果和耗时
 *   history.fail(call.id, error);            // 失败后：补错误信息
 * ============================================================================
 */

import type { ToolCall, ToolCallRecord } from './types.js';

export class ToolHistory {
  /** 按时间顺序保存全部调用记录 */
  private readonly records: ToolCallRecord[] = [];

  /** 已记录的工具调用总数 */
  get size(): number {
    return this.records.length;
  }

  /**
   * 开始一次工具调用：写入一条 pending 记录。
   * 参数解析失败不会抛错，只会把 arguments 记为 null，
   * 让上层可以优雅地把「参数非法」当作一次工具失败反馈给模型。
   */
  start(call: ToolCall): ToolCallRecord {
    let parsedArguments: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(call.function.arguments || '{}');
      // 只接受普通对象，数组 / 标量都视为参数非法
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedArguments = parsed as Record<string, unknown>;
      }
    } catch {
      parsedArguments = null;
    }

    const record: ToolCallRecord = {
      callId: call.id,
      name: call.function.name,
      rawArguments: call.function.arguments,
      arguments: parsedArguments,
      status: 'pending',
      startedAt: Date.now(),
    };

    // 同一个 callId 重复出现时覆盖旧记录，避免历史里出现重复项
    const existingIndex = this.records.findIndex((item) => item.callId === record.callId);
    if (existingIndex >= 0) {
      this.records[existingIndex] = record;
    } else {
      this.records.push(record);
    }
    return record;
  }

  /** 标记调用成功，并写入工具返回结果与耗时 */
  succeed(callId: string, result: string): ToolCallRecord | undefined {
    const record = this.find(callId);
    if (!record) return undefined;
    const finishedAt = Date.now();
    record.status = 'success';
    record.finishedAt = finishedAt;
    record.durationMs = finishedAt - record.startedAt;
    record.result = result;
    delete record.error;
    return record;
  }

  /** 标记调用失败，并写入错误信息与耗时 */
  fail(callId: string, error: unknown): ToolCallRecord | undefined {
    const record = this.find(callId);
    if (!record) return undefined;
    const finishedAt = Date.now();
    record.status = 'error';
    record.finishedAt = finishedAt;
    record.durationMs = finishedAt - record.startedAt;
    record.error = error instanceof Error ? error.message : String(error);
    return record;
  }

  /** 按 callId 查询单条记录 */
  get(callId: string): ToolCallRecord | undefined {
    return this.find(callId);
  }

  /** 读取全部记录（只读视图，调用方无法直接改动内部数组） */
  getAll(): readonly ToolCallRecord[] {
    return this.records;
  }

  /** 读取全部记录的深拷贝，适合放进 Session 快照或序列化输出 */
  getAllCopy(): ToolCallRecord[] {
    return structuredClone(this.records);
  }

  /** 读取最近 n 条记录（用于日志或上下文摘要） */
  getLatest(limit: number = 5): ToolCallRecord[] {
    if (limit <= 0) return [];
    return structuredClone(this.records.slice(-limit));
  }

  /** 清空全部记录（通常配合会话 reset 使用） */
  clear(): void {
    this.records.length = 0;
  }

  /**
   * 生成一段简短的文本摘要，方便打印日志或注入上下文做「历史行为回顾」。
   * 例如：
   *   - [success] fetchWebPage({"url":"https://example.com"}) -> 3000 字符 (128ms)
   *   - [error] fetchWebPage({"url":""}) -> 参数错误：缺少 url 字段 (2ms)
   */
  toSummary(limit: number = 5): string {
    const latest = this.records.slice(-limit);
    if (latest.length === 0) return '(暂无工具调用记录)';

    return latest
      .map((record) => {
        const args = record.arguments ? JSON.stringify(record.arguments) : record.rawArguments || '{}';
        const outcome =
          record.status === 'success'
            ? `-> ${record.result?.length ?? 0} 字符`
            : record.status === 'error'
              ? `-> ${record.error ?? '未知错误'}`
              : '-> 执行中';
        const duration = record.durationMs === undefined ? '' : ` (${record.durationMs}ms)`;
        return `- [${record.status}] ${record.name}(${args}) ${outcome}${duration}`;
      })
      .join('\n');
  }

  /** 内部查找：callId 在协议里唯一，这里做一次兜底查找 */
  private find(callId: string): ToolCallRecord | undefined {
    return this.records.find((record) => record.callId === callId);
  }
}
