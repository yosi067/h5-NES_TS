/**
 * 盒子和說明書的印刷：封面用遊戲原本的封面圖，背面和內頁在這裡畫。
 * 內容來自 manual.ts；字的大小會自己縮到放得下為止。
 */
import { type GameFacts, known, type ManualPage, playRecord } from './manual';
import { makeCanvas, SOLID } from './textures';

type Ctx = CanvasRenderingContext2D;

const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
const PAPER = '#f3ecdb', INK = '#2c2622', SOFT = '#7a6c5d';
/** 不能排在一行最前面的標點。 */
const NO_START = /^[，。、；：！？）」』》％…]/;

/** 封面圖：crop 是扣掉補邊後的範圍（佔整張圖的比例）。 */
export interface BoxCover { image: CanvasImageSource & { width: number; height: number }; aspect: number; crop: [x: number, y: number, w: number, h: number] }

/** 中文一個字一個字斷行，英文單字和數字不拆開。 */
export function wrapText(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const piece of text.match(/[A-Za-z0-9'’.:/+-]+|\s+|[^]/gu) ?? []) {
    if (line && measure(line + piece) > width && !NO_START.test(piece)) { lines.push(line.trimEnd()); line = piece.trimStart(); } else line += piece;
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

const face = (c: Ctx, size: number, weight: number) => { c.font = `${weight} ${size}px ${FONT}`; };

/** 一行字，太長就縮小。 */
function oneLine(c: Ctx, text: string, x: number, y: number, size: number, weight: number, width: number): void {
  face(c, size, weight);
  const fit = Math.min(1, width / Math.max(1, c.measureText(text).width));
  if (fit < 1) face(c, size * fit, weight);
  c.fillText(text, x, y);
}

/** 一段字。@returns 寫完之後的 y */
function paragraph(c: Ctx, text: string, x: number, y: number, width: number, size: number, weight: number, leading: number, dry = false): number {
  face(c, size, weight);
  for (const line of wrapText(text, width, (part) => c.measureText(part).width)) {
    if (!dry) c.fillText(line, x, y + size * 0.88 + (leading - 1) * size / 2);
    y += size * leading;
  }
  return y;
}

/** 把圖放進框裡：cover 是填滿、多的裁掉。 */
function place(c: Ctx, { image, crop: [cx, cy, cw, ch] }: BoxCover, x: number, y: number, w: number, h: number, fill = false): void {
  const sw = image.width * cw, sh = image.height * ch, scale = (fill ? Math.max : Math.min)(w / sw, h / sh), dw = sw * scale, dh = sh * scale;
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  c.imageSmoothingEnabled = scale < 2;
  c.imageSmoothingQuality = 'high';
  c.drawImage(image, image.width * cx, image.height * cy, sw, sh, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  c.restore();
}

/** 螢幕上停下來的那一格；沒玩過就是空的。 */
function screen(c: Ctx, picture: ImageBitmap | null, x: number, y: number, w: number, h: number, note: string): void {
  c.fillStyle = '#121016';
  c.fillRect(x, y, w, h);
  if (picture) { place(c, { image: picture, aspect: 1, crop: [0, 0, 1, 1] }, x, y, w, h); return; }
  c.fillStyle = '#8d8494';
  c.textAlign = 'center';
  const size = w * 0.066, lines = (face(c, size, 500), wrapText(note, w * 0.8, (part) => c.measureText(part).width));
  lines.forEach((line, i) => c.fillText(line, x + w / 2, y + h / 2 + size * (0.35 + (i - (lines.length - 1) / 2) * 1.5)));
  c.textAlign = 'left';
}

const shade = (c: Ctx, w: number, h: number, accent: string) => {
  c.fillStyle = accent;
  c.fillRect(0, 0, w, h);
  const light = c.createLinearGradient(0, 0, w, h);
  light.addColorStop(0, 'rgba(255, 255, 255, .14)');
  light.addColorStop(0.5, 'rgba(255, 255, 255, 0)');
  light.addColorStop(1, 'rgba(0, 0, 0, .28)');
  c.fillStyle = light;
  c.fillRect(0, 0, w, h);
};

/** 盒子正面的長寬比：照封面，太長或太扁的收一點，兩旁補上底色。 */
export const boxAspect = (cover: { aspect: number } | null): number => (cover ? Math.min(1.7, Math.max(0.62, cover.aspect)) : 0.74);

const sizeOf = (aspect: number, longest: number): [number, number] => (aspect > 1 ? [longest, Math.round(longest / aspect)] : [Math.round(longest * aspect), longest]);

export function paintFront({ title, systemTitle }: GameFacts, accent: string, cover: BoxCover | null, longest: number): HTMLCanvasElement {
  const [w, h] = sizeOf(boxAspect(cover), longest), [canvas, c] = makeCanvas(w, h, SOLID);
  shade(c, w, h, accent);
  if (cover) { place(c, cover, 0, 0, w, h); return canvas; }
  // 沒有封面圖的遊戲：只寫片名和主機。
  const pad = w * 0.09;
  c.fillStyle = '#fff';
  const end = paragraph(c, title, pad, h * 0.2, w - pad * 2, w * 0.13, 800, 1.3);
  c.fillRect(pad, end + w * 0.05, w * 0.16, w * 0.014);
  c.globalAlpha = 0.85;
  oneLine(c, systemTitle, pad, h - pad, w * 0.06, 600, w - pad * 2);
  return canvas;
}

/** 盒子背面：簡介，以及自己的紀錄。 */
export function paintBack(facts: GameFacts, accent: string, aspect: number, picture: ImageBitmap | null, longest: number): HTMLCanvasElement {
  const [w, h] = sizeOf(aspect, longest), [canvas, c] = makeCanvas(w, h, SOLID), wide = aspect > 1.1;
  const stats = playRecord(facts).rows;
  const meta = [facts.year, facts.genre, facts.players].filter(known).join('　');
  const pad = Math.min(w, h) * 0.07, inner = w - pad * 2, shot = inner * (wide ? 0.44 : 0.56), column = wide ? inner - shot - pad : inner;
  const paint = (s: number, dry: boolean): number => {
    if (!dry) {
      shade(c, w, h, accent);
      c.fillStyle = PAPER;
      c.fillRect(pad * 0.45, pad * 0.45, w - pad * 0.9, h - pad * 0.9);
      c.fillStyle = accent;
    }
    c.textAlign = 'left';
    let y = paragraph(c, facts.title, pad, pad * 1.05, inner, s * 1.5, 800, 1.3, dry);
    if (!dry) { c.fillStyle = SOFT; oneLine(c, [facts.systemTitle, meta].filter(Boolean).join('　'), pad, y + s * 0.95, s * 0.82, 600, inner); }
    y += s * 1.75;
    const tall = shot * 0.75, aside = pad + shot + (wide ? pad : s * 0.9), room = w - pad - aside;
    if (!dry) c.fillStyle = INK;
    const textEnd = paragraph(c, facts.description, wide ? aside : pad, y, column, s, 500, 1.6, dry), top = wide ? y + s * 0.3 : textEnd + s * 0.7;
    if (!dry) {
      screen(c, picture, pad, top, shot, tall, '玩過之後，這裡會出現你停下來的畫面');
      c.fillStyle = SOFT;
      if (picture) oneLine(c, '上次停在這裡', pad, top + tall + s * 1.05, s * 0.78, 500, shot);
      stats.forEach(([label, value], i) => {
        // 橫的盒子寫在簡介下面，分成兩格；直的盒子寫在畫面旁邊，一項一項往下。
        const x = aside + (wide ? i * room * 0.56 : 0), at = wide ? textEnd + s * 1.5 : top + s * 0.8 + i * s * 2.9, space = wide ? room * (i ? 0.44 : 0.52) : room;
        c.fillStyle = SOFT;
        oneLine(c, label, x, at, s * 0.78, 600, space);
        c.fillStyle = accent;
        oneLine(c, value, x, at + s * 1.35, s * 1.15, 800, space);
      });
    }
    return Math.max(top + tall + (picture ? s * 1.5 : 0), textEnd + (wide ? s * 3.3 : 0)) + pad * 0.85;
  };
  let size = Math.sqrt(w * h) / (wide ? 13 : 15);
  while (size > 12 && paint(size, true) > h) size *= 0.95;
  paint(size, false);
  return canvas;
}

/** 盒子側邊：片名直著寫。 */
export function paintSpine(title: string, accent: string, w: number, h: number): HTMLCanvasElement {
  const [canvas, c] = makeCanvas(w, h, SOLID);
  shade(c, w, h, accent);
  c.fillStyle = '#fff';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.translate(w / 2, h / 2);
  c.rotate(Math.PI / 2);
  oneLine(c, title, 0, 0, w * 0.48, 700, h * 0.86);
  return canvas;
}

// ===== 說明書 =====

/** 一頁的長寬比。 */
export const PAGE_ASPECT = 0.74;

/** @param number 第幾頁（從 1 開始）；單數在右邊，雙數在左邊 */
export function paintPage(page: ManualPage, number: number, accent: string, cover: BoxCover | null, picture: ImageBitmap | null, h: number): HTMLCanvasElement {
  const w = Math.round(h * PAGE_ASPECT), [canvas, c] = makeCanvas(w, h, SOLID), pad = w * 0.085, inner = w - pad * 2, left = number % 2 === 0;
  c.textAlign = 'left';
  if (page.kind === 'cover') {
    shade(c, w, h, accent);
    c.fillStyle = PAPER;
    const art = { x: pad, y: h * 0.1, w: inner, h: h * 0.5 };
    if (cover) {
      const fit = Math.min(art.w / cover.aspect, art.h), iw = fit * cover.aspect;
      c.fillRect(w / 2 - iw / 2 - 8, art.y + (art.h - fit) / 2 - 8, iw + 16, fit + 16);
      place(c, cover, w / 2 - iw / 2, art.y + (art.h - fit) / 2, iw, fit);
    }
    const from = cover ? h * 0.65 : h * 0.24, size = w * 0.095;
    const end = paragraph(c, page.heading, pad, from, inner, size, 800, 1.3);
    c.globalAlpha = 0.85;
    oneLine(c, page.text[0], pad, end + size * 0.8, size * 0.5, 600, inner);
    c.globalAlpha = 1;
    oneLine(c, page.text[1], pad, h - pad, size * 0.56, 700, inner);
    return canvas;
  }
  if (page.kind === 'back') {
    shade(c, w, h, accent);
    c.fillStyle = PAPER;
    c.textAlign = 'center';
    oneLine(c, page.text[0], w / 2, h * 0.5, w * 0.062, 700, inner);
    c.globalAlpha = 0.8;
    oneLine(c, page.text[1], w / 2, h * 0.5 + w * 0.085, w * 0.046, 500, inner);
    return canvas;
  }
  c.fillStyle = PAPER;
  c.fillRect(0, 0, w, h);
  const paint = (s: number, dry: boolean): number => {
    if (!dry) { c.fillStyle = accent; oneLine(c, page.heading, pad, pad + s * 1.35, s * 1.6, 800, inner); c.fillRect(pad, pad + s * 2, inner, s * 0.1); }
    let y = pad + s * 2.9;
    if (page.kind === 'record') {
      const tall = inner * 0.75;
      if (!dry) {
        screen(c, picture, pad, y, inner, tall, page.text[0]);
        c.fillStyle = SOFT;
        if (picture) oneLine(c, page.text[0], pad, y + tall + s * 1.2, s * 0.82, 500, inner);
      }
      y += tall + (picture ? s * 2.1 : s * 1);
    }
    const names = (face(c, s * 0.92, 700), Math.max(0, ...page.rows.map(([label]) => c.measureText(label).width))) + s * 1.1;
    const half = (inner - s * 0.7) / 2;
    let right = false;
    for (const [i, [label, value]] of page.rows.entries()) {
      const tall = s * 1.62, pair = page.rows.length > 6 && value.length === 1, x = pad + (right ? half + s * 0.7 : 0), room = pair ? half : inner;
      if (!dry) {
        c.fillStyle = accent;
        c.beginPath();
        c.roundRect(x, y, names, tall, s * 0.3);
        c.fill();
        c.fillStyle = '#fff';
        c.textAlign = 'center';
        oneLine(c, label, x + names / 2, y + tall * 0.68, s * 0.92, 700, names - s * 0.4);
        c.textAlign = 'left';
        c.fillStyle = INK;
        oneLine(c, value, x + names + s * 0.5, y + tall * 0.69, s, 600, room - names - s * 0.5);
      }
      // 按鍵多的主機：只有一個字母的兩顆排一列，字才不會太小。
      const beside: boolean = pair && !right && page.rows[i + 1]?.[1].length === 1;
      if (!beside) y += tall + s * 0.34;
      right = beside;
    }
    if (page.rows.length) y += s * 0.6;
    if (page.kind === 'text') for (const text of page.text) {
      if (!dry) c.fillStyle = INK;
      y = paragraph(c, text, pad, y, inner, s, 500, 1.62, dry) + s * 0.5;
    }
    return y + pad * 1.2;
  };
  let size = w * 0.064;
  while (size > 12 && paint(size, true) > h) size *= 0.95;
  paint(size, false);
  c.fillStyle = SOFT;
  c.textAlign = left ? 'left' : 'right';
  oneLine(c, String(number), left ? pad : w - pad, h - pad * 0.6, w * 0.042, 600, inner);
  // 中間裝訂的地方暗一點。
  const fold = c.createLinearGradient(left ? w : 0, 0, left ? w * 0.86 : w * 0.14, 0);
  fold.addColorStop(0, 'rgba(70, 48, 30, .34)');
  fold.addColorStop(1, 'rgba(70, 48, 30, 0)');
  c.fillStyle = fold;
  c.fillRect(0, 0, w, h);
  return canvas;
}
