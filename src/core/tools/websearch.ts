// src/core/tools/websearch.ts
import { chromium } from 'playwright';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';

let browserInstance: any = null;
async function getBrowser() {
  if (!browserInstance) browserInstance = await chromium.launch({ headless: true });
  return browserInstance;
}

/**
 * 把用户的口语化长句洗成搜索引擎友好的关键词。
 * 例：「帮我查一下最近有什么好用的开源大模型推理框架推荐」
 *   -> 「开源大模型推理框架 推荐」
 *
 * 原因：搜索引擎对整句中文只做分词匹配，长句里的「帮我/查一下/最近有什么」这类
 * 虚词会抢走权重，导致真正的主体词被弱化（实测会退化成只搜「帮」字）。
 */
const STOP_PHRASES = [
  '帮我', '帮忙', '请问', '请帮', '我想', '我要', '想找', '帮忙找',
  '查一下', '查询一下', '搜一下', '搜索一下', '找一下', '看一下',
  '帮我查一下', '帮我搜一下', '帮我找一下', '帮我看看', '我想知道', '想了解',
  '最近', '近期', '目前', '现在', '有什么', '有哪些', '什么样的',
  '好用的', '比较好', '推荐一下', '推荐', '一下', '怎么样', '如何',
];

export function normalizeQuery(raw: string): string {
  let q = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!q) return '';

  // 按长度倒序替换，避免「帮我查一下」先被「帮我」吃掉半截
  for (const phrase of [...STOP_PHRASES].sort((a, b) => b.length - a.length)) {
    q = q.split(phrase).join(' ');
  }

  q = q
    .replace(/[？?！!。，,、；;：:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 兜底：清完虚词什么都不剩就退回原句
  return q || raw.trim();
}

function decodeEntities(str: string): string {
  // 用转义字符书写实体，避免编辑器/格式化工具把 & 之类当成 HTML 改写掉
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

/**
 * 解析 Bing RSS 结果（format=rss）。
 * 相比抓 HTML 的 class="b_algo"，RSS 是稳定契约：有 title/link/description，
 * 且对中文长尾查询的召回比网页版更稳定（网页版容易返回「帮」字词典页）。
 */
function parseBingRss(xml: string, limit: number): string[] {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  const results: string[] = [];
  for (const item of items) {
    if (results.length >= limit) break;
    const title = item.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
    const link = item.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '';
    const desc = item.match(/<description>([\s\S]*?)<\/description>/)?.[1] ?? '';
    const cleanTitle = decodeEntities(title.replace(/<[^>]+>/g, ''));
    if (!cleanTitle) continue;
    results.push(
      `[${results.length + 1}] ${cleanTitle}\nURL: ${decodeEntities(link)}\n摘要: ${decodeEntities(desc.replace(/<[^>]+>/g, '')).slice(0, 220) || '无摘要'}`,
    );
  }
  return results;
}

/** 解析 Bing 网页版 HTML（作为 RSS 失败时的兜底） */
function parseBingHtml(html: string, limit: number): string[] {
  const blocks = html.match(/<li class="b_algo"[\s\S]*?<\/li>/g) || [];
  const results: string[] = [];
  for (const block of blocks) {
    if (results.length >= limit) break;
    const plain = decodeEntities(block.replace(/<[^>]+>/g, ' '));
    if (!plain) continue;
    results.push(`[${results.length + 1}] ${plain.slice(0, 240)}`);
  }
  return results;
}

// ================== 1. Search 后端 ==================
export async function bingSearch(query: string): Promise<string> {
  const q = normalizeQuery(query);
  console.log(`\n🔥 [Bing] 原始: ${query}\n🔥 [Bing] 实际搜索: ${q}\n`);
  const start = Date.now();

  try {
    // 1) 优先用 RSS：结构化、稳定、中文长尾召回更好
    const rssRes = await fetch(
      `https://www.bing.com/search?format=rss&mkt=zh-CN&setlang=zh-CN&q=${encodeURIComponent(q)}`,
      { headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' } },
    );
    if (rssRes.ok) {
      const results = parseBingRss(await rssRes.text(), 5);
      if (results.length > 0) {
        return `⏱️ [Bing] 耗时: ${Date.now() - start}ms | 查询词: ${q}\n\n${results.join('\n\n')}`;
      }
    }

    // 2) 兜底：网页版 HTML
    const htmlRes = await fetch(`https://cn.bing.com/search?q=${encodeURIComponent(q)}`, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
    });
    const results = parseBingHtml(await htmlRes.text(), 5);
    return `⏱️ [Bing] 耗时: ${Date.now() - start}ms | 查询词: ${q}\n\n${
      results.join('\n\n') || '未找到有效搜索结果。'
    }`;
  } catch (e: any) {
    return `Bing 搜索失败: ${e.message}`;
  }
}

/**
 * 搜狗：先走 HTML，解析器同时兼容新旧两套 class。
 * 注意：搜狗对无头抓取有较强风控，恒 0 结果属于常态，因此只作为 Bing 失败后的第二选择。
 */
export async function sogouSearch(query: string): Promise<string> {
  const q = normalizeQuery(query);
  const start = Date.now();
  try {
    const res = await fetch(`https://www.sogou.com/web?query=${encodeURIComponent(q)}`, {
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
    });
    const html = await res.text();

    const results: string[] = [];
    // 新版搜狗用 vrwrap，旧版/不同场景用 rb / results
    const blocks =
      html.match(/<div[^>]*class="[^"]*vrwrap[^"]*"[\s\S]*?<\/div>\s*<\/div>/g) ||
      html.match(/<div[^>]*class="[^"]*results[^"]*"[\s\S]*?<\/div>\s*<\/div>/g) ||
      [];

    for (const block of blocks) {
      if (results.length >= 3) break;
      const text = decodeEntities(block.replace(/<[^>]+>/g, ' '));
      if (text && text.length > 10) results.push(`[${results.length + 1}] ${text.slice(0, 220)}`);
    }

    return `⏱️ [搜狗] 耗时: ${Date.now() - start}ms | 查询词: ${q}\n\n${
      results.join('\n\n') || '未抓取到有效结果（搜狗对无头抓取有风控，建议优先使用 bing_search）'
    }`;
  } catch (e: any) {
    return `搜狗搜索失败: ${e.message}`;
  }
}
// ================== 2. Fetch 后端 (适用于静态/常规网页) ==================
export async function webfetch(url: string): Promise<string> {
  const start = Date.now();
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.goto(url, { timeout: 20000, waitUntil: 'domcontentloaded' });
    const html = await page.content();
    const doc = new JSDOM(html, { url });
    const reader = new Readability(doc.window.document);
    const article = reader.parse();
    
    if (!article || !article.content) {
       const text = await page.evaluate(() => document.body.innerText);
       return `⏱️ 耗时: ${Date.now() - start}ms\n\n[原始文本]:\n${text.slice(0, 3000)}`;
    }
    const turndownService = new TurndownService({ headingStyle: 'atx' });
    turndownService.remove(['script', 'style', 'img', 'a']); 
    const markdown = turndownService.turndown(article.content);
    return `⏱️ 耗时: ${Date.now() - start}ms\n\n[正文]:\n${markdown.slice(0, 5000)}`;
  } catch (e: any) { return `抓取失败: ${e.message}`; } finally { await page.close(); }
}

// ================== 3. Crawler 后端 (全能深层抓取，专治淘宝/动态渲染) ==================
export async function deepCrawler(url: string): Promise<string> {
  const start = Date.now();
  // 开启无头模式（演示时可改成 false 弹出浏览器）
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  
  try {
    // 访问网页，等待网络空闲，应对 JS 动态渲染
    await page.goto(url, { timeout: 30000, waitUntil: 'networkidle' });
    // 强制等待 3 秒，让淘宝、京东等网站的特殊数据加载完毕
    await page.waitForTimeout(3000);

    // 对于复杂的反爬网站，Readability 可能失效，我们直接提取全页面的可见文本
    const fullText = await page.evaluate(() => document.body.innerText);
    
    // 简单清洗一下无用的换行
    const cleanText = fullText.replace(/\n{3,}/g, '\n\n').trim();
    
    return `⏱️ 耗时: ${Date.now() - start}ms\n\n[深层抓取结果]:\n${cleanText.slice(0, 6000)}`;
  } catch (e: any) {
    return `深层抓取失败: ${e.message}`;
  } finally {
    await browser.close();
  }
}