/**
 * 收藏室的表面圖案：磚牆、水泥地、木頭、皮革、地毯、軟木板。
 *
 * 只給 tools/room3d/paint.mjs 用：預先畫好存成圖片，房間打開時不必再算。
 * 每個函式回傳顏色、法線、粗糙度三張可以無縫拼接的圖；一張涵蓋幾公尺寫在 src/room3d/surfaces.ts。
 */
export type Ctx = CanvasRenderingContext2D;

export function mulberry(seed: number): () => number {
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

export interface Surface { color: HTMLCanvasElement; normal: HTMLCanvasElement; rough: HTMLCanvasElement }

export function makeCanvas(width: number, height: number): [HTMLCanvasElement, Ctx] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return [canvas, canvas.getContext('2d')!];
}

/** 由每個像素的顏色、高度與粗糙度一次產生三張貼圖。 */
function surface(size: number, strength: number, shade: (x: number, y: number, i: number) => [number, number, number, number, number]): Surface {
  const height = new Float32Array(size * size);
  const color = new ImageData(size, size);
  const rough = new ImageData(size, size);
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i++) {
    const p = shade(x, y, i), k = i * 4;
    color.data[k] = p[0]; color.data[k + 1] = p[1]; color.data[k + 2] = p[2]; color.data[k + 3] = 255;
    rough.data[k] = rough.data[k + 1] = rough.data[k + 2] = p[4] * 255; rough.data[k + 3] = 255;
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
  const make = (image: ImageData) => {
    const [canvas, ctx] = makeCanvas(size, size);
    ctx.putImageData(image, 0, 0);
    return canvas;
  };
  return { color: make(color), normal: make(normal), rough: make(rough) };
}

const smooth = (x: number, min: number, max: number) => { const t = Math.min(1, Math.max(0, (x - min) / (max - min))); return t * t * (3 - 2 * t); };
/** 取樣一張可拼接的雜訊（座標可以超出範圍），用來讓紋理被另一層雜訊推著走。 */
const pickNoise = (data: Float32Array, size: number, x: number, y: number) => {
  const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0, w = (v: number) => ((v % size) + size) % size;
  const a = w(y0) * size, b = w(y0 + 1) * size, l = w(x0), r = w(x0 + 1);
  return (data[a + l] * (1 - tx) + data[a + r] * tx) * (1 - ty) + (data[b + l] * (1 - tx) + data[b + r] * tx) * ty;
};

/** 1.92 公尺見方：每塊磚 24×7.4 公分，順磚錯縫。 */
export function brickTexture(size: number): Surface {
  const rows = 26, columns = 8;
  const grain = tileNoise(size, 96, 3, 11), fine = tileNoise(size, 28, 4, 13), broad = tileNoise(size, 3, 4, 12), bend = tileNoise(size, 12, 3, 14);
  const random = mulberry(5);
  // 每塊磚自己的顏色、深淺、凸出多少、歪多少。
  const bricks = Array.from({ length: rows * columns }, () => ({ tone: random(), light: random(), out: random(), lean: random() - 0.5, chip: random(), warm: random() }));
  return surface(size, size / 1024 * 3.2, (x, y, i) => {
    const row = Math.floor(y / size * rows), fy = y / size * rows - row;
    const shifted = (x / size * columns + (row % 2) * 0.5) % columns, column = Math.floor(shifted), fx = shifted - column;
    const b = bricks[row * columns + column];
    const wobble = (fine[i] - 0.5) * 0.12 + (bend[i] - 0.5) * 0.07;
    const side = Math.min(fx, 1 - fx) * 3.25, top = Math.min(fy, 1 - fy) + b.lean * 0.05 * (fx - 0.5);
    // 磚角會缺一點，邊緣不是完美的直線。
    const corner = smooth(Math.hypot(Math.max(0, 0.34 - side), Math.max(0, 0.34 - top)), 0.3, 0.46) * (0.05 + b.chip * 0.13);
    const edge = Math.min(side, top) + wobble - corner;
    const mortar = 1 - smooth(edge, 0.05, 0.115);
    const rim = 1 - smooth(edge, 0.1, 0.24);
    // 多數是紅褐色，少數偏暗紫或偏橘；不再有整塊的黑磚。
    const dark = b.tone > 0.84 ? 1 : 0, pale = b.tone < 0.14 ? 1 : 0;
    const pit = smooth(grain[i], 0.66, 0.78) * 0.3;
    const soot = smooth(broad[i], 0.5, 0.78) * 0.22;
    const light = (0.86 + b.light * 0.26 + (fine[i] - 0.5) * 0.34 + (grain[i] - 0.5) * 0.3 - pit - soot - rim * 0.1) * (1 - dark * 0.3);
    const r = (132 + b.warm * 18 + pale * 22 - dark * 22) * light, g = (68 + b.warm * 12 + pale * 22 - dark * 8) * light, bl = (52 + b.light * 9 + pale * 16) * light;
    const sand = 118 + (grain[i] - 0.5) * 60 + (broad[i] - 0.5) * 34, k = mortar;
    return [r + (sand - r) * k, g + (sand * 0.94 - g) * k, bl + (sand * 0.85 - bl) * k, (1 - k) * (0.72 + b.out * 0.3) - pit * 0.5 + fine[i] * 0.28 + grain[i] * 0.12, 0.8 + grain[i] * 0.16 + k * 0.05];
  });
}

