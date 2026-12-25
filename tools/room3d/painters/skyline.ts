/**
 * 窗外的城市：遠、中、近三層樓群，走動時會前後錯開。
 *
 * 只給 tools/room3d/paint.mjs 用：預先畫好存成圖片，網頁只下載當下時段的那三張（見 src/room3d/skyline.ts）。
 */
import { makeCanvas, mulberry, type Ctx } from './surfaces';

export type Sky = 'day' | 'dusk' | 'night';

interface Look { sky: Array<[number, string]>; wall: [string, string][]; haze: string; street: string; lit: number; dim: string; warm: string[]; cool: string[]; signs: string[] }
const LOOKS: Record<Sky, Look> = {
  night: { sky: [[0, '#04060f'], [0.28, '#0a1029'], [0.46, '#1d1f4b'], [0.54, '#4a2f62'], [0.6, '#6d3a5c'], [1, '#20142c']], wall: [['#1b1d3d', '#3a2a4c'], ['#10132a', '#2b1f3a'], ['#090b18', '#1c1526']], haze: 'rgba(94,58,120,.5)', street: 'rgba(255,140,90,.34)', lit: 1, dim: 'rgba(120,140,210,.10)', warm: ['#ffd9a0', '#ffc98a', '#fff0d2', '#ffb870'], cool: ['#dfe9ff', '#bcd6ff', '#f4f7ff'], signs: ['#ff3d8f', '#27dfff', '#ff7a2b', '#b06bff', '#49ffb0'] },
  dusk: { sky: [[0, '#38427e'], [0.3, '#8a5a8c'], [0.46, '#e07f5e'], [0.54, '#ffb968'], [0.6, '#ffd79a'], [1, '#7a4a58']], wall: [['#a06a7c', '#d8936f'], ['#6b4566', '#a46a62'], ['#38294a', '#6b4550']], haze: 'rgba(255,176,120,.42)', street: 'rgba(255,190,120,.3)', lit: 0.55, dim: 'rgba(255,220,190,.12)', warm: ['#ffe2ac', '#ffd48a', '#fff1d4'], cool: ['#fff4e2'], signs: ['#ff6f9a', '#ffb35c', '#7fe0ff'] },
  day: { sky: [[0, '#4f9ada'], [0.34, '#9ccbee'], [0.54, '#dcebf4'], [0.62, '#eef0ec'], [1, '#c9d2d6']], wall: [['#b9cad6', '#cfd9de'], ['#93a7b6', '#b3c0c8'], ['#6f8290', '#94a2aa']], haze: 'rgba(226,238,246,.5)', street: 'rgba(255,255,255,.12)', lit: 0, dim: 'rgba(40,60,82,.42)', warm: ['#e9f3fa'], cool: ['#cfe2ee', '#a9c6d8'], signs: ['#c96a54', '#4a90b0', '#d9b060'] },
};

