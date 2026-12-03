// src/core/tools/index.ts
import { bingSearch, sogouSearch, webfetch, deepCrawler } from './websearch.js';

export function createAllToolsRegistry() {
  const definitions = [
    // 1. 严格按照老师要求：web-search
    {
      name: "web-search",
      description: "【必须优先调用】使用 Bing 搜索引擎搜索，返回网页标题、URL 和摘要。",
      parameters: { type: "object", properties: { query: { type: "string", description: "搜索关键词" } }, required: ["query"] } as const
    },
    // 2. 保留的多引擎融合（搜狗兜底）
    {
      name: "sogou_search",
      description: "【备用搜索引擎】使用搜狗搜索。当 web-search 没找到有效结果时，请立刻使用此工具。",
      parameters: { type: "object", properties: { query: { type: "string", description: "搜索关键词" } }, required: ["query"] } as const
    },
    // 3. 严格按照老师要求：web-fetch
    {
      name: "web-fetch",
      description: "【读细节】抓取指定网页的正文内容（适合知乎、新闻、博客等静态页面）。",
      parameters: { type: "object", properties: { url: { type: "string", description: "完整的网页 URL" } }, required: ["url"] } as const
    },
    // 4. 保留的重型爬虫（全能深层）
    {
      name: "deep_crawler",
      description: "【啃硬骨头】全能深层网页抓取器。当 web-fetch 无法抓取内容，或需要抓取淘宝、京东等重度动态渲染/反爬网站时，必须使用此工具。",
      parameters: { type: "object", properties: { url: { type: "string", description: "完整的网页 URL" } }, required: ["url"] } as const
    }
  ];

  const executors: Record<string, (args: any) => Promise<string>> = {
    // 👇 注意：这里的 key 必须加引号，因为带连字符
    "web-search": async (args: any) => await bingSearch(args.query),
    "sogou_search": async (args: any) => await sogouSearch(args.query),
    "web-fetch": async (args: any) => await webfetch(args.url),
    "deep_crawler": async (args: any) => await deepCrawler(args.url),
  };

  return { definitions, executors };
}

// 兼容旧 demo 的导出
export function createCrawlerToolRegistry() {
  return createAllToolsRegistry();
}