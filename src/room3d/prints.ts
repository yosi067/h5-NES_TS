/**
 * 房間裡的印刷圖案：主機上的小字、遊戲機盒子與雜誌封面、街機側面的彩繪。
 * 只有平面圖片；造型與要貼的位置都來自 3D Builds 的模型。圖案與名稱都是原創的。
 */
import * as THREE from 'three';
import type { RoomLighting } from './lighting';
import type { ModelAnchors, Vec3 } from './models';
import { type Print, printSheet } from './print-sheet';

type Ctx = CanvasRenderingContext2D;
type Draw = (c: Ctx, w: number, h: number) => void;

const HEAVY = '"Arial Black", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
const PLAIN = '"Arial Narrow", Arial, "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';

interface Ink { size: number; ink: string; weight?: number; italic?: boolean; font?: string; align?: CanvasTextAlign; width?: number; edge?: string; line?: number; spacing?: number }

function write(c: Ctx, text: string, x: number, y: number, { size, ink, weight = 900, italic = false, font = HEAVY, align = 'center', width = Infinity, edge, line = size * 0.16, spacing = 0 }: Ink): void {
  const set = (px: number) => { c.font = `${italic ? 'italic ' : ''}${weight} ${px}px ${font}`; if ('letterSpacing' in c) c.letterSpacing = `${spacing * px}px`; };
  set(size);
  const fit = Math.min(1, width / c.measureText(text).width);
  if (fit < 1) set(size * fit);
  c.textAlign = align;
  c.textBaseline = 'middle';
  if (edge) { c.lineJoin = 'round'; c.lineWidth = line * fit; c.strokeStyle = edge; c.strokeText(text, x, y); }
  c.fillStyle = ink;
  c.fillText(text, x, y);
  if ('letterSpacing' in c) c.letterSpacing = '0px';
}

function wash(c: Ctx, w: number, h: number, ...colors: string[]): void {
  const g = c.createLinearGradient(0, 0, 0, h);
  colors.forEach((color, i) => g.addColorStop(colors.length > 1 ? i / (colors.length - 1) : 0, color));
  c.fillStyle = g;
  c.fillRect(-4, -4, w + 8, h + 8);
}

/** 點陣圖案；字母對應顏色，沒寫的是透明。 */
function pixels(c: Ctx, rows: string[], colors: Record<string, string>, x: number, y: number, size: number): void {
  rows.forEach((row, j) => [...row].forEach((key, i) => { if (colors[key]) { c.fillStyle = colors[key]; c.fillRect(x + (i - row.length / 2) * size, y + (j - rows.length / 2) * size, size + 0.6, size + 0.6); } }));
}
const PAD = ['..aaaaaaaaaaaa..', '.aaaaaaaaaaaaaa.', 'aaabaaaaaaaaaaaa', 'aabbbaaaaaacaaaa', 'aaabaaaddaaaacaa', 'aaaaaaaaaaaaaaaa', '.aaaa......aaaa.', '..aa........aa..'];
const HERO = ['...aaaaa...', '..aaaaaaaa.', '..bbccdc...', '.bcbcccdccc', '.bcbbcccdcc', '.bbccccddd.', '...cccccc..', '..aaeaaa...', '.aaaeaaeaaa', 'aaaaeeeeaaaa', 'ccaegeegeacc', 'cceeeeeeeecc', '..eee..eee.', '.bbb....bbb', 'bbbb....bbbb'];
const SHIP = ['....a....', '....a....', '...aba...', '...aba...', '.c.aba.c.', '.caaaaac.', 'aaaabaaaa', 'a.aa.aa.a', '..d...d..'];
const STAR = ['....a....', '...aaa...', 'aaaaaaaaa', '.aaaaaaa.', '..aaaaa..', '.aaa.aaa.', '.a.....a.'];
const HERO_COLORS = { a: '#e23b3b', b: '#5a3218', c: '#ffc58a', d: '#20140c', e: '#2f63c9', g: '#ffd94a' };

// ===== 主機上的字 =====

