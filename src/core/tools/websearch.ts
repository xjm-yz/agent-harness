// src/core/tools/websearch.ts
//
// 搜索 & 抓取后端。
//
// 搜索统一走 DeepSeek 自带的联网搜索能力（server-side web_search）：
//   仍然请求 /chat/completions，但请求体带上 `tools: [{ type: 'deepseek_web_search' }]`，
//   由 DeepSeek 在服务端完成「发起搜索 + 抓取 + 汇总」，我们只负责解析结果。
//
// 为什么不用 Tavily / Serper / Bing 抓 HTML？
//   - 那些方案需要额外的 API Key、还要自己解析 HTML，中文/社媒覆盖差；
//   - DeepSeek 的 deep_search 会并行发起多组 query，召回小红书/头条/搜狐等
//     更贴近真实用户的链接，摘要质量更高，且无需额外 Key。
//
// 注意：
//   - 联网搜索工具只支持 `deepseek-flash`，所以这里模型写死；
//   - 不设置 tool_choice，是否联网交给模型自行决定（避免强制联网把闲聊也搜一遍）。
//
import { chromium } from 'playwright';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';

import { DEEPSEEK_BASE_URL } from '../llm/deepseek.js';

// ============================================================================
// 类型
// ============================================================================

/** 一条搜索结果 */
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** 搜索选项 */
export interface SearchOptions {
  /** 期望结果条数，默认 5 */
  limit?: number;
}

// ============================================================================
// 常量
// ============================================================================

/** DeepSeek 联网搜索工具只支持该模型 */
const WEB_SEARCH_MODEL = 'deepseek-flash';

/** 抓取网页时使用的 User-Agent */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** 让模型把搜索意图收敛到关键词的 system 提示 */
const SEARCH_SYSTEM_PROMPT =
  '你是联网搜索助手。请针对用户的问题发起联网搜索，尽量覆盖不同角度（如核心事实、图片/社媒、最新进展），然后据此回答。';

// ============================================================================
// DeepSeek 联网搜索：调用 /chat/completions + tools:[deepseek_web_search]
// ============================================================================

/** DeepSeek web_search 返回的单个来源（结构取自真实响应） */
interface DeepSeekSource {
  type?: string;
  url?: string;
  title?: string;
  snippet?: string;
  site_name?: string;
  published_at?: string;
}

/** 一条 url_citation（annotations 里的引用） */
interface UrlCitation {
  type?: string;
  url_citation?: { url?: string; title?: string };
}

/**
 * 调用 DeepSeek 联网搜索，返回归一化后的搜索结果列表。
 *
 * 真实响应结构（节选）：
 *   choices[0].message.server_tool_calls[]
 *     .calls[]
 *       .type = 'deepseek_web_search'
 *       .sources[] = { url, title, snippet, site_name, published_at, ... }
 *   choices[0].message.annotations[] = { type: 'url_citation', url_citation: { url, title } }
 *
 * 优先用 sources（有摘要），sources 不够再用 annotations 的引用补足。
 */
async function deepseekWebSearch(query: string, limit: number): Promise<SearchResult[]> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new Error('缺少 DEEPSEEK_API_KEY：联网搜索需要配置在 .env 或环境变量中');
  }

  const res = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: WEB_SEARCH_MODEL,
      messages: [
        { role: 'system', content: SEARCH_SYSTEM_PROMPT },
        { role: 'user', content: query },
      ],
      // 声明使用 DeepSeek 服务端联网搜索工具
      tools: [{ type: 'deepseek_web_search' }],
      // 不设置 tool_choice，让模型自行决定是否联网
    }),
  });

  if (!res.ok) {
    throw new Error(`DeepSeek 联网搜索失败 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  const data: any = await res.json();
  const message: any = data?.choices?.[0]?.message ?? {};

  const results: SearchResult[] = [];
  const seen = new Set<string>();

  const push = (url: string, title: string, snippet: string) => {
    const cleanUrl = (url ?? '').trim();
    if (!cleanUrl || seen.has(cleanUrl)) return;
    if (results.length >= limit) return;
    seen.add(cleanUrl);
    results.push({
      title: (title ?? '').trim() || cleanUrl,
      url: cleanUrl,
      snippet: (snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
    });
  };

  // 1) 主来源：server_tool_calls -> calls -> sources
  const serverCalls: any[] = message.server_tool_calls ?? [];
  for (const group of serverCalls) {
    const calls: any[] = group?.calls ?? [];
    for (const call of calls) {
      if (call?.type && call.type !== 'deepseek_web_search') continue;
      const sources: DeepSeekSource[] = call?.sources ?? [];
      for (const source of sources) {
        if (source?.type && source.type !== 'url') continue;
        push(
          String(source.url ?? ''),
          String(source.title ?? ''),
          String(source.snippet ?? ''),
        );
      }
    }
  }

  // 2) 补足：annotations 里的 url_citation（无摘要）
  if (results.length < limit) {
    const annotations: UrlCitation[] = message.annotations ?? [];
    for (const annotation of annotations) {
      if (annotation?.type !== 'url_citation') continue;
      const citation = annotation.url_citation ?? {};
      push(String(citation.url ?? ''), String(citation.title ?? ''), '');
    }
  }

  return results;
}

// ============================================================================
// 渲染 & 对外主入口
// ============================================================================

/** 把结果渲染成给模型看的文本 */
function renderResults(query: string, results: SearchResult[]): string {
  if (results.length === 0) {
    return `[deepseek] 未找到与「${query}」相关的结果。`;
  }
  const body = results
    .map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\n摘要: ${r.snippet || '无摘要'}`)
    .join('\n\n');
  return `[deepseek] 查询词: ${query}\n\n${body}`;
}