function tower(c: Ctx, random: () => number, look: Look, depth: number, x: number, top: number, w: number, bottom: number, unit: number): void {
  const [dark, light] = look.wall[depth], office = random() > 0.55, shade = c.createLinearGradient(0, top, 0, bottom);
  shade.addColorStop(0, dark); shade.addColorStop(0.55, dark); shade.addColorStop(1, light);
  c.globalAlpha = 1; c.fillStyle = shade; c.fillRect(x, top, w, bottom - top);
  // 樓頂：內縮的機房、水塔、天線。
  const cap = unit * (2 + random() * 4), inset = w * (0.12 + random() * 0.2);
  c.fillRect(x + inset, top - cap, w - inset * 2, cap);
  if (random() > 0.45) c.fillRect(x + inset + (w - inset * 2) * random() * 0.7, top - cap - unit * 2.4, unit * 2.6, unit * 2.4);
  if (random() > 0.6) { const ax = x + w * (0.3 + random() * 0.4), ah = unit * (6 + random() * 12); c.fillRect(ax, top - cap - ah, Math.max(1, unit * 0.22), ah); if (look.lit) { c.fillStyle = '#ff4a3a'; c.shadowColor = '#ff4a3a'; c.shadowBlur = unit * 2; c.fillRect(ax - unit * 0.25, top - cap - ah, unit * 0.6, unit * 0.6); c.shadowBlur = 0; } }
  // 受光的邊。
  c.fillStyle = look.dim; c.fillRect(x, top, Math.max(1, unit * 0.35), bottom - top);
  const floor = unit * (office ? 1.9 : 2.2), bay = unit * (office ? 1.25 : 1.75), wide = office ? bay * 0.86 : bay * 0.56, tall = floor * (office ? 0.52 : 0.5);
  const cols = Math.floor((w - unit) / bay), x0 = x + (w - cols * bay) / 2, busy = 0.25 + random() * 0.4;
  for (let y = top + floor * 0.8; y < bottom; y += floor) {
    // 同一層常常整排亮或整排暗。
    const mood = random(), odds = (office ? (mood > 0.72 ? 0.85 : mood > 0.4 ? 0.22 : 0.03) : busy * 0.8) * look.lit, tint = random() > 0.5 ? look.cool : look.warm;
    for (let k = 0; k < cols; k++) {
      const wx = x0 + k * bay + (bay - wide) / 2, on = random() < odds;
      c.globalAlpha = on ? 0.42 + random() * 0.55 : 1;
      c.fillStyle = on ? (office ? tint : look.warm)[Math.floor(random() * (office ? tint : look.warm).length)] : look.dim;
      c.fillRect(wx, y, wide, tall);
      if (on && !office && random() > 0.5) { c.globalAlpha = 0.5; c.fillStyle = dark; c.fillRect(wx, y, wide * (0.25 + random() * 0.4), tall); }
    }
  }
  c.globalAlpha = 1;
}

function sign(c: Ctx, random: () => number, look: Look, x: number, y: number, unit: number, time: Sky): void {
  const words = ['電玩', '中古遊戲', '拉麵', '咖啡', '24H', '唱片行', '理髮', '酒場', '模型店'], text = words[Math.floor(random() * words.length)], color = look.signs[Math.floor(random() * look.signs.length)];
  const s = unit * 3.4, h = [...text].length * s * 1.12 + s * 0.4;
  c.save();
  c.fillStyle = time === 'day' ? '#e9ecec' : 'rgba(8,8,18,.92)'; c.fillRect(x, y, s * 1.4, h);
  c.strokeStyle = color; c.lineWidth = unit * 0.28; c.strokeRect(x, y, s * 1.4, h);
  c.shadowColor = color; c.shadowBlur = time === 'night' ? unit * 5 : 0; c.fillStyle = color; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = `800 ${s}px "Noto Sans TC","Microsoft JhengHei",sans-serif`;
  [...text].forEach((ch, i) => { for (let n = 0; n < (time === 'night' ? 2 : 1); n++) c.fillText(ch, x + s * 0.7, y + s * 0.75 + i * s * 1.12); });
  c.restore();
}