interface Letter { at: Vec3; size: [number, number]; tilt?: number; side?: number; draw: Draw }
const label = (text: string, ink: string, more: Partial<Ink> = {}): Draw => (c, w, h) => write(c, text, w / 2, h * 0.54, { size: h * 0.86, ink, weight: 700, font: PLAIN, width: w * 0.98, spacing: 0.06, ...more });
/** 位置是原尺寸模型上的公釐（x 往右、y 往後、z 往上），量自匯出的模型；tilt 是那一面往前斜幾度，side 是往旁邊斜幾度。 */
const LETTERS: Record<string, Letter[]> = {
  fc: [
    { at: [0, -5.5, 55.2], size: [92, 8], draw: (c, w, h) => write(c, 'FAMILY  H5  COMPUTER', w / 2, h * 0.54, { size: h * 0.82, ink: '#f2dfa6', weight: 800, font: PLAIN, width: w, spacing: 0.1 }) },
    { at: [-36, -65.3, 46.4], size: [24, 4.4], tilt: 15.3, draw: label('POWER', '#8f1d2c') },
    { at: [36, -65.3, 46.4], size: [24, 4.4], tilt: 15.3, draw: label('RESET', '#8f1d2c') },
    { at: [0, -95.4, 38.3], size: [24, 4.4], tilt: 15, draw: label('EJECT', '#8f1d2c') },
  ],
  sfc: [
    { at: [0, -3.5, 60.1], size: [84, 12], tilt: 5.6, draw: (c, w, h) => {
      [['#e23b3b', 0, 0.3], ['#f1b51f', 1, 0], ['#3f9a4c', 1, 0.62], ['#3b62c4', 2, 0.3]].forEach(([color, x, y]) => { c.fillStyle = String(color); c.beginPath(); c.arc(h * (0.3 + Number(x) * 0.3), h * (0.24 + Number(y) * 0.84), h * 0.17, 0, 7); c.fill(); });
      write(c, 'SUPER H5', h * 1.35, h * 0.54, { size: h * 0.86, ink: '#57546e', align: 'left', width: w - h * 1.4, italic: true });
    } },
    { at: [-62, -13.8, 58.85], size: [24, 4.8], tilt: 7.2, draw: label('POWER', '#6c6888') },
    { at: [62, -13.8, 58.85], size: [24, 4.8], tilt: 7.2, draw: label('RESET', '#6c6888') },
    { at: [0, -72.6, 45.9], size: [24, 4.8], tilt: 16, draw: label('EJECT', '#6c6888') },
  ],
  md: [
    { at: [26, -17, 54.7], size: [78, 12], tilt: 1.4, draw: (c, w, h) => write(c, 'MEGA H5', w / 2, h * 0.54, { size: h * 0.94, ink: '#e6e8ee', italic: true, width: w }) },
    { at: [26, -38, 54.2], size: [52, 9.5], tilt: 2.6, draw: (c, w, h) => write(c, '16-BIT', w / 2, h * 0.55, { size: h * 0.96, ink: '#cfa650', width: w, spacing: 0.08 }) },
    { at: [-111, 27, 42], size: [22, 4.2], draw: label('POWER', '#c3c6d2') },
    { at: [-107, -58.6, 42], size: [22, 4.2], draw: label('RESET', '#c3c6d2') },
    { at: [-72, -72.4, 42], size: [22, 4.2], draw: label('MODE', '#c3c6d2') },
  ],
  n64: [
    { at: [0, -38, 66.6], size: [62, 34], tilt: 6.7, draw: (c, w, h) => {
      write(c, 'H5', w * 0.27, h * 0.44, { size: h * 0.62, ink: '#e8eaf2' });
      write(c, '6', w * 0.615, h * 0.44, { size: h * 0.74, ink: '#e8433a' });
      write(c, '4', w * 0.83, h * 0.44, { size: h * 0.74, ink: '#43a85a' });
      ['#e8433a', '#f1b51f', '#43a85a', '#3b74d4'].forEach((color, i) => { c.fillStyle = color; c.fillRect(w * (0.1 + i * 0.2), h * 0.86, w * 0.18, h * 0.06); });
    } },
    { at: [-66, -21, 65.1], size: [24, 4.6], tilt: 5, side: 6, draw: label('POWER', '#c9cbd6') },
    { at: [66, -21, 65.1], size: [24, 4.6], tilt: 5, side: -6, draw: label('RESET', '#c9cbd6') },
  ],
};

