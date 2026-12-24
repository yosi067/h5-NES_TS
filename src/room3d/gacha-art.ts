/** 扭蛋機上的印刷：招牌、窗子裡的卡片與價格牌。只有平面圖片，機台造型來自 3D Builds。 */
import * as THREE from 'three';
import { makeCanvas } from './textures';

const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';

function print(size: number, ratio: number, paint: (c: CanvasRenderingContext2D, w: number, h: number) => void): THREE.CanvasTexture {
  const [canvas, c] = makeCanvas(size, Math.max(32, Math.round(size / ratio)));
  paint(c, canvas.width, canvas.height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function fitText(c: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, weight: number, width: number): void {
  c.font = `${weight} ${size}px ${FONT}`;
  const k = Math.min(1, width / c.measureText(text).width);
  c.font = `${weight} ${size * k}px ${FONT}`;
  c.fillText(text, x, y);
}

/** 一片小卡帶的剪影，當作圖樣。 */
function cartridge(c: CanvasRenderingContext2D, x: number, y: number, w: number, body: string, label: string): void {
  const h = w * 0.72;
  c.fillStyle = body;
  c.fillRect(x, y, w, h * 0.9);
  c.fillRect(x + w * 0.08, y + h * 0.88, w * 0.84, h * 0.12);
  c.fillStyle = label;
  c.fillRect(x + w * 0.14, y + h * 0.2, w * 0.72, h * 0.5);
}

export const gachaSign = (size: number, ratio: number) => print(size, ratio, (c, w, h) => {
  c.fillStyle = '#ffd84a';
  c.fillRect(0, 0, w, h);
  // 斜條紋的收邊。
  c.fillStyle = '#d42a2a';
  for (const y of [0, h * 0.88]) c.fillRect(0, y, w, h * 0.12);
  cartridge(c, w * 0.045, h * 0.28, w * 0.1, '#2b7fd4', '#fff6dc');
  cartridge(c, w * 0.855, h * 0.28, w * 0.1, '#2fae6a', '#fff6dc');
  c.fillStyle = '#b71d1d';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  fitText(c, '卡帶扭蛋', w / 2, h * 0.52, h * 0.62, 900, w * 0.62);
});

export const gachaCard = (size: number, ratio: number) => print(size, ratio, (c, w, h) => {
  c.fillStyle = '#1f3f8f';
  c.fillRect(0, 0, w, h);
  // 從中心往外的光芒。
  c.fillStyle = '#2a55bd';
  for (let i = 0; i < 18; i += 2) {
    const a = i / 18 * Math.PI * 2, b = (i + 1) / 18 * Math.PI * 2;
    c.beginPath(); c.moveTo(w / 2, h * 0.62); c.lineTo(w / 2 + Math.cos(a) * w, h * 0.62 + Math.sin(a) * w); c.lineTo(w / 2 + Math.cos(b) * w, h * 0.62 + Math.sin(b) * w); c.fill();
  }
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.lineWidth = h * 0.12;
  c.strokeStyle = '#14285c';
  c.font = `900 ${h * 0.44}px ${FONT}`;
  c.strokeText('今天玩哪一款', w / 2, h * 0.4, w * 0.9);
  c.fillStyle = '#ffe05a';
  c.fillText('今天玩哪一款', w / 2, h * 0.4, w * 0.9);
  c.fillStyle = '#ffffff';
  fitText(c, '轉到什麼，馬上插進主機', w / 2, h * 0.76, h * 0.17, 700, w * 0.84);
});

export const gachaPrice = (size: number, ratio: number) => print(size, ratio, (c, w, h) => {
  c.fillStyle = '#fffaf0';
  c.fillRect(0, 0, w, h);
  c.fillStyle = '#d42a2a';
  c.fillRect(0, 0, w, h * 0.3);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = '#ffffff';
  fitText(c, '一次一顆', w / 2, h * 0.16, h * 0.2, 800, w * 0.9);
  c.fillStyle = '#23242a';
  fitText(c, '免費', w / 2, h * 0.65, h * 0.46, 900, w * 0.86);
});