/** 拋光水泥地：雲狀的深淺、鏝刀掃過的弧痕、細小的骨材；光滑處反光，磨損處霧。 */
export function concreteTexture(size: number): Surface {
  const cloud = tileNoise(size, 2, 6, 21), swayA = tileNoise(size, 3, 4, 24), swayB = tileNoise(size, 3, 4, 25), stain = tileNoise(size, 5, 5, 23), fine = tileNoise(size, 90, 2, 22), sweep = tileNoise(size, 5, 4, 26, 9);
  return surface(size, size / 1024 * 0.42, (x, y, i) => {
    const px = x + (swayA[i] - 0.5) * size * 0.34, py = y + (swayB[i] - 0.5) * size * 0.34;
    const big = pickNoise(cloud, size, px, py), blot = pickNoise(stain, size, px * 1, py * 1), trowel = pickNoise(sweep, size, px, py);
    const stone = smooth(fine[i], 0.72, 0.84) * 13 - smooth(1 - fine[i], 0.74, 0.86) * 11;
    const joint = x < 2 || y < 2 ? 0.42 : x < 4 || y < 4 ? 0.86 : 1;
    const v = (112 + (big - 0.5) * 74 + (blot - 0.5) * 30 + (trowel - 0.5) * 18 + stone) * joint;
    const warm = (blot - 0.5) * 7;
    return [v + warm, v * 0.985 + warm * 0.4, v * 0.955, joint * 0.8 + trowel * 0.16 + fine[i] * 0.05, 0.2 + blot * 0.3 + (trowel - 0.5) * 0.16 + (joint < 1 ? 0.4 : 0)];
  });
}

/** 上過油的實木：順著 u 方向的年輪與纖維，柔和、不出現一截一截的黑線；顏色由零件本身決定，這裡只給明暗。 */
export function woodTexture(size: number): Surface {
  const sway = tileNoise(size, 2, 4, 33), long = tileNoise(size, 2, 4, 31, 18), fibre = tileNoise(size, 6, 3, 32, 36), tone = tileNoise(size, 1, 3, 34, 5), pores = tileNoise(size, 10, 2, 35, 40);
  return surface(size, size / 1024 * 0.9, (x, y, i) => {
    const ring = y / size * 17 + (sway[i] - 0.5) * 5.2 + (long[i] - 0.5) * 1.5, band = ring - Math.floor(ring);
    const late = smooth(band, 0.35, 0.93) * (1 - smooth(band, 0.93, 1));
    const pore = smooth(1 - pores[i], 0.56, 0.86);
    const v = 0.93 + (tone[i] - 0.5) * 0.3 + (fibre[i] - 0.5) * 0.3 + (long[i] - 0.5) * 0.22 - late * 0.17 - pore * 0.09, c = v * 192;
    return [c, c * 0.955, c * 0.885, fibre[i] * 0.4 - late * 0.2 - pore * 0.16, 0.42 + late * 0.12 + fibre[i] * 0.16 + pore * 0.16];
  });
}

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
    const crease = smooth(second - first, 0.02, 0.2);
    const v = (0.86 + crease * 0.1 + (wear[i] - 0.5) * 0.16) * 215;
    return [v, v * 0.97, v * 0.93, crease * 0.6, 0.36 + (1 - crease) * 0.25 + wear[i] * 0.18];
  });
}