function letters(anchors: Record<string, ModelAnchors>): Print[] {
  return Object.entries(LETTERS).flatMap(([id, list]) => {
    const { box, scale = 1 } = anchors[id] ?? {};
    if (!box) return [];
    const k = scale / 1000, origin = new THREE.Vector3((box.min[0] + box.max[0]) / 2, box.min[1], (box.min[2] + box.max[2]) / 2);
    return list.map(({ at: [x, y, z], size: [w, h], tilt = 0, side = 0, draw }): Print => {
      const a = THREE.MathUtils.degToRad(tilt), b = THREE.MathUtils.degToRad(side);
      return { center: origin.clone().add(new THREE.Vector3(x * k, z * k, -y * k)), right: new THREE.Vector3(Math.cos(b), Math.sin(b), 0), up: new THREE.Vector3(0, Math.sin(a), -Math.cos(a)), w: w * k, h: h * k, draw };
    });
  });
}

// ===== 盒子與封面 =====

const band = (c: Ctx, w: number, h: number, colors: string[], top: number, tall: number) => colors.forEach((color, i) => { c.fillStyle = color; c.fillRect(-4, h * (top + i * tall / colors.length), w + 8, h * tall / colors.length + 1); });
const grid = (c: Ctx, w: number, h: number, color: string, step: number) => { c.strokeStyle = color; c.lineWidth = Math.max(1, step * 0.045); c.beginPath(); for (let x = 0; x < w + step; x += step) { c.moveTo(x, -4); c.lineTo(x, h + 4); } for (let y = 0; y < h + step; y += step) { c.moveTo(-4, y); c.lineTo(w + 4, y); } c.stroke(); };

