// src/core/tools/webfetch.ts
export async function webfetch(url: string): Promise<string> {
  const start = Date.now();
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
    });
    const html = await res.text();
    
    // 简单清洗 HTML (去 script, style, 标签)
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 5000); // 截断防超长

    return `[网页正文]\n耗时: ${Date.now() - start}ms\n内容: ${text}`;
  } catch (e) {
    return `抓取失败: ${e}`;
  }
}