/** 軟木板：大小不一的碎粒壓在一起，夾著深色的樹皮。只用得到顏色。 */
export function corkTexture(size: number): Surface {
  const random = mulberry(77), [color, c] = makeCanvas(size, size);
  c.fillStyle = '#ad7d49';
  c.fillRect(0, 0, size, size);
  const grain = (radius: number, tone: string, alpha: number) => {
    const x = random() * size, y = random() * size, turn = random() * 6.28, sides = 5 + Math.floor(random() * 3);
    const points = Array.from({ length: sides }, (_, i) => { const a = turn + i / sides * 6.28, d = radius * (0.6 + random() * 0.6); return [Math.cos(a) * d, Math.sin(a) * d * 0.8]; });
    c.globalAlpha = alpha;
    c.fillStyle = tone;
    // 靠近邊緣的碎粒在對面再畫一次，拼接時才接得起來。
    for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
      const cx = x + ox, cy = y + oy, far = radius * 1.3;
      if (cx < -far || cy < -far || cx > size + far || cy > size + far) continue;
      c.beginPath();
      points.forEach(([px, py], i) => { if (i) c.lineTo(cx + px, cy + py); else c.moveTo(cx + px, cy + py); });
      c.fill();
    }
  };
  const tones = ['#c89a63', '#bf8f58', '#b5834b', '#a87542', '#d3a871', '#9b6a3a'];
  const scale = size / 512;
  for (let i = 0; i < 6200; i++) grain((2.4 + random() * 4) * scale, tones[Math.floor(random() * tones.length)], 0.72);
  for (let i = 0; i < 620; i++) grain((1.1 + random() * 2.6) * scale, random() < 0.6 ? '#6b4324' : '#55331a', 0.75);
  for (let i = 0; i < 700; i++) grain((0.9 + random() * 1.7) * scale, '#e6c795', 0.7);
  return { color, normal: color, rough: color };
}

export function rugTexture(size: number): Surface {
  const yarns = size / 4, worn = tileNoise(size, 4, 4, 52), fuzz = tileNoise(size, 96, 2, 51), random = mulberry(53);
  const dye = Float32Array.from({ length: yarns * yarns }, () => random());
  return surface(size, size / 1024 * 2.2, (x, y, i) => {
    // 花紋以一格織線為單位，所以斜邊是細細的階梯，像真的織出來的。
    const cx = Math.floor(x / 4), cy = Math.floor(y / 4), fx = x / 4 - cx, fy = y / 4 - cy;
    const u = Math.abs((((cx + 0.5) / yarns * 4) % 1) - 0.5) + Math.abs((((cy + 0.5) / yarns * 4) % 1) - 0.5);
    const motif = Math.abs(u - 0.36) < 0.035 || Math.abs(u - 0.2) < 0.02 || u < 0.06 ? 1 : 0;
    const loop = Math.sin(fx * Math.PI) * Math.sin(fy * Math.PI), d = dye[cy * yarns + cx];
    const v = 0.66 + loop * 0.34 + (d - 0.5) * 0.2 + (fuzz[i] - 0.5) * 0.2 - 0.12 * smooth(worn[i], 0.52, 0.68);
    const mix = (a: number, b: number) => (a + (b - a) * motif) * v;
    return [mix(134, 206), mix(56, 172), mix(50, 132), loop * 0.8 + fuzz[i] * 0.4, 0.95];
  });
}
