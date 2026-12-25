/**
 * 卡帶標籤與片名牌的畫法。背景執行緒（label-worker.ts）和主程式共用，所以不碰網頁元素；
 * 開不了背景執行緒的瀏覽器由主程式自己畫。
 */
type Pen = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** 標籤上的片名與主色。 */
export interface LabelText { title: string; accent: string }
interface CoverArt { image: ImageBitmap; sx: number; sy: number; sw: number; sh: number; tone: string }
/** 封面扣掉補邊後的範圍（佔整張圖的比例）與長寬比。 */
export interface Cut { aspect: number; crop: [x: number, y: number, w: number, h: number] }

/** 一份要印的東西：一張卡帶標籤，或是一排片名牌。 */
export interface PrintJob {
  kind: 'label' | 'tags';
  /** 一格多大。 */
  w: number;
  h: number;
  items: LabelText[];
  /** 封面的網址，照順序試到能用的為止；都沒有就只印片名。padded：四周有米色補邊。 */
  covers: Array<{ url: string; padded: boolean }>;
}
/** 印好的像素：每點四個位元組，最下面一列在最前面，和貼圖的排法一樣。 */
export interface Print { pixels: ArrayBuffer; cut: Cut | null }

/** 片名牌的底色。 */
export const BOARD = '#17131a';
const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';

/** 畫在一般記憶體裡的畫布：不跟房間搶顯示卡，讀回來也不用等。 */
function paper(width: number, height: number): Pen {
  const canvas = typeof document === 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext('2d', { willReadFrequently: true }) as Pen | null;
  if (!pen) throw new Error('這裡不能畫圖');
  return pen;
}

let probe: Pen | null = null;

/** 封面圖四周有米色補邊，找出真正的圖面範圍與平均色。@param padded 大張封面沒有補邊，整張都是圖 */
function trimCover(image: ImageBitmap, padded: boolean): CoverArt {
  const w = 60, h = 80;
  probe ??= paper(w, h);
  probe.drawImage(image, 0, 0, w, h);
  const data = probe.getImageData(0, 0, w, h).data;
  const isPad = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) < 26;
  };
  const rowPad = (y: number) => { for (let x = 0; x < w; x++) if (!isPad(x, y)) return false; return true; };
  const colPad = (x: number) => { for (let y = 0; y < h; y++) if (!isPad(x, y)) return false; return true; };
  let top = 0, bottom = h - 1, left = 0, right = w - 1;
  if (padded) while (top < h * 0.45 && rowPad(top)) top++;
  if (padded) while (bottom > h * 0.55 && rowPad(bottom)) bottom--;
  if (padded) while (left < w * 0.45 && colPad(left)) left++;
  if (padded) while (right > w * 0.55 && colPad(right)) right--;
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = top; y <= bottom; y += 3) for (let x = left; x <= right; x += 3) {
    const i = (y * w + x) * 4;
    r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
  }
  const dark = 0.42 / Math.max(1, n);
  const kx = image.width / w, ky = image.height / h;
  const inset = 0.6;
  return {
    image, tone: `rgb(${Math.round(r * dark)},${Math.round(g * dark)},${Math.round(b * dark)})`,
    sx: (left + (left ? inset : 0)) * kx, sy: (top + (top ? inset : 0)) * ky,
    sw: (right - left + 1 - (left ? inset * 2 : 0)) * kx, sh: (bottom - top + 1 - (top ? inset * 2 : 0)) * ky,
  };
}

/** 下載一張封面。@returns 下載不到就是 null */
async function fetchArt(url: string, padded: boolean): Promise<CoverArt | null> {
  if (!url) return null;
  try {
    const response = await fetch(url);
    return response.ok ? trimCover(await createImageBitmap(await response.blob()), padded) : null;
  } catch { return null; }
}

function drawCover(c: Pen, art: CoverArt, x: number, y: number, w: number, h: number): void {
  const scale = Math.max(w / art.sw, h / art.sh);
  const sw = w / scale, sh = h / scale;
  c.imageSmoothingQuality = 'high';
  // 遊戲標題幾乎都在封面上緣，裁切時多留上面。
  c.drawImage(art.image, art.sx + (art.sw - sw) / 2, art.sy + (art.sh - sh) * 0.12, sw, sh, x, y, w, h);
}

