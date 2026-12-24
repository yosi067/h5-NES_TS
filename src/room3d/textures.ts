/**
 * 收藏室的表面貼圖：磚、木紋、水泥、皮革、窗外城市與海報，全部在載入時畫出來，不需下載圖檔。
 * 形狀一律來自 3D Builds 的模型；這裡只負責表面圖案。
 */
import * as THREE from 'three';
import type { Sky } from './lighting';

type Ctx = CanvasRenderingContext2D;

function mulberry(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 可無縫拼接的多層雜訊，回傳 0–1。 */
function tileNoise(size: number, cells: number, octaves: number, seed: number, stretch = 1): Float32Array {
  const out = new Float32Array(size * size);
  let amplitude = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const nx = cells << o;
    const ny = Math.max(1, Math.round(nx * stretch));
    const random = mulberry(seed + o * 977);
    const grid = new Float32Array(nx * ny);
    for (let i = 0; i < grid.length; i++) grid[i] = random();
    // 每一列的水平位置都相同，先算好一次。
    const left = new Uint16Array(size), right = new Uint16Array(size), ease = new Float32Array(size);
    for (let x = 0; x < size; x++) {
      const fx = x / size * nx, x0 = Math.floor(fx), t = fx - x0;
      left[x] = x0; right[x] = (x0 + 1) % nx; ease[x] = t * t * (3 - 2 * t);
    }
    for (let y = 0; y < size; y++) {
      const fy = y / size * ny;
      const y0 = Math.floor(fy), y1 = (y0 + 1) % ny;
      let ty = fy - y0; ty = ty * ty * (3 - 2 * ty);
      const above = y0 * nx, below = y1 * nx;
      for (let x = 0; x < size; x++) {
        const x0 = left[x], x1 = right[x], tx = ease[x];
        const top = grid[above + x0] * (1 - tx) + grid[above + x1] * tx;
        const bottom = grid[below + x0] * (1 - tx) + grid[below + x1] * tx;
        out[y * size + x] += (top * (1 - ty) + bottom * ty) * amplitude;
      }
    }
    total += amplitude;
    amplitude *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function toTexture(canvas: HTMLCanvasElement, srgb: boolean, repeat = true): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

/** read：畫完要把像素讀回來的畫布，放在一般記憶體裡畫，讀的時候才不用等顯示卡。 */
export function makeCanvas(width: number, height: number, read = false): [HTMLCanvasElement, Ctx] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return [canvas, canvas.getContext('2d', { willReadFrequently: read })!];
}

interface Surface { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture }

/** 由每個像素的顏色、高度與粗糙度一次產生三張貼圖。 */
function surface(size: number, strength: number, shade: (x: number, y: number, i: number) => [number, number, number, number, number]): Surface {
  const height = new Float32Array(size * size);
  const color = new ImageData(size, size);
  const rough = new ImageData(size, size);
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i++) {
    const p = shade(x, y, i), k = i * 4;
    color.data[k] = p[0]; color.data[k + 1] = p[1]; color.data[k + 2] = p[2]; color.data[k + 3] = 255;
    rough.data[k + 1] = p[4] * 255; rough.data[k + 3] = 255;
    height[i] = p[3];
  }
  const normal = new ImageData(size, size);
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i++) {
    const dx = (height[y * size + (x + 1) % size] - height[y * size + (x + size - 1) % size]) * strength;
    const dy = (height[((y + 1) % size) * size + x] - height[((y + size - 1) % size) * size + x]) * strength;
    const l = 1 / Math.sqrt(dx * dx + dy * dy + 1);
    const k = i * 4;
    normal.data[k] = (-dx * l * 0.5 + 0.5) * 255; normal.data[k + 1] = (dy * l * 0.5 + 0.5) * 255; normal.data[k + 2] = (l * 0.5 + 0.5) * 255; normal.data[k + 3] = 255;
  }
  const make = (image: ImageData, srgb: boolean) => {
    const [canvas, ctx] = makeCanvas(size, size);
    ctx.putImageData(image, 0, 0);
    return toTexture(canvas, srgb);
  };
  return { map: make(color, true), normalMap: make(normal, false), roughnessMap: make(rough, false) };
}

