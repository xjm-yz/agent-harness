// src/core/tools/webfetch.ts
//
// 这里只做「转发」，真正的实现放在 websearch.ts，避免同一套抓取逻辑维护两份。
// 保留这个文件是为了不破坏既有 import 路径（demo / preset / 测试）。
//
export { webfetch, deepCrawler, closeBrowser } from './websearch.js';