const BOXES: Record<string, { front: Draw; side: Draw }> = {
  navy: {
    front: (c, w, h) => { wash(c, w, h, '#10204a', '#0a1230'); grid(c, w, h, 'rgba(90,150,255,.28)', h * 0.25); write(c, 'MEGA H5', w * 0.05, h * 0.52, { size: h * 0.62, ink: '#f3f5ff', align: 'left', italic: true, width: w * 0.55 }); write(c, '16-BIT', w * 0.95, h * 0.52, { size: h * 0.4, ink: '#e0b34e', align: 'right', width: w * 0.3 }); },
    side: (c, w, h) => { wash(c, w, h, '#10204a', '#0a1230'); grid(c, w, h, 'rgba(90,150,255,.28)', h * 0.25); write(c, 'MEGA H5', w / 2, h * 0.52, { size: h * 0.5, ink: '#f3f5ff', italic: true, width: w * 0.7 }); },
  },
  cream: {
    front: (c, w, h) => { wash(c, w, h, '#f3eee0', '#e2dac6'); band(c, w, h, ['#7a62c4', '#5c48a4'], 0.7, 0.2); write(c, 'SUPER H5', w * 0.06, h * 0.38, { size: h * 0.44, ink: '#37334c', align: 'left', italic: true, width: w * 0.62 }); [['#e23b3b', 0, 0], ['#f1b51f', 1, 0], ['#3f9a4c', 0, 1], ['#3b62c4', 1, 1]].forEach(([color, x, y]) => { c.fillStyle = String(color); c.beginPath(); c.arc(w * 0.82 + Number(x) * h * 0.24, h * (0.24 + Number(y) * 0.25), h * 0.105, 0, 7); c.fill(); }); },
    side: (c, w, h) => { wash(c, w, h, '#f3eee0', '#e2dac6'); band(c, w, h, ['#7a62c4', '#5c48a4'], 0.7, 0.2); write(c, '附搖桿兩支', w / 2, h * 0.38, { size: h * 0.36, ink: '#37334c', width: w * 0.8 }); },
  },
  red: {
    front: (c, w, h) => { wash(c, w, h, '#b7202f', '#991727'); c.fillStyle = '#f5ecd2'; c.fillRect(w * 0.03, h * 0.16, w * 0.94, h * 0.68); write(c, 'FAMILY H5', w * 0.07, h * 0.53, { size: h * 0.52, ink: '#a81b2b', align: 'left', width: w * 0.6 }); write(c, '家庭遊樂器', w * 0.93, h * 0.53, { size: h * 0.32, ink: '#3a2a26', align: 'right', weight: 700, width: w * 0.28 }); },
    side: (c, w, h) => { wash(c, w, h, '#b7202f', '#991727'); write(c, 'FAMILY H5', w / 2, h * 0.53, { size: h * 0.48, ink: '#f5ecd2', width: w * 0.8 }); },
  },
  teal: {
    front: (c, w, h) => { wash(c, w, h, '#17a39a', '#0d7d7a'); write(c, 'H5 COLOR', w * 0.06, h * 0.53, { size: h * 0.58, ink: '#ffffff', align: 'left', italic: true, width: w * 0.58 }); ['#e23b3b', '#f1b51f', '#43a85a', '#3b74d4'].forEach((color, i) => { c.fillStyle = color; c.fillRect(w * (0.7 + i * 0.06), h * 0.26, w * 0.05, h * 0.5); }); },
    side: (c, w, h) => { wash(c, w, h, '#17a39a', '#0d7d7a'); write(c, '彩色攜帶型', w / 2, h * 0.53, { size: h * 0.5, ink: '#ffffff', weight: 700, width: w * 0.84 }); },
  },
  yellow: {
    front: (c, w, h) => {
      wash(c, w, h, '#ffd23c', '#f3a81f');
      c.save(); c.translate(w * 0.5, h * 0.55); c.fillStyle = 'rgba(255,255,255,.35)';
      for (let i = 0; i < 16; i++) { c.rotate(Math.PI / 8); c.beginPath(); c.moveTo(0, 0); c.lineTo(-w * 0.09, -h); c.lineTo(w * 0.09, -h); c.fill(); }
      c.restore();
      write(c, 'POCKET H5', w / 2, h * 0.1, { size: h * 0.115, ink: '#2b3568', width: w * 0.9, edge: '#ffffff' });
      // 掌機的樣子。
      c.save(); c.translate(w * 0.5, h * 0.53); c.rotate(-0.12);
      const bw = w * 0.4, bh = h * 0.55;
      c.fillStyle = '#8f8a78'; c.beginPath(); c.roundRect(-bw / 2 + 3, -bh / 2 + 4, bw, bh, [bw * 0.06, bw * 0.06, bw * 0.24, bw * 0.06]); c.fill();
      c.fillStyle = '#dcd7c6'; c.beginPath(); c.roundRect(-bw / 2, -bh / 2, bw, bh, [bw * 0.06, bw * 0.06, bw * 0.24, bw * 0.06]); c.fill();
      c.fillStyle = '#5c6078'; c.beginPath(); c.roundRect(-bw * 0.42, -bh * 0.44, bw * 0.84, bh * 0.44, bw * 0.05); c.fill();
      c.fillStyle = '#9fb23c'; c.fillRect(-bw * 0.29, -bh * 0.39, bw * 0.58, bh * 0.34);
      pixels(c, STAR, { a: '#3c4a18' }, 0, -bh * 0.22, bw * 0.045);
      c.fillStyle = '#26262c'; c.fillRect(-bw * 0.38, bh * 0.13, bw * 0.28, bw * 0.09); c.fillRect(-bw * 0.285, bh * 0.13 - bw * 0.095, bw * 0.09, bw * 0.28);
      c.fillStyle = '#b3245e'; for (const [x, y] of [[0.18, 0.17], [0.34, 0.11]]) { c.beginPath(); c.arc(bw * x, bh * y, bw * 0.075, 0, 7); c.fill(); }
      c.restore();
      write(c, '把遊戲帶出門！', w / 2, h * 0.915, { size: h * 0.07, ink: '#b0182a', width: w * 0.9, edge: '#fff6cf' });
    },
    side: (c, w, h) => { wash(c, w, h, '#ffd23c', '#f3a81f'); c.save(); c.translate(w / 2, h / 2); c.rotate(Math.PI / 2); write(c, 'POCKET H5', 0, 0, { size: w * 0.5, ink: '#2b3568', width: h * 0.7 }); c.restore(); },
  },
  black: {
    front: (c, w, h) => {
      wash(c, w, h, '#23232c', '#0d0d13');
      write(c, 'H5', w * 0.3, h * 0.19, { size: h * 0.17, ink: '#f2f3f8' });
      write(c, '6', w * 0.62, h * 0.185, { size: h * 0.2, ink: '#e8433a' });
      write(c, '4', w * 0.82, h * 0.185, { size: h * 0.2, ink: '#43a85a' });
      // 三叉搖桿的剪影。
      c.save(); c.translate(w / 2, h * 0.56);
      c.fillStyle = '#9a9cab';
      c.beginPath(); c.roundRect(-w * 0.4, -h * 0.1, w * 0.8, h * 0.14, h * 0.07); c.fill();
      for (const x of [-0.32, 0, 0.32]) { c.beginPath(); c.roundRect(w * x - w * 0.075, -h * 0.06, w * 0.15, h * (x ? 0.24 : 0.3), w * 0.075); c.fill(); }
      c.fillStyle = '#4c4e5c'; c.beginPath(); c.arc(0, h * 0.03, w * 0.05, 0, 7); c.fill();
      c.fillRect(-w * 0.34, -h * 0.045, w * 0.12, h * 0.016); c.fillRect(-w * 0.293, -h * 0.069, w * 0.03, h * 0.064);
      [['#3b74d4', 0.24, 0], ['#43a85a', 0.18, -0.03], ['#f1b51f', 0.32, -0.04], ['#f1b51f', 0.36, -0.005], ['#e8433a', 0, -0.065]].forEach(([color, x, y]) => { c.fillStyle = String(color); c.beginPath(); c.arc(w * Number(x), h * Number(y), w * 0.026, 0, 7); c.fill(); });
      c.restore();
      band(c, w, h, ['#e8433a', '#f1b51f', '#43a85a', '#3b74d4'], 0.83, 0.05);
      write(c, '四人同樂', w / 2, h * 0.935, { size: h * 0.055, ink: '#e8eaf2', weight: 700, width: w * 0.86 });
    },
    side: (c, w, h) => { wash(c, w, h, '#23232c', '#0d0d13'); c.save(); c.translate(w / 2, h / 2); c.rotate(Math.PI / 2); write(c, 'H5 64', 0, 0, { size: w * 0.56, ink: '#f2f3f8', width: h * 0.6 }); c.restore(); },
  },
  white: {
    front: (c, w, h) => {
      wash(c, w, h, '#f4f1ea', '#dcd8ce');
      band(c, w, h, ['#e23b3b'], 0, 0.17);
      write(c, 'JOY PAD 收納箱', w / 2, h * 0.09, { size: h * 0.09, ink: '#ffffff', width: w * 0.9 });
      pixels(c, PAD, { a: '#2b2d3a', b: '#f4f1ea', c: '#e23b3b', d: '#8a8d9c' }, w / 2, h * 0.5, w * 0.045);
      write(c, '搖桿、線材、變壓器', w / 2, h * 0.84, { size: h * 0.062, ink: '#5a5750', weight: 700, font: PLAIN, width: w * 0.86 });
    },
    side: (c, w, h) => { wash(c, w, h, '#f4f1ea', '#dcd8ce'); band(c, w, h, ['#e23b3b'], 0, 0.17); pixels(c, PAD, { a: '#2b2d3a', b: '#f4f1ea', c: '#e23b3b', d: '#8a8d9c' }, w / 2, h * 0.55, w * 0.045); },
  },
};

