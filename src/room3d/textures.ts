/**
 * 海報與街機燈箱：在載入時畫出來的平面圖案。
 * 牆面、地板與窗外的城市是預先畫好的圖片檔，見 surfaces.ts 與 skyline.ts。
 */
import * as THREE from 'three';

type Ctx = CanvasRenderingContext2D;

export function toTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** 整張都畫滿、沒有透明的地方：送進顯示卡時不必逐點換算，快上許多。 */
export const SOLID: CanvasRenderingContext2DSettings = { alpha: false };

export function makeCanvas(width: number, height: number, settings: CanvasRenderingContext2DSettings = {}): [HTMLCanvasElement, Ctx] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return [canvas, canvas.getContext('2d', settings)!];
}

const DISPLAY_FONT = '"Arial Narrow", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';

/** 五張原創像素海報，放在同一張圖集（橫向五格）。 */
export const POSTER_COUNT = 5;
export function posterTexture(size: number): THREE.CanvasTexture {
  const pw = Math.round(size * 0.5), ph = Math.round(size * 0.7);
  const [canvas, ctx] = makeCanvas(pw * POSTER_COUNT, ph, SOLID);
  const pixel = (rows: string[], palette: Record<string, string>, cx: number, cy: number, s: number) => {
    const width = rows[0].length;
    rows.forEach((row, y) => [...row].forEach((c, x) => {
      if (!palette[c]) return;
      ctx.fillStyle = palette[c];
      ctx.fillRect(Math.round(cx + (x - width / 2) * s), Math.round(cy + (y - rows.length / 2) * s), Math.ceil(s), Math.ceil(s));
    }));
  };
  const pad = ['..aaaaaaaaaa..', '.aaaaaaaaaaaa.', 'aabaaaaaaaaaaa', 'abbbaaaaaacaaa', 'aabaaaddaaaaca', 'aaaaaaaaaaaaaa', '.aaa......aaa.', '..a........a..'];
  const ship = ['....a....', '....a....', '...aba...', '...aba...', '.c.aba.c.', '.caaaaac.', 'aaaabaaaa', 'a.aa.aa.a', '..d...d..'];
  const crown = ['a....a....a', 'aa..aaa..aa', 'aaaaaaaaaaa', 'aacaabaacaa', 'aaaaaaaaaaa', '.bbbbbbbbb.'];
  const joy = ['...aaa...', '..aaaaa..', '..aaaaa..', '...aaa...', '....b....', '....b....', '....b....', '.ccccccc.', 'ccccccccc'];
  const cart = ['.aaaaaaaaa.', 'aaaaaaaaaaa', 'aabbbbbbbaa', 'aabcbbbcbaa', 'aabbbcbbbaa', 'aabbbbbbbaa', 'aaaaaaaaaaa', '.aaadddaaa.'];
  const posters: Array<{ bg: [string, string]; title: string; sub: string; ink: string; art: [string[], Record<string, string>]; scale: number }> = [
    { bg: ['#f1542b', '#f7a531'], title: 'PLAYER ONE', sub: '一玩就天亮', ink: '#fff3d8', art: [pad, { a: '#2b1a2c', b: '#f7e9c9', c: '#ffde59', d: '#f1542b' }], scale: 0.052 },
    { bg: ['#0b1030', '#3a1d6e'], title: 'DEEP SPACE', sub: '銀河巡航 1986', ink: '#86f3ff', art: [ship, { a: '#e8ecff', b: '#38d7ff', c: '#ff4f8b', d: '#ffb02e' }], scale: 0.066 },
    { bg: ['#143d36', '#2f7d5b'], title: 'LEVEL 99', sub: '勇者不關機', ink: '#ffe9a8', art: [crown, { a: '#ffcf4a', b: '#d1503f', c: '#5fd0ff' }], scale: 0.062 },
    { bg: ['#f3ead6', '#e2d3b0'], title: 'INSERT COIN', sub: '再來一局', ink: '#b3202e', art: [joy, { a: '#d6293a', b: '#3a3a44', c: '#1e1e26' }], scale: 0.07 },
    { bg: ['#262a63', '#c93f7d'], title: 'BLOW & PLAY', sub: '吹一下就好了', ink: '#ffe15c', art: [cart, { a: '#d8dbe6', b: '#23253a', c: '#ffcf3f', d: '#8d90a3' }], scale: 0.062 },
  ];
  posters.forEach((poster, i) => {
    const x = i * pw;
    const g = ctx.createLinearGradient(x, 0, x, ph);
    g.addColorStop(0, poster.bg[0]);
    g.addColorStop(1, poster.bg[1]);
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, pw, ph);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, 0, pw, ph);
    ctx.clip();
    ctx.globalAlpha = 0.13;
    ctx.fillStyle = poster.ink;
    for (let k = 0; k < 9; k++) ctx.fillRect(x, ph * 0.62 + k * k * ph * 0.0052, pw, Math.max(1, k * 0.9));
    ctx.globalAlpha = 1;
    pixel(poster.art[0], poster.art[1], x + pw / 2, ph * 0.38, pw * poster.scale);
    ctx.textAlign = 'center';
    ctx.fillStyle = poster.ink;
    let fs = pw * 0.17;
    ctx.font = `900 ${fs}px ${DISPLAY_FONT}`;
    fs *= Math.min(1, pw * 0.86 / ctx.measureText(poster.title).width);
    ctx.font = `900 ${fs}px ${DISPLAY_FONT}`;
    ctx.fillText(poster.title, x + pw / 2, ph * 0.79);
    ctx.font = `700 ${pw * 0.07}px ${DISPLAY_FONT}`;
    ctx.fillText(poster.sub, x + pw / 2, ph * 0.88);
    ctx.restore();
  });
  return toTexture(canvas);
}

