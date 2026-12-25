/**
 * 貓臉的圖片：閉著的眼睛、鼻頭、嘴線、額頭與臉頰的虎斑。
 * 畫在「從頭的中心往外看」的方位圖上，著色器用同一個公式取色，所以靠近看也是清楚的。
 * RGB 是顏色，A 是那裡的毛有多高（0 是沒有毛的皮膚）。
 */
import * as THREE from 'three';
import { makeCanvas } from './textures';

type P3 = [number, number, number];
export interface FaceColors { base: string; dark: string; cream: string; line: string; nose: string }

/** 頭部座標（公釐，臉朝 -y、上是 +z）→ 圖片座標（0–1）。 */
export function faceUv([x, y, z]: P3): [number, number] {
  const l = Math.hypot(x, y, z) || 1, away = Math.acos(Math.min(1, Math.max(-1, -y / l))) / Math.PI, side = Math.hypot(x, z) || 1;
  return [0.5 + 0.5 * away * x / side, 0.5 + 0.5 * away * z / side];
}

export function catFace(size: number, colors: FaceColors): THREE.DataTexture {
  const [paint, c] = makeCanvas(size, size, { willReadFrequently: true }), [height, h] = makeCanvas(size, size, { willReadFrequently: true });
  const at = (p: P3): [number, number] => { const [u, v] = faceUv(p); return [u * size, (1 - v) * size]; };
  const mm = size / 2 / Math.PI / 46; // 一公釐大約幾個像素
  let seed = 9;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const both = (draw: (s: number) => void) => { draw(1); draw(-1); };
  const mirror = (p: P3, s: number): P3 => [p[0] * s, p[1], p[2]];
  const curve = (points: P3[], n = 14): Array<[number, number]> => {
    const line = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    return line.getPoints(n).map((p) => at([p.x, p.y, p.z]));
  };
  const blob = (g: CanvasRenderingContext2D, p: P3, rx: number, ry: number, color: string, turn = 0) => {
    const [x, y] = at(p);
    g.save();
    g.translate(x, y); g.rotate(turn); g.scale(rx * mm, ry * mm);
    const soft = g.createRadialGradient(0, 0, 0.35, 0, 0, 1);
    soft.addColorStop(0, color); soft.addColorStop(1, color.length === 7 ? `${color}00` : color.replace(/[\d.]+\)$/, '0)'));
    g.fillStyle = soft;
    g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill();
    g.restore();
  };
  /** 一筆由許多短毛組成的花紋：中間實、兩側散開。 */
  const stripe = (points: P3[], width: number, color: string, strength = 1) => {
    const path = curve(points, 40);
    c.strokeStyle = color;
    c.lineCap = 'round';
    for (let i = 0; i < 40; i++) for (let k = 0; k < 18; k++) {
      const [x, y] = path[i], [x2, y2] = path[i + 1], a = Math.atan2(y2 - y, x2 - x), t = i / 39;
      const w = width * mm * Math.sin(Math.PI * Math.min(1, 0.16 + t * 0.92)) ** 0.7, off = (random() + random() - 1) * w * 0.8, l = (3 + random() * 4) * mm;
      c.globalAlpha = 0.17 * strength * (1 - Math.abs(off) / w) * (0.35 + 0.65 * Math.abs(Math.sin(i * 0.31 + width * 7)));
      c.lineWidth = 0.7 * mm;
      const px = x - Math.sin(a) * off, py = y + Math.cos(a) * off, b = a + (random() - 0.5) * 0.3;
      c.beginPath(); c.moveTo(px, py); c.lineTo(px + Math.cos(b) * l, py + Math.sin(b) * l); c.stroke();
    }
    c.globalAlpha = 1;
  };

  c.fillStyle = colors.base;
  c.fillRect(0, 0, size, size);
  h.fillStyle = '#fff';
  h.fillRect(0, 0, size, size);

  // 淺色的地方：眼睛周圍、嘴邊、下巴、臉頰內側
  c.globalAlpha = 0.5; both((s) => blob(c, mirror([22, -36, -3], s), 14, 9, colors.cream, s * -0.3)); c.globalAlpha = 1;
  c.globalAlpha = 0.45; both((s) => blob(c, mirror([20, -40, 9], s), 9, 5, colors.cream, s * -0.35)); c.globalAlpha = 1;
  c.globalAlpha = 0.85; both((s) => blob(c, mirror([11, -58, -18], s), 15, 12, colors.cream)); blob(c, [0, -52, -30], 20, 12, colors.cream); c.globalAlpha = 1;
  c.globalAlpha = 0.4; both((s) => blob(c, mirror([28, -34, -20], s), 16, 12, colors.cream)); c.globalAlpha = 1;
  // 額頭的 M 字與臉頰兩道：寬而淡，邊緣一根一根散開
  both((s) => {
    stripe([mirror([3.6, -36, 23], s), mirror([4.6, -18, 38], s), mirror([5, 8, 42], s), mirror([6, 34, 32], s)], 5, colors.dark, 0.8);
    stripe([mirror([10.5, -39, 13], s), mirror([12.5, -25, 30], s), mirror([14, 0, 40], s), mirror([15, 28, 33], s)], 6.4, colors.dark);
    stripe([mirror([19, -39, 12], s), mirror([21.5, -26, 26], s), mirror([24, -9, 35], s)], 5.6, colors.dark, 0.8);
    stripe([mirror([29.5, -33, 4], s), mirror([38, -18, 2], s), mirror([43, 2, -3], s), mirror([42, 22, -8], s)], 5.4, colors.dark);
    stripe([mirror([26, -38, -9], s), mirror([36, -22, -13], s), mirror([42, -2, -18], s)], 5.4, colors.dark, 0.75);
    stripe([mirror([22, -42, -15], s), mirror([30, -30, -24], s), mirror([36, -10, -30], s)], 4, colors.dark, 0.4);
  });
  // 鼻樑顏色深一點
  c.globalAlpha = 0.35; blob(c, [0, -56, 1], 7, 13, colors.dark); c.globalAlpha = 1;

  // 閉著的眼睛：一道往外上揚、中間微微下彎的細縫
  both((s) => {
    const slit: P3[] = [mirror([11.8, -43, -1.2], s), mirror([15.4, -42.5, -3.2], s), mirror([20.4, -40, -3.4], s), mirror([25.2, -37, -1], s), mirror([28.4, -34, 2.6], s)];
    const line = (g: CanvasRenderingContext2D, width: number, color: string, alpha: number) => { const p = curve(slit); g.globalAlpha = alpha; g.strokeStyle = color; g.lineWidth = width * mm; g.lineCap = 'round'; g.lineJoin = 'round'; g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); g.globalAlpha = 1; };
    line(c, 5, colors.cream, 0.35);
    line(c, 2.2, colors.line, 0.28);
    line(c, 1, colors.line, 0.9);
    line(h, 4.6, 'rgb(150,150,150)', 0.6);
    line(h, 2, 'rgb(20,20,20)', 0.95);
    // 內側眼角往鼻子的一小段
    c.globalAlpha = 0.22; c.strokeStyle = colors.line; c.lineWidth = 0.7 * mm; c.beginPath(); c.moveTo(...at(mirror([11.8, -43, -1.2], s))); c.lineTo(...at(mirror([10.4, -45, -2.8], s))); c.stroke(); c.globalAlpha = 1;
  });

  // 鼻頭：倒三角形、圓角，兩側是往下彎的小鼻孔
  const nose = (g: CanvasRenderingContext2D, grow: number) => {
    const p = ([[-5.8, -5.2], [0, -4.4], [5.8, -5.2], [6, -8.2], [3, -11.8], [0, -13.4], [-3, -11.8], [-6, -8.2]] as Array<[number, number]>).map(([x, z]) => at([x * grow, -61, -8.8 + (z + 8.8) * grow]));
    g.beginPath();
    p.forEach(([x, y], i) => { const [nx, ny] = p[(i + 1) % p.length], mx = (x + nx) / 2, my = (y + ny) / 2; if (!i) { const [lx, ly] = p[p.length - 1]; g.moveTo((x + lx) / 2, (y + ly) / 2); } g.quadraticCurveTo(x, y, mx, my); });
    g.closePath();
    g.fill();
  };
  c.fillStyle = '#9a5f4e';
  for (const [grow, alpha] of [[1.3, 0.12], [1.2, 0.16], [1.1, 0.3]]) { c.globalAlpha = alpha; nose(c, grow); }
  c.globalAlpha = 1;
  c.fillStyle = colors.nose; nose(c, 1);
  c.globalAlpha = 0.35; blob(c, [0, -61, -6.6], 4, 1.8, '#f3c9bd'); c.globalAlpha = 1;
  for (const [grow, tall] of [[1.45, 150], [1.25, 80], [1.02, 0]]) { h.fillStyle = `rgb(${tall},${tall},${tall})`; nose(h, grow); }
  both((s) => {
    const p = curve([mirror([2.5, -61, -10.4], s), mirror([3.9, -61, -9.7], s), mirror([5.2, -61, -10.2], s)]);
    c.strokeStyle = '#5b2c26'; c.lineCap = 'round'; c.globalAlpha = 0.75; c.lineWidth = 1.15 * mm;
    c.beginPath(); p.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke(); c.globalAlpha = 1;
  });
  // 人中與微微上揚的嘴角
  c.strokeStyle = colors.line; c.lineCap = 'round'; c.lineWidth = 0.75 * mm;
  h.strokeStyle = 'rgb(60,60,60)'; h.lineCap = 'round'; h.lineWidth = 1.6 * mm;
  for (const [g, alpha] of [[c, 0.6], [h, 0.9]] as Array<[CanvasRenderingContext2D, number]>) {
    g.globalAlpha = alpha;
    g.beginPath(); g.moveTo(...at([0, -63, -14])); g.lineTo(...at([0, -62, -19.6])); g.stroke();
    both((s) => { const p = curve([[0, -62, -19.6], mirror([4, -61, -23], s), mirror([10, -57, -24.6], s), mirror([17, -50, -22], s)]); g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); });
    g.globalAlpha = 1;
  }
  // 鬍鬚根的小點
  both((s) => { for (let row = 0; row < 3; row++) for (let k = 0; k < 3; k++) { const [x, y] = at(mirror([9 + k * 3.2, -61 + k * 2.4, -13.6 - row * 3.2 + k * 0.4], s)); c.globalAlpha = 0.22; c.fillStyle = colors.line; c.beginPath(); c.arc(x, y, 0.4 * mm, 0, 7); c.fill(); } });
  c.globalAlpha = 1;

  const rgb = c.getImageData(0, 0, size, size).data, tall = h.getImageData(0, 0, size, size).data, data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const from = (y * size + x) * 4, to = ((size - 1 - y) * size + x) * 4;
    data[to] = rgb[from]; data[to + 1] = rgb[from + 1]; data[to + 2] = rgb[from + 2]; data[to + 3] = tall[from];
  }
  void paint; void height;
  const texture = new THREE.DataTexture(data, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}