const COVERS: Draw[] = [
  (c, w, h) => {
    wash(c, w, h, '#e8322e', '#f4a52a');
    c.save(); c.translate(w * 0.5, h * 0.56); c.fillStyle = 'rgba(255,240,170,.38)';
    for (let i = 0; i < 14; i++) { c.rotate(Math.PI / 7); c.beginPath(); c.moveTo(0, 0); c.lineTo(-w * 0.1, -h); c.lineTo(w * 0.1, -h); c.fill(); }
    c.restore();
    write(c, '電玩誌', w / 2, h * 0.115, { size: h * 0.17, ink: '#ffffff', width: w * 0.92, edge: '#4a0d12' });
    pixels(c, HERO, HERO_COLORS, w * 0.56, h * 0.53, w * 0.052);
    write(c, '百款卡帶', w * 0.06, h * 0.32, { size: h * 0.062, ink: '#fff36b', align: 'left', width: w * 0.42, edge: '#4a0d12' });
    write(c, '一次看完', w * 0.06, h * 0.39, { size: h * 0.062, ink: '#fff36b', align: 'left', width: w * 0.42, edge: '#4a0d12' });
    c.fillStyle = '#17306e'; c.fillRect(-4, h * 0.82, w + 8, h * 0.2);
    write(c, '吹卡帶的正確姿勢', w / 2, h * 0.875, { size: h * 0.062, ink: '#ffffff', width: w * 0.9 });
    write(c, '12 月號', w * 0.94, h * 0.95, { size: h * 0.045, ink: '#ffd94a', align: 'right', weight: 700, font: PLAIN });
  },
  (c, w, h) => {
    wash(c, w, h, '#0f2f7c', '#1c86c9', '#7fd6e6');
    for (let i = 0; i < 40; i++) { c.fillStyle = 'rgba(255,255,255,.75)'; const s = 1 + i % 3; c.fillRect((i * 97 % 101) / 101 * w, (i * 61 % 89) / 89 * h * 0.6, s, s); }
    write(c, '攻略王', w / 2, h * 0.115, { size: h * 0.17, ink: '#ffe14d', width: w * 0.92, edge: '#0a1a4c' });
    pixels(c, SHIP, { a: '#eef1ff', b: '#3fd2ff', c: '#ff4f8b', d: '#ffb02e' }, w * 0.62, h * 0.5, w * 0.068);
    write(c, '隱藏關卡', w * 0.06, h * 0.68, { size: h * 0.075, ink: '#ffffff', align: 'left', width: w * 0.5, edge: '#0a1a4c' });
    write(c, '全部公開', w * 0.06, h * 0.765, { size: h * 0.075, ink: '#ffffff', align: 'left', width: w * 0.5, edge: '#0a1a4c' });
    c.fillStyle = '#e23b3b'; c.fillRect(-4, h * 0.86, w + 8, h * 0.16);
    write(c, '一命通關特訓班', w / 2, h * 0.925, { size: h * 0.062, ink: '#ffffff', width: w * 0.9 });
  },
];
/** 架上那兩盒立著的遊戲。 */
const CASES: Draw[] = [
  (c, w, h) => { wash(c, w, h, '#0f6e5c', '#0b4a42'); [['#ff5d5d', 0, 0], ['#ff5d5d', 1, 0], ['#ffd34d', 1, 1], ['#ffd34d', 2, 1], ['#5dc8ff', 2, 2], ['#5dc8ff', 0, 2], ['#b58bff', 0, 1], ['#7be07b', 2, 0], ['#7be07b', 1, 2]].forEach(([color, x, y]) => { c.fillStyle = String(color); c.fillRect(w * (0.2 + Number(x) * 0.2), h * (0.36 + Number(y) * 0.145), w * 0.185, w * 0.185); }); write(c, '疊方塊', w / 2, h * 0.18, { size: h * 0.15, ink: '#ffffff', width: w * 0.88, edge: '#06302a' }); },
  (c, w, h) => { wash(c, w, h, '#c4202c', '#6d0f22'); pixels(c, STAR, { a: '#ffd94a' }, w / 2, h * 0.56, w * 0.078); write(c, '星星大冒險', w / 2, h * 0.18, { size: h * 0.12, ink: '#ffffff', width: w * 0.9, edge: '#3c0712' }); },
];

