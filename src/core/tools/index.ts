// src/core/tools/index.ts
import { bingSearch, sogouSearch, webfetch, deepCrawler } from './websearch.js';

export function createAllToolsRegistry() {
  const definitions = [
    // 1. 多 Search 后端
    {
      name: "bing_search",
       description: "【必须优先调用】使用 Bing 搜索，返回网页标题、URL和摘要。",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } as const
    },
    {
      name: "sogou_search",
      description: "【找线索】使用搜狗搜索。当 Bing 失败时使用。",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } as const
    },
    // 2. Fetch 后端
    {
      name: "webfetch",
      description: "【读细节】抓取常规网页的正文（适合知乎、新闻、博客等静态页面）。",
      parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } as const
    },
    // 3. Crawler 后端 (全能深层)
    {
      name: "deep_crawler",
      description: "【啃硬骨头】全能深层网页抓取器。当 webfetch 无法抓取内容，或需要抓取淘宝、京东等重度动态渲染/反爬网站时，必须使用此工具。",
      parameters: { type: "object", properties: { url: { type: "string", description: "完整的网页 URL" } }, required: ["url"] } as const
    }
  ];

  const executors: Record<string, (args: any) => Promise<string>> = {
    bing_search: async (args: any) => await bingSearch(args.query),
    sogou_search: async (args: any) => await sogouSearch(args.query),
    webfetch: async (args: any) => await webfetch(args.url),
    deep_crawler: async (args: any) => await deepCrawler(args.url),
  };

  return { definitions, executors };
}