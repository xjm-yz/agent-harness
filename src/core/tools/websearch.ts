// src/core/tools/websearch.ts
//
// 搜索 & 抓取后端。
//
// 设计参考 deepseek-harness 的 capability seam 思路：把「搜索」抽象成
// 可替换的 Service Provider —— 上层（index.ts / fork.ts）只认 `searchWeb()`，
// 具体走哪家由环境变量决定，换供应商不需要改调用方。
//
//   可用 provider（按优先级自动选择，配了哪个 key 用哪个）：
//     1. tavily   —— TAVILY_API_KEY   （专为 Agent 设计，摘要质量最好）
//     2. serper   —— SERPER_API_KEY   （Google 结果，覆盖最广）
//     3. bocha    —— BOCHA_API_KEY    （博查，国内可直连）
//     4. bing-rss —— 无需 key          （兜底，抓 Bing 的 RSS 端点）
//
// 模糊搜索（口语长句）靠两层解决：
//   * normalizeQuery()：先剔除「帮我查一下/最近有什么」等虚词，避免退化成分词匹配；
//   * 第三方 API 本身语义理解强，长句也能召回。
//
import { chromium } from 'playwright';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';

// ============================================================================
// 类型
// ============================================================================

/** 一条搜索结果 */
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** 搜索供应商契约：新增一家只要实现这个接口并注册到 PROVIDERS */
export interface SearchProvider {
  /** 供应商名，用于日志 */
  name: string;
  /** 是否具备调用条件（通常是检查 API Key） */
  available(): boolean;
  /** 执行搜索 */
  search(query: string, limit: number): Promise<SearchResult[]>;
}

/** 搜索选项 */
export interface SearchOptions {
  /** 期望结果条数，默认 5 */
  limit?: number;
  /** 强制指定供应商（不传则自动选第一个可用的） */
  provider?: string;
}

// ============================================================================
// 查询词归一化（解决口语长句搜不出东西）
// ============================================================================

const STOP_PHRASES = [
  '帮我查一下', '帮我搜一下', '帮我找一下', '帮我看看', '我想知道', '想了解',
  '帮我', '帮忙', '请问', '请帮', '我想', '我要', '想找', '帮忙找',
  '查一下', '查询一下', '搜一下', '搜索一下', '找一下', '看一下',
  '最近', '近期', '目前', '现在', '有什么', '有哪些', '什么样的',
  '好用的', '比较好', '推荐一下', '推荐', '一下', '怎么样', '如何',
];

/**
 * 把口语化长句洗成搜索友好的关键词。
 *
 * 例：「帮我查一下最近有什么好用的开源大模型推理框架推荐」
 *   -> 「开源大模型推理框架」
 */
export function normalizeQuery(raw: string): string {
  const original = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!original) return '';

  let q = original;
  // 按长度倒序，避免「帮我查一下」被「帮我」先吃掉半截
  for (const phrase of [...STOP_PHRASES].sort((a, b) => b.length - a.length)) {
    q = q.split(phrase).join(' ');
  }

  q = q
    .replace(/[？?！!。，,、；;：:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 兜底：清完虚词什么都不剩就退回原句
  return q || original;
}

/** 解码常见 HTML 实体（用 \u 转义书写，避免被格式化工具当成 HTML 改写） */
function decodeEntities(str: string): string {
  return str
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/\u0026amp;/g, '\u0026')
    .replace(/\u0026quot;/g, '"')
    .replace(/\u0026#39;/g, "'")
    .replace(/\u0026lt;/g, '\u003c')
    .replace(/\u0026gt;/g, '\u003e')
    .replace(/\u0026nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// ============================================================================
// Provider: Tavily
// ============================================================================

const tavilyProvider: SearchProvider = {
  name: 'tavily',
  available: () => Boolean(process.env.TAVILY_API_KEY),
  async search(query, limit) {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.TAVILY_API_KEY}`,
      },
      body: JSON.stringify({
        query,
        max_results: limit,
        search_depth: 'basic',
        include_answer: false,
        include_raw_content: false,
      }),
    });
    if (!res.ok) throw new Error(`Tavily HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data: any = await res.json();
    return (data.results ?? []).slice(0, limit).map((item: any) => ({
      title: String(item.title ?? ''),
      url: String(item.url ?? ''),
      snippet: String(item.content ?? ''),
    }));
  },
};

// ============================================================================
// Provider: Serper (Google)
// ============================================================================

const serperProvider: SearchProvider = {
  name: 'serper',
  available: () => Boolean(process.env.SERPER_API_KEY),
  async search(query, limit) {
    const res = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': String(process.env.SERPER_API_KEY),
      },
      body: JSON.stringify({ q: query, num: limit, hl: 'zh-cn' }),
    });
    if (!res.ok) throw new Error(`Serper HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data: any = await res.json();
    return (data.organic ?? []).slice(0, limit).map((item: any) => ({
      title: String(item.title ?? ''),
      url: String(item.link ?? ''),
      snippet: String(item.snippet ?? ''),
    }));
  },
};

// ============================================================================
// Provider: 博查 Bocha（国内可直连）
// ============================================================================

const bochaProvider: SearchProvider = {
  name: 'bocha',
  available: () => Boolean(process.env.BOCHA_API_KEY),
  async search(query, limit) {
    const res = await fetch('https://api.bochaai.com/v1/web-search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.BOCHA_API_KEY}`,
      },
      body: JSON.stringify({ query, summary: true, count: limit }),
    });
    if (!res.ok) throw new Error(`Bocha HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data: any = await res.json();
    const pages: any[] = data?.data?.webPages?.value ?? [];
    return pages.slice(0, limit).map((item) => ({
      title: String(item.name ?? ''),
      url: String(item.url ?? ''),
      snippet: String(item.summary ?? item.snippet ?? ''),
    }));
  },
};

// ============================================================================
// Provider: Bing RSS（无需 Key 的兜底）
// ============================================================================

const bingRssProvider: SearchProvider = {
  name: 'bing-rss',
  available: () => true,
  async search(query, limit) {
    const res = await fetch(
      `https://www.bing.com/search?format=rss&mkt=zh-CN&setlang=zh-CN&q=${encodeURIComponent(query)}`,
      { headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' } },
    );
    if (!res.ok) throw new Error(`Bing RSS HTTP ${res.status}`);
    const xml = await res.text();
    const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
    const results: SearchResult[] = [];
    for (const item of items) {
      if (results.length >= limit) break;
      const title = decodeEntities(
        (item.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '').replace(/<[^>]+>/g, ''),
      );
      if (!title) continue;
      results.push({
        title,
        url: decodeEntities(item.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? ''),
        snippet: decodeEntities(
          (item.match(/<description>([\s\S]*?)<\/description>/)?.[1] ?? '').replace(/<[^>]+>/g, ''),
        ).slice(0, 300),
      });
    }
    return results;
  },
};