const unit = (v: Vec3) => new THREE.Vector3(...v).normalize();
interface Face { center: Vec3; width: number; height: number; normal: Vec3; up: Vec3 }
const face = ({ center, width, height, normal, up }: Face, draw: Draw): Print => { const top = unit(up); return { center: new THREE.Vector3(...center), up: top, right: top.clone().cross(unit(normal)).normalize(), w: width, h: height, draw }; };

function covers(anchors: Record<string, ModelAnchors>): Print[] {
  const boxes = (anchors.boxes?.faces ?? []) as Array<Face & { box: string; side: string }>, mags = (anchors.mags?.covers ?? []) as Array<{ center: Vec3; width: number; height: number; rotDeg: number }>, cases = (anchors.filler_4_0?.faces ?? []) as Face[];
  return [
    ...boxes.flatMap((item) => { const art = BOXES[item.box]; return art ? [face(item, item.side === 'front' ? art.front : art.side)] : []; }),
    ...mags.map(({ center, width, height, rotDeg }, i): Print => {
      const a = THREE.MathUtils.degToRad(rotDeg);
      return { center: new THREE.Vector3(...center), right: new THREE.Vector3(Math.cos(a), 0, -Math.sin(a)), up: new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)), w: width, h: height, draw: COVERS[i % COVERS.length] };
    }),
    ...cases.map((item, i) => face(item, CASES[i % CASES.length])),
  ];
}

// ===== 街機側面 =====

