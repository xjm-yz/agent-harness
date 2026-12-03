// src/core/tools/index.ts
//
// 工具注册表：只有「定义（给模型看）」和「执行器（本地运行）」两件事。
// 具体实现全部来自 websearch.ts，这里只做命名与参数校验。
//
import { searchWeb, webfetch, deepCrawler, describeSearchBackend } from './websearch.js';
import type { ToolRegistry } from '../agent-loop/fork.js';
import type { ToolDefinition } from '../session/types.js';

/** 从任意参数对象里安全取字符串字段 */
function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`参数 ${key} 缺失或不是非空字符串`);
  }
  return value.trim();
}

/**
 * 创建全部工具（定义 + 执行器）。
 *
 * 注意：搜索只有一个入口 `search_web`，改供应商只改环境变量，
 * 不再让模型在 bing_search / sogou_search 之间做选择。
 */
export function createAllToolsRegistry(): ToolRegistry {
  const definitions: ToolDefinition[] = [
    {
      name: 'search_web',
      description:
        '【必须优先调用】联网搜索。输入用户问题的核心关键词（不要带「帮我」「查一下」这类口语），返回网页标题、URL 和摘要。任何需要事实、时效信息的问题都必须先调用它。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词，2-8 个词最佳' },
          limit: { type: 'number', description: '返回条数，默认 5，最多 10' },
        },
        required: ['query'],
      },
    },
    {
      name: 'webfetch',
      description: '【读细节】抓取单个网页的正文并转成 Markdown。适合新闻、博客、文档等静态页面。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '完整的 http(s) URL' },
        },
        required: ['url'],
      },
    },
    {
      name: 'deep_crawler',
      description:
        '【啃硬骨头】用真实浏览器渲染后抓取全文。仅当 webfetch 抓不到内容，或目标是淘宝/京东等重度动态渲染网站时使用，速度较慢。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '完整的 http(s) URL' },
        },
        required: ['url'],
      },
    },
  ];

  const executors: ToolRegistry['executors'] = {
    search_web: async (args) => {
      const limitRaw = args.limit;
      const limit =
        typeof limitRaw === 'number' && Number.isFinite(limitRaw)
          ? Math.min(Math.max(Math.floor(limitRaw), 1), 10)
          : 5;
      return searchWeb(requireString(args, 'query'), { limit });
    },

    webfetch: async (args) => webfetch(requireString(args, 'url')),

    deep_crawler: async (args) => deepCrawler(requireString(args, 'url')),
  };

  return { definitions, executors };
}

/** 当前搜索后端描述，供 demo 启动时展示 */
export { describeSearchBackend };