/** 全部 provider，按优先级排列 */
export const PROVIDERS: SearchProvider[] = [
  tavilyProvider,
  serperProvider,
  bochaProvider,
  bingRssProvider,
];

/** 当前实际可用的 provider 名字（方便启动时打印） */
export function availableProviders(): string[] {
  return PROVIDERS.filter((p) => p.available()).map((p) => p.name);
}

/** 把结果渲染成给模型看的文本 */
function renderResults(provider: string, query: string, results: SearchResult[]): string {
  if (results.length === 0) {
    return `[${provider}] 未找到与「${query}」相关的结果。`;
  }
  const body = results
    .map(
      (r, i) =>
        `[${i + 1}] ${r.title}\nURL: ${r.url}\n摘要: ${r.snippet || '无摘要'}`,
    )
    .join('\n\n');
  return `[${provider}] 查询词: ${query}\n\n${body}`;
}

// ============================================================================
// 对外主入口
// ============================================================================

/**
 * 搜索网页。自动选择第一个可用的 provider，失败时按顺序降级。
 *
 * @throws 当所有 provider 都失败时抛出聚合错误
 */
export async function searchWeb(rawQuery: string, options: SearchOptions = {}): Promise<string> {
  const limit = options.limit ?? 5;
  const query = normalizeQuery(rawQuery);
  const start = Date.now();

  const candidates = options.provider
    ? PROVIDERS.filter((p) => p.name === options.provider)
    : PROVIDERS.filter((p) => p.available());

  if (candidates.length === 0) {
    throw new Error(
      `没有可用的搜索 provider。请在 .env 中配置 TAVILY_API_KEY / SERPER_API_KEY / BOCHA_API_KEY 之一。`,
    );
  }

  const errors: string[] = [];
  for (const provider of candidates) {
    try {
      const results = await provider.search(query, limit);
      console.log(
        `🔍 [search] provider=${provider.name} query="${query}" results=${results.length} ${Date.now() - start}ms`,
      );
      if (results.length > 0) {
        return `${renderResults(provider.name, query, results)}\n\n⏱️ ${Date.now() - start}ms`;
      }
      errors.push(`${provider.name}: 0 条结果`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`⚠️ [search] provider=${provider.name} 失败: ${message}`);
      errors.push(`${provider.name}: ${message}`);
    }
  }

  throw new Error(`全部搜索 provider 均失败：\n${errors.join('\n')}`);
}

/** 打印当前搜索能力（demo 启动时调用） */
export function describeSearchBackend(): string {
  const names = availableProviders();
  const paid = PROVIDERS.filter((p) => p.available() && p.name !== 'bing-rss').map((p) => p.name);
  if (paid.length === 0) {
    return `搜索后端：${names.join(', ')}（仅兜底，建议配置 TAVILY_API_KEY 以获得模糊搜索能力）`;
  }
  return `搜索后端：${names.join(' → ')}`;
}

// ---------------------------------------------------------------------------
// 兼容旧 API：index.ts 之前注册的是 bing_search / sogou_search
// ---------------------------------------------------------------------------

/** @deprecated 用 searchWeb() 代替；保留仅为兼容旧调用点 */
export async function bingSearch(query: string): Promise<string> {
  return searchWeb(query);
}

/** @deprecated 搜狗对无头抓取有强风控，已降级为 searchWeb 的别名 */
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