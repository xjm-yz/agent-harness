import type { Context, Plugin } from '@deepseek-ai/cordis';
import { createAllToolsRegistry } from '../core/tools/index.js';

/**
 * 把联网搜索工具挂到 Cordis 的 ctx.tools 上。
 *
 * 注意：registry 的结构是 { definitions, executors }，
 * 旧写法 Object.entries(registry) 会把 definitions / executors 当成工具名注册，属于 bug。
 */
export const searchPreset: Plugin = {
  name: 'search-preset',
  inject: ['tools'],
  apply(ctx: Context) {
    const { definitions, executors } = createAllToolsRegistry();

    for (const definition of definitions) {
      const executor = executors[definition.name];
      if (!executor) continue;
      // @ts-ignore ctx.tools 由运行时插件提供，这里的类型声明在宿主侧
      ctx.tools.register(definition.name, {
        definition,
        execute: executor,
      });
    }
  },
};