/** 一張貼圖涵蓋 1.92 m 見方：每塊磚 24×7.4 公分，順磚錯縫。 */
export const BRICK_METERS = 1.92;
export function brickTexture(size: number): Surface {
  const rows = 26, columns = 8;
  const fine = tileNoise(size, 32, 4, 11);
  const broad = tileNoise(size, 4, 3, 12);
  const random = mulberry(5);
  const tones = Array.from({ length: rows * columns }, () => [random(), random(), random()]);
  return surface(size, 3.4, (x, y, i) => {
    const row = Math.floor(y / size * rows);
    const fy = y / size * rows - row;
    const shifted = (x / size * columns + (row % 2) * 0.5) % columns;
    const column = Math.floor(shifted);
    const fx = shifted - column;
    const wobble = (fine[i] - 0.5) * 0.09;
    const edge = Math.min(Math.min(fx, 1 - fx) * 3.25, Math.min(fy, 1 - fy)) + wobble;
    const mortar = 1 - THREE.MathUtils.smoothstep(edge, 0.055, 0.12);
    const tone = tones[row * columns + column];
    const burnt = tone[0] > 0.86 ? 0.45 : 1;
    const light = (0.72 + tone[1] * 0.42 + (fine[i] - 0.5) * 0.55 + (broad[i] - 0.5) * 0.35) * burnt;
    const r = (126 + tone[2] * 26) * light, g = (62 + tone[2] * 15) * light, b = (47 + tone[0] * 12) * light;
    const grey = 96 + (fine[i] - 0.5) * 70 + (broad[i] - 0.5) * 30;
    return [
      r + (grey - r) * mortar, g + (grey * 0.95 - g) * mortar, b + (grey * 0.88 - b) * mortar,
      (1 - mortar) * (0.75 + tone[1] * 0.25) + fine[i] * 0.35, 0.82 + fine[i] * 0.16,
    ];
  });
}

export const CONCRETE_METERS = 3.2;
/** 拋光水泥地：低頻色斑、細裂紋，粗糙度有變化，霓虹倒影才會斷斷續續。 */
export function concreteTexture(size: number): Surface {
  const broad = tileNoise(size, 3, 5, 21);
  const fine = tileNoise(size, 48, 3, 22);
  const stain = tileNoise(size, 6, 4, 23);
  return surface(size, 0.7, (x, y, i) => {
    const v = 104 + (broad[i] - 0.5) * 96 + (fine[i] - 0.5) * 24;
    const crack = Math.abs(stain[i] - 0.5) < 0.0035 ? 0.55 : 1;
    const joint = x < 3 || y < 3 ? 0.35 : 1;
    const c = v * crack * joint;
    return [c, c * 0.985, c * 0.95, crack * joint + fine[i] * 0.1, 0.24 + stain[i] * 0.42 + (joint < 1 ? 0.3 : 0)];
  });
}

export const WOOD_METERS = 1.4;
/** 回收老木：順著 u 方向的木紋與節疤；顏色由零件本身的顏色決定，這裡只給明暗。 */
export function woodTexture(size: number): Surface {
  const grain = tileNoise(size, 3, 5, 31, 14);
  const pores = tileNoise(size, 12, 3, 32, 20);
  const warp = tileNoise(size, 3, 3, 33);
  return surface(size, 1.3, (x, y, i) => {
    const line = Math.sin((y / size * 34 + warp[i] * 7) * Math.PI) * 0.5 + 0.5;
    const pore = pores[i] < 0.34 ? 0.72 : 1;
    const v = (0.66 + grain[i] * 0.5 + line * 0.14) * pore * 200;
    return [v, v * 0.965, v * 0.91, grain[i] * 0.5 + pore * 0.4, 0.52 + (1 - pore) * 0.8 + grain[i] * 0.18];
  });
}

export const LEATHER_METERS = 0.13;
export function leatherTexture(size: number): Surface {
  const random = mulberry(41);
  const n = 32;
  const px = Array.from({ length: n * n }, () => [random(), random()]);
  const wear = tileNoise(size, 3, 4, 42);
  return surface(size, 1.9, (x, y, i) => {
    const gx = x / size * n, gy = y / size * n;
    let first = 9, second = 9;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const cx = Math.floor(gx) + ox, cy = Math.floor(gy) + oy;
      const p = px[((cy + n) % n) * n + (cx + n) % n];
      const d = Math.hypot(cx + p[0] - gx, cy + p[1] - gy);
      if (d < first) { second = first; first = d; } else if (d < second) second = d;
    }
    const crease = THREE.MathUtils.smoothstep(second - first, 0.02, 0.2);
    const v = (0.84 + crease * 0.1 + (wear[i] - 0.5) * 0.5) * 215;
    return [v, v * 0.97, v * 0.93, crease * 0.6, 0.36 + (1 - crease) * 0.25 + wear[i] * 0.18];
  });
}