/** 三台街機的燈箱，一台一張圖：換遊戲時只重傳自己的，畫面才不會頓一下。 */
const MARQUEES: ReadonlyArray<[text: string, side: string, middle: string, ink: string]> = [
  ['H5 ARCADE', '#5b1f8c', '#ff7a2d', '#fff0b8'],
  ['TURBO CLUB', '#07305c', '#12b7d6', '#f5ffff'],
  ['NIGHT FIGHTER', '#5c0b2b', '#e8375f', '#ffe48a'],
];
export function marqueeTexture(size: number, row: number): THREE.CanvasTexture {
  // 字高落在 110–250 像素之間時，瀏覽器畫中文特別慢；不是夠小就是夠大。
  const w = size > 1024 ? 2048 : 640, h = Math.round(w * 0.28), [canvas, ctx] = makeCanvas(w, h, SOLID);
  // 先寫一次中文：字型第一次用到要花點時間載入，不要留到走進房間以後。
  drawMarquee(ctx, w, h, '電玩', '#000', '#000', '#fff');
  drawMarquee(ctx, w, h, ...MARQUEES[row]);
  return toTexture(canvas);
}

function drawMarquee(ctx: Ctx, w: number, h: number, text: string, a: string, b: string, ink: string): void {
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, a); g.addColorStop(0.5, b); g.addColorStop(1, a);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(255,255,255,.22)';
  ctx.lineWidth = h * 0.03;
  for (let k = -4; k < 16; k++) { ctx.beginPath(); ctx.moveTo(w / 2, h * 1.5); ctx.lineTo(k * w / 12, -10); ctx.stroke(); }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  let fs = h * 0.66;
  ctx.font = `italic 900 ${fs}px ${DISPLAY_FONT}`;
  fs *= Math.min(1, w * 0.88 / ctx.measureText(text).width);
  ctx.font = `italic 900 ${fs}px ${DISPLAY_FONT}`;
  ctx.lineWidth = fs * 0.16;
  ctx.strokeStyle = '#16081f';
  ctx.strokeText(text, w / 2, h * 0.53);
  ctx.fillStyle = ink;
  ctx.fillText(text, w / 2, h * 0.53);
}

/** 燈箱換成正在播的那款遊戲，底色取自它的畫面。 */
export function changeMarquee(texture: THREE.Texture, text: string, accent: string): void {
  const canvas = texture.image as HTMLCanvasElement, tone = new THREE.Color(accent), { h: hue, s } = tone.getHSL({ h: 0, s: 0, l: 0 });
  const shade = (light: number) => `#${tone.setHSL(hue, Math.min(0.85, s), light).getHexString()}`;
  drawMarquee(canvas.getContext('2d')!, canvas.width, canvas.height, text, shade(0.17), shade(0.42), '#fff3cf');
  texture.needsUpdate = true;
}
