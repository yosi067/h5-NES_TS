/**
 * 分享連結的預覽頁（網站的 g/代號/index.html），打包時每款遊戲產生一頁。
 * 通訊軟體只讀網頁開頭的說明，不會執行程式，所以封面和簡介要先寫好；人點進來就轉到大廳。
 */
export interface SharedGame {
  id: string;
  title: string;
  about: string;
  /** 預覽圖（1200×630）的完整網址；不知道網站網址時是 null。 */
  image: string | null;
}

const escape = (text: string) => text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]!));

/** @param site 網站的完整網址（結尾有 /）；不知道時是空字串 */
export function sharePage({ id, title, about, image }: SharedGame, site: string): string {
  const lobby = `../../?g=${id}`;
  const tag = (property: string, content: string) => `<meta property="og:${property}" content="${escape(content)}">`;
  return `<!DOCTYPE html>
<html lang="zh-TW">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(title)}｜H5-EMU</title>
<meta name="description" content="${escape(about)}">
${[
    tag('type', 'website'),
    tag('site_name', 'H5-EMU'),
    tag('locale', 'zh_TW'),
    tag('title', `來玩「${title}」`),
    tag('description', about),
    ...(site ? [tag('url', `${site}g/${id}/`)] : []),
    ...(image ? [tag('image', image), tag('image:width', '1200'), tag('image:height', '630')] : []),
  ].join('\n')}
<meta name="twitter:card" content="summary_large_image">
<script>location.replace('${lobby}');</script>
<noscript><meta http-equiv="refresh" content="0;url=${lobby}"></noscript>
</head>
<body><a href="${lobby}">打開「${escape(title)}」</a></body>
</html>
`;
}