export const RUG_METERS = 2.4;
export function rugTexture(size: number): Surface {
  const fuzz = tileNoise(size, 64, 2, 51);
  const worn = tileNoise(size, 4, 4, 52);
  // 花紋的邊緣佔半個像素就畫半深，靠近看才不會是鋸齒。
  const edge = (inside: number) => Math.min(1, Math.max(0, inside * size / 5.6 + 0.5));
  return surface(size, 1.5, (x, y, i) => {
    const u = Math.abs(((x / size * 4) % 1) - 0.5) + Math.abs(((y / size * 4) % 1) - 0.5);
    const motif = Math.max(edge(0.035 - Math.abs(u - 0.36)), edge(0.02 - Math.abs(u - 0.2)), edge(0.06 - u));
    const v = (0.72 + fuzz[i] * 0.4 - 0.1 * Math.min(1, Math.max(0, (worn[i] - 0.54) / 0.08)));
    const mix = (a: number, b: number) => (a + (b - a) * motif) * v;
    return [mix(120, 196), mix(52, 160), mix(48, 118), fuzz[i], 0.95];
  });
}

interface Skyline { sky: Array<[number, string]>; bodies: [string, string, string]; lit: number; windows: string[]; signs: string[]; sun?: { x: number; y: number; r: number; color: string } }
const SKYLINES: Record<Sky, Skyline> = {
  night: { sky: [[0, '#070a1c'], [0.5, '#1a1b46'], [0.78, '#54306b'], [1, '#a14a63']], bodies: ['#221f4a', '#141433', '#0a0b1d'], lit: 1, windows: ['#ffd58a', '#ffe9bd', '#9fd4ff', '#ff9fc9'], signs: ['#ff3d9a', '#2fe6ff', '#ff8a2b'] },
  dusk: { sky: [[0, '#3f4a86'], [0.34, '#a8678f'], [0.58, '#f08f5c'], [0.8, '#ffc878'], [1, '#ffe0a2']], bodies: ['#a2627a', '#6d4367', '#3a2747'], lit: 0.55, windows: ['#ffdf9a', '#ffd070', '#ffe9c4'], signs: ['#ff6f9a', '#ffb35c'], sun: { x: 0.62, y: 0.6, r: 0.07, color: '#fff0c0' } },
  day: { sky: [[0, '#5fa6de'], [0.5, '#a5d0ee'], [0.8, '#dcecf3'], [1, '#f3f2e8']], bodies: ['#b4c7d4', '#93a9b9', '#74899a'], lit: 0.9, windows: ['#d8e8f2', '#6d8496', '#c3d8e6'], signs: ['#d8694f', '#3f8fb5', '#e0b25a'] },
};