/**
 * 搜索网页（DeepSeek 自带联网搜索）。
 *
 * @throws 当缺少 Key 或接口失败时抛出
 */
export async function searchWeb(rawQuery: string, options: SearchOptions = {}): Promise<string> {
  const limit = Math.min(Math.max(options.limit ?? 5, 1), 10);
  const query = (rawQuery ?? '').trim();
  const start = Date.now();

  if (!query) {
    throw new Error('搜索查询词不能为空');
  }

  const results = await deepseekWebSearch(query, limit);
  console.log(
    `🔍 [search] provider=deepseek query="${query}" results=${results.length} ${Date.now() - start}ms`,
  );

  return `${renderResults(query, results)}\n\n⏱️ ${Date.now() - start}ms`;
}

/** 打印当前搜索能力（demo 启动时调用） */
export function describeSearchBackend(): string {
  return '搜索后端：deepseek（DeepSeek 自带联网搜索，模型 deepseek-flash）';
}

// ---------------------------------------------------------------------------
// 兼容旧 API：index.ts / 历史 demo 之前注册的是 bing_search / sogou_search
// ---------------------------------------------------------------------------

/** @deprecated 用 searchWeb() 代替；保留仅为兼容旧调用点 */
export async function bingSearch(query: string): Promise<string> {
  return searchWeb(query);
}

/** @deprecated 用 searchWeb() 代替；保留仅为兼容旧调用点 */
export async function sogouSearch(query: string): Promise<string> {
  return searchWeb(query);
}

// ============================================================================
// 网页抓取
// ============================================================================

let browserInstance: any = null;
async function getBrowser() {
  if (!browserInstance) browserInstance = await chromium.launch({ headless: true });
  return browserInstance;
}

/**
 * 抓取网页正文：优先静态 fetch + Readability（快、无浏览器开销），
 * 正文太小就降级到 Playwright 渲染（应对 SPA / 反爬站点）。
 */
export async function webfetch(url: string, maxChars = 5000): Promise<string> {
  const start = Date.now();

  // 1) 静态抓取
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
      redirect: 'follow',
    });
    if (res.ok) {
      const html = await res.text();
      const doc = new JSDOM(html, { url });
      const article = new Readability(doc.window.document).parse();
      if (article?.content) {
        const turndown = new TurndownService({ headingStyle: 'atx' });
        turndown.remove(['script', 'style', 'img', 'a']);
        const markdown = turndown.turndown(article.content).trim();
        if (markdown.length > 200) {
          return `[正文] ${article.title ?? url}\n⏱️ ${Date.now() - start}ms\n\n${markdown.slice(0, maxChars)}`;
        }
      }
    }
  } catch {
    // 静态失败，继续走浏览器
  }

  // 2) Playwright 渲染兜底
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.goto(url, { timeout: 20000, waitUntil: 'domcontentloaded' });
    const html = await page.content();
    const doc = new JSDOM(html, { url });
    const article = new Readability(doc.window.document).parse();

    if (!article?.content) {
      const text: string = await page.evaluate(() => document.body.innerText);
      return `[原始文本] ${url}\n⏱️ ${Date.now() - start}ms\n\n${text.slice(0, maxChars)}`;
    }

    const turndown = new TurndownService({ headingStyle: 'atx' });
    turndown.remove(['script', 'style', 'img', 'a']);
    const markdown = turndown.turndown(article.content);
    return `[正文] ${article.title ?? url}\n⏱️ ${Date.now() - start}ms\n\n${markdown.slice(0, maxChars)}`;
  } catch (error) {
    return `抓取失败: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    await page.close();
  }
}

/**
 * 深层抓取：强制浏览器渲染 + 等网络空闲，专治淘宝/京东等重度动态页面。
 */
export async function deepCrawler(url: string, maxChars = 6000): Promise<string> {
  const start = Date.now();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.goto(url, { timeout: 30000, waitUntil: 'networkidle' });
    await page.waitForTimeout(3000);

    const fullText: string = await page.evaluate(() => document.body.innerText);
    const cleanText = fullText.replace(/\n{3,}/g, '\n\n').trim();

    return `[深层抓取] ${url}\n⏱️ ${Date.now() - start}ms\n\n${cleanText.slice(0, maxChars)}`;
  } catch (error) {
    return `深层抓取失败: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    await browser.close();
  }
}

/** 关闭复用的浏览器实例（进程退出前调用，避免残留） */
export async function closeBrowser(): Promise<void> {
  if (browserInstance) {
    await browserInstance.close();
    browserInstance = null;
  }
}