/** 側板的輪廓（公釐：往後、往上），量自匯出的模型。 */
const SIDE: Array<[number, number]> = [[-424, 878], [-424, 944], [-413, 960], [-250, 986], [-238, 989], [-223, 1001], [-214, 1018], [-111, 1402], [-110, 1411], [-116, 1437], [-126, 1452], [-252, 1529], [-261, 1540], [-264, 1548], [-264, 1723], [-246, 1745], [-234, 1750], [330, 1750], [349, 1740], [372, 1714], [385, 1677], [384, 1], [-262, 1], [-262, 39], [-304, 70], [-306, 784], [-310, 798], [-324, 814], [-409, 855], [-420, 865]];
const DEEP = 809, TALL = 1750;

/** 底圖畫在機台前方朝左的方向；另一側左右相反，字另外寫才不會變成鏡像。 */
type SideArt = { back: Draw; title: [string, string]; ink: [string, string] };
const SIDES: Record<string, SideArt> = {
  arcade_b: {
    title: ['STAR', 'RUNNER'], ink: ['#fff2b0', '#0b1440'],
    back: (c, w, h) => {
      wash(c, w, h, '#0a0f36', '#1a2f8c', '#2a6fd0');
      for (let i = 0; i < 90; i++) { const s = (0.6 + (i % 4) * 0.5) * w / 260; c.fillStyle = i % 7 ? 'rgba(255,255,255,.8)' : '#ffd97a'; c.fillRect((i * 53 % 97) / 97 * w, (i * 31 % 101) / 101 * h * 0.78, s, s); }
      const g = c.createRadialGradient(w * 0.52, h * 0.27, w * 0.03, w * 0.62, h * 0.34, w * 0.4);
      g.addColorStop(0, '#ffcf8a'); g.addColorStop(0.55, '#ef6f4a'); g.addColorStop(1, '#8a2456');
      c.fillStyle = g; c.beginPath(); c.arc(w * 0.62, h * 0.33, w * 0.27, 0, 7); c.fill();
      c.save(); c.translate(w * 0.62, h * 0.33); c.rotate(-0.42); c.scale(1, 0.24); c.strokeStyle = '#ffe3a3'; c.lineWidth = w * 0.07; c.beginPath(); c.arc(0, 0, w * 0.42, -0.35, Math.PI + 0.35); c.stroke(); c.restore();
      ['#ff4f8b', '#ffb02e', '#5fe3ff'].forEach((color, i) => { c.strokeStyle = color; c.lineWidth = w * 0.045; c.beginPath(); c.moveTo(w * (0.1 + i * 0.07), h * 1.02); c.quadraticCurveTo(w * (0.2 + i * 0.07), h * 0.7, w * (0.4 + i * 0.045), h * 0.62); c.stroke(); });
      pixels(c, SHIP, { a: '#f1f4ff', b: '#38d7ff', c: '#ff4f8b', d: '#ffb02e' }, w * 0.52, h * 0.55, w * 0.05);
    },
  },
  arcade: {
    title: ['H5', 'ARCADE'], ink: ['#ffe14d', '#1a0b14'],
    back: (c, w, h) => {
      wash(c, w, h, '#17101f', '#2a0f22', '#0d0a12');
      c.save(); c.translate(w * 0.62, h * 0.62);
      for (let i = 0; i < 22; i++) { c.rotate(Math.PI / 11); c.fillStyle = i % 2 ? '#d5282f' : '#f08a24'; c.beginPath(); c.moveTo(0, 0); c.lineTo(-w * 0.13, -h * 0.62); c.lineTo(w * 0.13, -h * 0.62); c.fill(); }
      c.restore();
      const fade = c.createRadialGradient(w * 0.62, h * 0.62, w * 0.2, w * 0.62, h * 0.62, h * 0.56);
      fade.addColorStop(0, 'rgba(23,12,24,0)'); fade.addColorStop(1, 'rgba(18,10,22,.94)');
      c.fillStyle = fade; c.fillRect(-4, -4, w + 8, h + 8);
      ['#ffe14d', '#f08a24', '#d5282f'].forEach((color, i) => { c.strokeStyle = color; c.lineWidth = w * 0.05; c.beginPath(); c.moveTo(w * 1.05, h * (0.03 + i * 0.03)); c.quadraticCurveTo(w * 0.45, h * (0.12 + i * 0.03), w * 0.28, h * (0.42 + i * 0.03)); c.stroke(); });
      // 一支大搖桿。
      c.fillStyle = '#c9ccd8'; c.fillRect(w * 0.595, h * 0.4, w * 0.05, h * 0.13);
      c.fillStyle = '#17101f'; c.beginPath(); c.arc(w * 0.62, h * 0.375, w * 0.135, 0, 7); c.fill();
      c.fillStyle = '#ff3b45'; c.beginPath(); c.arc(w * 0.62, h * 0.375, w * 0.12, 0, 7); c.fill();
      c.fillStyle = 'rgba(255,255,255,.75)'; c.beginPath(); c.ellipse(w * 0.575, h * 0.356, w * 0.036, w * 0.022, -0.6, 0, 7); c.fill();
    },
  },
  arcade_c: {
    title: ['NIGHT', 'DRIVE'], ink: ['#ffffff', '#3a0a52'],
    back: (c, w, h) => {
      wash(c, w, h, '#1c0a3c', '#6a1670', '#e8437e', '#ff9d5c');
      const sun = c.createLinearGradient(0, h * 0.26, 0, h * 0.52);
      sun.addColorStop(0, '#fff07a'); sun.addColorStop(1, '#ff4f8b');
      c.fillStyle = sun; c.beginPath(); c.arc(w * 0.6, h * 0.4, w * 0.3, 0, 7); c.fill();
      c.fillStyle = '#a92a77'; for (let i = 0; i < 5; i++) c.fillRect(w * 0.26, h * (0.405 + i * 0.026), w * 0.7, h * (0.004 + i * 0.0025));
      // 遠處的樓與往前延伸的路面格線。
      c.fillStyle = '#2a0c46'; for (let i = 0; i < 14; i++) { const tall = 0.03 + (i * 37 % 11) / 11 * 0.075; c.fillRect(w * i / 14, h * (0.55 - tall), w / 14 + 1, h * tall); }
      c.fillStyle = '#1b0733'; c.fillRect(-4, h * 0.55, w + 8, h * 0.47);
      c.strokeStyle = '#38e0ff'; c.lineWidth = w * 0.009;
      c.beginPath(); for (let i = -9; i <= 9; i++) { c.moveTo(w * (0.6 + i * 0.045), h * 0.55); c.lineTo(w * (0.6 + i * 0.42), h * 1.02); } for (let i = 0; i < 9; i++) { const y = h * (0.55 + 0.47 * (i / 9) ** 1.9); c.moveTo(-4, y); c.lineTo(w + 4, y); } c.stroke();
    },
  },
};