/** 窗外的城市：三層樓群，依時段換天色、亮燈與招牌。 */
export function cityTexture(size: number, time: Sky): THREE.CanvasTexture {
  const w = size * 2, h = size;
  const [canvas, ctx] = makeCanvas(w, h);
  const look = SKYLINES[time];
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  for (const [stop, color] of look.sky) sky.addColorStop(stop, color);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  const random = mulberry(77);
  for (let i = 0; i < 90; i++) {
    const alpha = random() * 0.5, x = random() * w, y = random() * h * 0.45;
    if (time !== 'night') continue;
    ctx.fillStyle = `rgba(210,220,255,${alpha})`;
    ctx.fillRect(x, y, 1.4, 1.4);
  }
  if (look.sun) {
    const { x, y, r, color } = look.sun;
    const glow = ctx.createRadialGradient(w * x, h * y, h * r * 0.4, w * x, h * y, h * r * 5);
    glow.addColorStop(0, color); glow.addColorStop(0.2, 'rgba(255,214,140,.7)'); glow.addColorStop(1, 'rgba(255,190,120,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
  }
  if (time !== 'night') {
    // 幾朵橫向的薄雲。
    const cloud = mulberry(9);
    for (let i = 0; i < 9; i++) {
      const cx = cloud() * w, cy = h * (0.08 + cloud() * 0.32), length = w * (0.05 + cloud() * 0.09);
      ctx.fillStyle = time === 'day' ? 'rgba(255,255,255,.5)' : 'rgba(255,196,160,.3)';
      for (let k = 0; k < 7; k++) { ctx.beginPath(); ctx.ellipse(cx + (k - 3) * length * 0.26, cy + Math.sin(k * 2.1) * h * 0.006, length * 0.3, h * (0.008 + cloud() * 0.014), 0, 0, Math.PI * 2); ctx.fill(); }
    }
  }
  const layers = [
    { base: 0.42, spread: 0.22, lit: 0.16, width: 0.05 },
    { base: 0.52, spread: 0.3, lit: 0.3, width: 0.07 },
    { base: 0.68, spread: 0.28, lit: 0.36, width: 0.1 },
  ];
  layers.forEach((layer, depth) => {
    let x = -20;
    while (x < w) {
      const bw = w * layer.width * (0.5 + random() * 0.9);
      const top = h * (layer.base + (random() - 0.35) * layer.spread);
      ctx.fillStyle = look.bodies[depth];
      ctx.fillRect(x, top, bw, h - top);
      if (random() > 0.7) ctx.fillRect(x + bw * 0.45, top - h * 0.05, 2, h * 0.05);
      const cell = Math.max(5, h * 0.012);
      for (let wy = top + cell; wy < h; wy += cell * 1.9) for (let wx = x + cell * 0.7; wx < x + bw - cell; wx += cell * 1.5) {
        if (random() > layer.lit * look.lit) continue;
        ctx.globalAlpha = 0.35 + random() * 0.6;
        ctx.fillStyle = look.windows[Math.floor(random() * look.windows.length)];
        ctx.fillRect(wx, wy, cell * 0.72, cell);
      }
      ctx.globalAlpha = 1;
      if (random() > 0.74) {
        ctx.shadowBlur = time === 'night' ? h * 0.03 : 0;
        ctx.shadowColor = ctx.fillStyle = look.signs[Math.floor(random() * look.signs.length)];
        ctx.fillRect(x + bw * 0.12, top + h * 0.03, bw * 0.1, h * 0.11);
        ctx.shadowBlur = 0;
      }
      x += bw * 0.96;
    }
  });
  return toTexture(canvas, true, false);
}

const DISPLAY_FONT = '"Arial Narrow", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';

/** 五張原創像素海報，放在同一張圖集（橫向五格）。 */
export const POSTER_COUNT = 5;
export function posterTexture(size: number): THREE.CanvasTexture {
  const pw = Math.round(size * 0.5), ph = Math.round(size * 0.7);
  const [canvas, ctx] = makeCanvas(pw * POSTER_COUNT, ph);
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
  return toTexture(canvas, true, false);
}

/** 街機燈箱：三台各一格，直向排列。 */
export const MARQUEE_COUNT = 3;
export function marqueeTexture(size: number): THREE.CanvasTexture {
  const w = size, h = Math.round(size * 0.28);
  const [canvas, ctx] = makeCanvas(w, h * MARQUEE_COUNT);
  const items: Array<[string, string, string, string]> = [
    ['H5 ARCADE', '#5b1f8c', '#ff7a2d', '#fff0b8'],
    ['TURBO CLUB', '#07305c', '#12b7d6', '#f5ffff'],
    ['NIGHT FIGHTER', '#5c0b2b', '#e8375f', '#ffe48a'],
  ];
  items.forEach(([text, a, b, ink], i) => {
    const y = i * h;
    const g = ctx.createLinearGradient(0, y, w, y);
    g.addColorStop(0, a); g.addColorStop(0.5, b); g.addColorStop(1, a);
    ctx.fillStyle = g;
    ctx.fillRect(0, y, w, h);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, y, w, h); ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,.22)';
    ctx.lineWidth = h * 0.03;
    for (let k = -4; k < 16; k++) { ctx.beginPath(); ctx.moveTo(w / 2, y + h * 1.5); ctx.lineTo(k * w / 12, y - 10); ctx.stroke(); }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let fs = h * 0.66;
    ctx.font = `italic 900 ${fs}px ${DISPLAY_FONT}`;
    fs *= Math.min(1, w * 0.88 / ctx.measureText(text).width);
    ctx.font = `italic 900 ${fs}px ${DISPLAY_FONT}`;
    ctx.lineWidth = fs * 0.16;
    ctx.strokeStyle = '#16081f';
    ctx.strokeText(text, w / 2, y + h * 0.53);
    ctx.fillStyle = ink;
    ctx.fillText(text, w / 2, y + h * 0.53);
    ctx.restore();
  });
  return toTexture(canvas, true, false);
}
