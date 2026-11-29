export async function fetchWebPage(url: string): Promise<string> {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return `抓取失败，状态码: ${response.status}`;
    }
    const html = await response.text();
    // 简单去掉 HTML 标签，只留纯文本，方便大模型阅读
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return text.substring(0, 3000); // 截取前3000字，防止太长超出限制
  } catch (error) {
    return `请求网页出错: ${error}`;
  }
}