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

// ================== 1. Search 后端 ==================
export async function bingSearch(query: string): Promise<string> {
  console.log(`\n🔥🔥🔥 [底层真实调用了 Bing API] 搜索词: ${query}\n`);
  const start = Date.now();
  try {
    const res = await fetch(`https://cn.bing.com/search?q=${encodeURIComponent(query)}`, {
      headers: { 
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36", 
        "Accept-Language": "zh-CN,zh;q=0.9" 
      }
    });
    const html = await res.text();
    
    // 极简粗暴提取：直接找 <li class="b_algo"> 块，用正则去标签
    const results: string[] = [];
    const blocks = html.match(/<li class="b_algo"[\s\S]*?<\/li>/g) || [];
    for (let i = 0; i < Math.min(blocks.length, 3); i++) {
       const plainText = blocks[i].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
       results.push(`[结果 ${i+1}] ${plainText.slice(0, 200)}`);
    }
    
    return `⏱️ [Bing] 耗时: ${Date.now() - start}ms\n\n${results.join('\n\n') || '未找到有效结果'}`;
  } catch (e: any) { 
    return `Bing 搜索失败: ${e.message}`; 
  }
}

export async function sogouSearch(query: string): Promise<string> {
  const start = Date.now();
  try {
    const res = await fetch(`https://www.sogou.com/web?query=${encodeURIComponent(query)}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }
    });
    const html = await res.text();
    
    const results: string[] = [];
    const blocks = html.match(/<div class="vrwrap"[\s\S]*?<\/div>/g) || [];
    for (let i = 0; i < Math.min(blocks.length, 3); i++) {
       const plainText = blocks[i].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
       results.push(`[结果 ${i+1}] ${plainText.slice(0, 200)}`);
    }
    
    return `⏱️ [搜狗] 耗时: ${Date.now() - start}ms\n\n${results.join('\n\n') || '未找到有效结果'}`;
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