function sideArt(anchors: Record<string, ModelAnchors>): Print[] {
  return Object.entries(SIDES).flatMap(([id, { back, title, ink: [ink, edge] }]) => {
    const box = anchors[id]?.box;
    if (!box) return [];
    const z = (box.min[2] + box.max[2]) / 2, x = box.max[0] - 0.385 + (385 - DEEP / 2) / 1000;
    return [1, -1].map((way): Print => {
      const outline = SIDE.map(([y, up]): [number, number] => [(y + 424) / DEEP, up / TALL]);
      return {
        center: new THREE.Vector3(x, TALL / 2000, z + way * 0.35), right: new THREE.Vector3(way, 0, 0), up: new THREE.Vector3(0, 1, 0), w: DEEP / 1000, h: TALL / 1000,
        outline: way > 0 ? outline : outline.map(([u, v]): [number, number] => [1 - u, v]).reverse(),
        draw: (c, w, h) => {
          c.save();
          if (way < 0) { c.translate(w, 0); c.scale(-1, 1); }
          back(c, w, h);
          c.restore();
          const at = way > 0 ? 0.56 : 0.44;
          title.forEach((text, i) => write(c, text, w * at, h * (0.77 + i * 0.105), { size: h * 0.115, ink, edge, italic: true, width: w * 0.74, line: h * 0.022 }));
        },
      };
    });
  });
}

/** @param small 手機與一般筆電用比較小的圖 */
export function roomPrints(anchors: Record<string, ModelAnchors>, lighting: RoomLighting, small: boolean): THREE.Mesh[] {
  const sheets: Array<[Print[], Parameters<typeof printSheet>[2]]> = [
    [letters(anchors), { pixels: small ? 2000 : 3000, lift: 0.0011, roughness: 0.6, transparent: true }],
    [covers(anchors), { pixels: small ? 560 : 900, lift: 0.0007, roughness: 0.42 }],
    [sideArt(anchors), { pixels: small ? 200 : 320, lift: 0.0012, roughness: 0.38 }],
  ];
  return sheets.filter(([prints]) => prints.length).map(([prints, options]) => printSheet(prints, lighting, options));
}