/** depth 0 最遠（含天空）、1 中間、2 最近。畫面正中間是地平線。 */
export function skylineLayer(size: number, time: Sky, depth: 0 | 1 | 2): HTMLCanvasElement {
  const w = size * 4, h = size * 2, look = LOOKS[time], random = mulberry(77 + depth * 31), horizon = h * 0.56;
  const [canvas, c] = makeCanvas(w, h);
  if (depth === 0) {
    const sky = c.createLinearGradient(0, 0, 0, h);
    for (const [stop, color] of look.sky) sky.addColorStop(stop, color);
    c.fillStyle = sky; c.fillRect(0, 0, w, h);
    if (time === 'night') {
      for (let i = 0; i < 260; i++) { c.globalAlpha = random() ** 3 * 0.8; c.fillStyle = '#dfe6ff'; const r = 0.6 + random() * 1.2; c.fillRect(random() * w, random() * h * 0.42, r, r); }
      c.globalAlpha = 1;
      const mx = w * 0.36, my = h * 0.17, halo = c.createRadialGradient(mx, my, h * 0.01, mx, my, h * 0.26);
      halo.addColorStop(0, 'rgba(214,226,255,.5)'); halo.addColorStop(0.2, 'rgba(150,170,255,.14)'); halo.addColorStop(1, 'rgba(120,140,255,0)');
      c.fillStyle = halo; c.fillRect(0, 0, w, h * 0.5);
      c.fillStyle = '#eef2ff'; c.beginPath(); c.arc(mx, my, h * 0.021, 0, 7); c.fill();
      c.fillStyle = 'rgba(150,165,215,.35)'; for (const [dx, dy, r] of [[-0.006, -0.004, 0.006], [0.006, 0.005, 0.005], [0.003, -0.009, 0.003]]) { c.beginPath(); c.arc(mx + dx * h, my + dy * h, r * h, 0, 7); c.fill(); }
    } else {
      const sx = w * (time === 'dusk' ? 0.44 : 0.3), sy = h * (time === 'dusk' ? 0.47 : 0.12), sun = c.createRadialGradient(sx, sy, 0, sx, sy, h * 0.42);
      sun.addColorStop(0, 'rgba(255,248,224,.98)'); sun.addColorStop(0.06, 'rgba(255,232,180,.7)'); sun.addColorStop(1, 'rgba(255,210,150,0)');
      c.fillStyle = sun; c.fillRect(0, 0, w, h);
      // 雲：橫向壓扁的柔邊圓點疊起來，邊緣完全淡出。
      const tint = time === 'day' ? '255,255,255' : '255,206,176';
      for (let i = 0; i < 22; i++) {
        const cx = random() * w, cy = h * (0.08 + random() * 0.3), l = h * (0.05 + random() * 0.09);
        for (let k = 0; k < 14; k++) {
          c.save(); c.translate(cx + (random() - 0.5) * l * 3.4, cy + (random() - 0.5) * l * 0.34); c.scale(2.6, 0.5);
          const r = l * (0.35 + random() * 0.5), g = c.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, `rgba(${tint},.16)`); g.addColorStop(1, `rgba(${tint},0)`);
          c.fillStyle = g; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill(); c.restore();
        }
      }
    }
  }
  const unit = h * [0.0019, 0.0034, 0.0072][depth], rise = [0.09, 0.2, 0.24][depth], gap = [0, 0.12, 0.5][depth], width = [0.018, 0.036, 0.085][depth];
  for (let row = 0; row < (depth === 0 ? 2 : 1); row++) {
    for (let x = -w * 0.01; x < w;) {
      const bw = w * width * (0.55 + random() * 0.9), top = horizon - h * rise * (0.12 + random() ** 1.5 * 0.95) + row * h * 0.03;
      if (random() >= gap) { tower(c, random, look, depth, x, top, bw, h, unit); if (depth && random() > (depth === 2 ? 0.35 : 0.72)) sign(c, random, look, x + bw * (0.08 + random() * 0.62), top + h * (0.03 + random() * 0.08), unit * (depth === 2 ? 0.62 : 0.8), time); }
      x += bw * (depth === 2 ? 1.05 : 0.98);
    }
  }
  // 模糊只在整張畫完後做一次（每一筆都套濾鏡會把顯示卡卡死）。
  const [soft, sc] = makeCanvas(w, h);
  sc.filter = `blur(${(size / 1024 * [1.1, 0.8, 1][depth]).toFixed(2)}px)`;
  sc.drawImage(canvas, 0, 0);
  c.clearRect(0, 0, w, h); c.drawImage(soft, 0, 0);
  // 越遠越籠罩在光霧裡；底下是街上的光。
  c.globalCompositeOperation = depth ? 'source-atop' : 'source-over';
  const haze = c.createLinearGradient(0, horizon - h * 0.2, 0, h * 0.86);
  haze.addColorStop(0, look.haze.replace(/[\d.]+\)$/, '0)')); haze.addColorStop(0.7, look.haze.replace(/[\d.]+\)$/, `${[0.62, 0.34, 0.12][depth]})`)); haze.addColorStop(1, look.haze.replace(/[\d.]+\)$/, `${[0.8, 0.5, 0.2][depth]})`));
  c.fillStyle = haze; c.fillRect(0, horizon - h * 0.2, w, h);
  const street = c.createLinearGradient(0, h * 0.62, 0, h * 0.9); street.addColorStop(0, look.street.replace(/[\d.]+\)$/, '0)')); street.addColorStop(1, look.street);
  c.fillStyle = street; c.fillRect(0, h * 0.6, w, h);
  c.globalCompositeOperation = 'source-over';
  return canvas;
}