/** 依寬度換行；放不下時縮字，最多 maxLines 行。 */
function drawTitle(c: Pen, text: string, x: number, y: number, w: number, h: number, maxSize: number, maxLines: number, least = 0.42): void {
  // 字寬與字級成正比：每個詞只量一次，之後換字級直接按比例算（兩百多張標籤逐級重量會很慢）。
  c.font = `800 100px ${FONT}`;
  const tokens = (text.match(/[A-Za-z0-9'.!?:&-]+\s*|\s+|./gu) ?? []).map((token) => ({ token, width: c.measureText(token).width / 100 }));
  for (let size = maxSize; size >= maxSize * least; size *= 0.92) {
    const lines: Array<{ text: string; width: number }> = [];
    let line = { text: '', width: 0 };
    for (const { token, width } of tokens) {
      if (line.text && (line.width + width) * size > w) { lines.push(line); line = { text: token.trimStart(), width }; } else { line.text += token; line.width += width; }
    }
    if (line.text.trim()) lines.push(line);
    const pitch = size * 1.18;
    const tooWide = lines.some((l) => l.width * size > w);
    if ((lines.length > maxLines || lines.length * pitch > h || tooWide) && size * 0.92 >= maxSize * least) continue;
    c.font = `800 ${size}px ${FONT}`;
    lines.slice(0, maxLines).forEach((l, i) => c.fillText(l.text.trim(), x, y + (h - Math.min(lines.length, maxLines) * pitch) / 2 + pitch * (i + 0.5), w));
    return;
  }
}

/** 一張卡帶標籤：橫式封面整張滿版；直式封面在左、大字標題在右。片名另外寫在層板前緣的標示牌上。 */
function drawLabel(c: Pen, w: number, h: number, { title, accent }: LabelText, art: CoverArt | null): void {
  c.textBaseline = 'middle';
  c.fillStyle = art?.tone ?? accent;
  c.fillRect(0, 0, w, h);
  if (art && art.sw / art.sh >= 1.12) {
    drawCover(c, art, 0, 0, w, h);
  } else {
    // 標籤很扁時，直式封面只取中段，人物與標誌才夠大。
    const aw = art ? Math.min(w * 0.54, h * Math.max(art.sw / art.sh, 1.06)) : 0;
    if (art) drawCover(c, art, 0, 0, aw, h);
    const pad = w * 0.03;
    c.fillStyle = accent;
    c.fillRect(aw, 0, Math.max(2, w * 0.014), h);
    c.textAlign = 'center';
    c.fillStyle = '#fff';
    drawTitle(c, title, (aw + w) / 2 + w * 0.007, h * 0.05, w - aw - pad * 2, h * 0.9, h * 0.36, 3);
  }
  c.strokeStyle = 'rgba(0,0,0,.35)';
  c.lineWidth = Math.max(1, h * 0.012);
  c.strokeRect(0, 0, w, h);
}

/** 層板前緣的一塊片名牌。@param title 空字串就是空白的牌子 */
function drawTag(c: Pen, x: number, w: number, h: number, { title, accent }: LabelText): void {
  c.fillStyle = BOARD;
  c.fillRect(x, 0, w, h);
  if (!title) return;
  c.fillStyle = accent;
  c.fillRect(x, 0, w * 0.02, h);
  c.textBaseline = 'middle';
  c.textAlign = 'center';
  c.fillStyle = '#ffe9c9';
  drawTitle(c, title, x + w * 0.51, 0, w * 0.94, h, h * 0.7, 1, 0.64);
}

let sheet: Pen | null = null;

/** 印一份。封面下載不到時改印只有片名的標籤。 */
export async function press({ kind, w, h, items, covers }: PrintJob): Promise<Print> {
  let art: CoverArt | null = null;
  for (const { url, padded } of covers) if (!art) art = await fetchArt(url, padded);
  // 從這裡開始一口氣做完，好幾份同時在印也不會畫在一起。
  const width = w * items.length, c = sheet ??= paper(width, h), { canvas } = c;
  if (canvas.width !== width || canvas.height !== h) { canvas.width = width; canvas.height = h; }
  if (kind === 'tags') items.forEach((item, i) => drawTag(c, i * w, w, h, item)); else drawLabel(c, w, h, items[0], art);
  const cut: Cut | null = art && { aspect: art.sw / art.sh, crop: [art.sx / art.image.width, art.sy / art.image.height, art.sw / art.image.width, art.sh / art.image.height] };
  // 解開的圖很佔記憶體，用完就關。
  art?.image.close();
  const { data } = c.getImageData(0, 0, width, h), row = width * 4, pixels = new Uint8Array(data.length);
  for (let y = 0; y < h; y++) pixels.set(data.subarray(y * row, (y + 1) * row), (h - 1 - y) * row);
  return { pixels: pixels.buffer, cut };
}
