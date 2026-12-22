/**
 * 收藏室的表面貼圖：磚、木紋、水泥、皮革、窗外城市與海報，全部在載入時畫出來，不需下載圖檔。
 * 形狀一律來自 3D Builds 的模型；這裡只負責表面圖案。
 */
import * as THREE from 'three';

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

export function makeCanvas(width: number, height: number): [HTMLCanvasElement, Ctx] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return [canvas, canvas.getContext('2d')!];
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

export const LEATHER_METERS = 0.5;
export function leatherTexture(size: number): Surface {
  const random = mulberry(41);
  const n = 26;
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
    const v = (0.78 + crease * 0.16 + (wear[i] - 0.5) * 0.5) * 215;
    return [v, v * 0.97, v * 0.93, crease * 0.6, 0.36 + (1 - crease) * 0.25 + wear[i] * 0.18];
  });
}

export const RUG_METERS = 2.4;
export function rugTexture(size: number): Surface {
  const fuzz = tileNoise(size, 64, 2, 51);
  const worn = tileNoise(size, 4, 4, 52);
  return surface(size, 1.5, (x, y, i) => {
    const u = Math.abs(((x / size * 4) % 1) - 0.5) + Math.abs(((y / size * 4) % 1) - 0.5);
    const motif = Math.abs(u - 0.36) < 0.035 || Math.abs(u - 0.2) < 0.02 || u < 0.06;
    const v = (0.72 + fuzz[i] * 0.4 - (worn[i] > 0.58 ? 0.1 : 0));
    const [r, g, b] = motif ? [196, 160, 118] : [120, 52, 48];
    return [r * v, g * v, b * v, fuzz[i], 0.95];
  });
}

/** 窗外夜景：三層樓群、零星亮燈與屋頂招牌。 */
export function cityTexture(size: number): THREE.CanvasTexture {
  const w = size * 2, h = size;
  const [canvas, ctx] = makeCanvas(w, h);
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#070a1c');
  sky.addColorStop(0.5, '#1a1b46');
  sky.addColorStop(0.78, '#54306b');
  sky.addColorStop(1, '#a14a63');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  const random = mulberry(77);
  for (let i = 0; i < 90; i++) {
    ctx.fillStyle = `rgba(210,220,255,${random() * 0.5})`;
    ctx.fillRect(random() * w, random() * h * 0.45, 1.4, 1.4);
  }
  const layers = [
    { base: 0.42, spread: 0.22, body: '#221f4a', lit: 0.16, width: 0.05 },
    { base: 0.52, spread: 0.3, body: '#141433', lit: 0.3, width: 0.07 },
    { base: 0.68, spread: 0.28, body: '#0a0b1d', lit: 0.36, width: 0.1 },
  ];
  const windows = ['#ffd58a', '#ffe9bd', '#9fd4ff', '#ff9fc9'];
  for (const layer of layers) {
    let x = -20;
    while (x < w) {
      const bw = w * layer.width * (0.5 + random() * 0.9);
      const top = h * (layer.base + (random() - 0.35) * layer.spread);
      ctx.fillStyle = layer.body;
      ctx.fillRect(x, top, bw, h - top);
      if (random() > 0.7) ctx.fillRect(x + bw * 0.45, top - h * 0.05, 2, h * 0.05);
      const cell = Math.max(5, h * 0.012);
      for (let wy = top + cell; wy < h; wy += cell * 1.9) for (let wx = x + cell * 0.7; wx < x + bw - cell; wx += cell * 1.5) {
        if (random() > layer.lit) continue;
        ctx.globalAlpha = 0.35 + random() * 0.6;
        ctx.fillStyle = windows[Math.floor(random() * windows.length)];
        ctx.fillRect(wx, wy, cell * 0.72, cell);
      }
      ctx.globalAlpha = 1;
      if (random() > 0.74) {
        ctx.shadowBlur = h * 0.03;
        ctx.shadowColor = ctx.fillStyle = ['#ff3d9a', '#2fe6ff', '#ff8a2b'][Math.floor(random() * 3)];
        ctx.fillRect(x + bw * 0.12, top + h * 0.03, bw * 0.1, h * 0.11);
        ctx.shadowBlur = 0;
      }
      x += bw * 0.96;
    }
  }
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

export function vendingTexture(size: number): THREE.CanvasTexture {
  const w = Math.round(size * 0.72), h = size;
  const [canvas, ctx] = makeCanvas(w, h);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#eaf9ff'); g.addColorStop(1, '#9fdcff');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#0c4a86';
  ctx.fillRect(0, 0, w, h * 0.11);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = `900 ${h * 0.078}px ${DISPLAY_FONT}`;
  ctx.fillText('1UP 涼水', w / 2, h * 0.053);
  // 飲料瓶是模型本身，這裡只畫背光板與層板的陰影。
  for (let row = 1; row < 5; row++) {
    ctx.fillStyle = 'rgba(8,40,80,.16)';
    ctx.fillRect(0, h * (0.17 + row * 0.166), w, h * 0.012);
  }
  return toTexture(canvas, true, false);
}

/** 書桌螢幕：示波器風格的 8 位元音樂編輯畫面。 */
export function monitorTexture(size: number): THREE.CanvasTexture {
  const w = size, h = Math.round(size * 0.42);
  const [canvas, ctx] = makeCanvas(w, h);
  ctx.fillStyle = '#0a0d1a';
  ctx.fillRect(0, 0, w, h);
  const random = mulberry(21);
  const lanes = ['#ff4f9a', '#ffd35c', '#4fe3ff', '#8dff9a'];
  for (let lane = 0; lane < 4; lane++) {
    const y = h * (0.12 + lane * 0.2);
    ctx.fillStyle = 'rgba(255,255,255,.05)';
    ctx.fillRect(w * 0.03, y, w * 0.6, h * 0.16);
    ctx.fillStyle = lanes[lane];
    for (let k = 0; k < 22; k++) if (random() > 0.35) ctx.fillRect(w * (0.035 + k * 0.027), y + h * 0.02 + random() * h * 0.11, w * 0.022, h * 0.02);
  }
  ctx.strokeStyle = '#4fe3ff';
  ctx.lineWidth = h * 0.012;
  ctx.beginPath();
  for (let k = 0; k <= 120; k++) ctx.lineTo(w * (0.67 + k * 0.0025), h * (0.32 + (Math.sin(k * 0.31) > 0 ? -1 : 1) * 0.12 * (0.5 + 0.5 * Math.sin(k * 0.05))));
  ctx.stroke();
  for (let k = 0; k < 14; k++) {
    ctx.fillStyle = k % 4 ? '#7a4dff' : '#ff4f9a';
    const bar = h * (0.05 + random() * 0.26);
    ctx.fillRect(w * (0.67 + k * 0.0215), h * 0.9 - bar, w * 0.015, bar);
  }
  return toTexture(canvas, true, false);
}
