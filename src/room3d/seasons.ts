/** 節日布置：聖誕樹、春聯與燈籠、南瓜燈。模型只在當季下載；春聯是平面圖案。 */
import * as THREE from 'three';
import type { Season } from './atmosphere';
import type { BakedLight, LightCorner, RoomLighting } from './lighting';
import type { Vec3 } from './models';
import { type Print, printSheet } from './print-sheet';

export interface Dressing {
  /** 滑鼠指到時的說明。 */
  tag: [string, string];
  /** 可以點的範圍。 */
  boxes: Array<[Vec3, Vec3]>;
  lights: LightCorner[];
  prints?(lighting: RoomLighting): THREE.Mesh;
}

const glow = (p: Vec3, color: string, power: number, soft: number): BakedLight => ({ p, color, power, soft, group: 'festive' });

export const DRESSINGS: Record<Season, Dressing> = {
  xmas: {
    tag: ['聖誕樹', '點一下開關燈串'],
    boxes: [[[-5.6, 0, -1.4], [-4.6, 1.92, -0.4]]],
    lights: [
      { min: [-5.76, 0, -2.7], max: [-3.2, 2.9, 0.9], lights: [glow([-4.62, 0.55, -0.6], '#ffb765', 0.5, 0.3), glow([-4.7, 1.1, -1.2], '#ff9a5c', 0.36, 0.3), glow([-5.0, 1.82, -0.86], '#ffe09a', 0.34, 0.24)] },
      { min: [-4.8, 0, -3.95], max: [-0.8, 0.75, -2.2], lights: [glow([-3.9, 0.3, -2.8], '#ffb070', 0.13, 0.2), glow([-1.8, 0.3, -2.8], '#ffb070', 0.13, 0.2)] },
    ],
  },
  lny: {
    tag: ['燈籠和金桔樹', '點一下開關燈籠'],
    boxes: [[[-5.5, 0, -1.3], [-4.7, 1.27, -0.5]], [[-4.25, 2.95, -3.5], [-3.85, 3.5, -3.1]], [[-1.85, 2.95, -3.5], [-1.45, 3.5, -3.1]]],
    lights: [{ min: [-5.76, 1.7, -4.05], max: [-0.3, 4.35, -1.9], lights: [glow([-4.05, 3.16, -3.3], '#ff5230', 1.25, 0.32), glow([-1.65, 3.16, -3.3], '#ff5230', 1.25, 0.32)] }],
    prints: couplets,
  },
  halloween: {
    tag: ['南瓜燈', '點一下開關'],
    boxes: [[[-5.4, 0, -1.25], [-4.7, 0.56, -0.55]], [[-2.02, 0.62, -3.8], [-1.68, 0.96, -3.5]]],
    lights: [
      { min: [-5.76, 0, -2], max: [-3.9, 1.6, 0.4], lights: [glow([-4.88, 0.2, -0.62], '#ff9a2e', 0.2, 0.16)] },
      { min: [-2.7, 0.55, -4.02], max: [-1, 1.7, -2.9], lights: [glow([-1.85, 0.75, -3.4], '#ff9a2e', 0.08, 0.1)] },
    ],
  },
};

const BRUSH = '"DFKai-SB", "BiauKai", "TW-Kai", "Kaiti TC", "STKaiti", "KaiTi", "Noto Serif TC", serif';

/** 春聯貼在回憶牆的兩側，橫批在燈管上面：右邊是上聯，左邊是下聯。 */
function couplets(lighting: RoomLighting): THREE.Mesh {
  const paper = (c: CanvasRenderingContext2D, w: number, h: number) => {
    const g = c.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#c8201c'); g.addColorStop(0.5, '#d92a22'); g.addColorStop(1, '#b81a18');
    c.fillStyle = g;
    c.fillRect(-4, -4, w + 8, h + 8);
    // 灑金紙：細碎的金點。
    c.fillStyle = 'rgba(255,205,96,.5)';
    for (let i = 0; i < w * h / 700; i++) { const s = 0.6 + (i * 7919 % 13) / 9; c.fillRect((i * 104729 % 9973) / 9973 * w, (i * 7907 % 9967) / 9967 * h, s, s); }
    const line = Math.min(w, h) * 0.035;
    c.strokeStyle = '#e9b44a';
    c.lineWidth = line;
    c.strokeRect(line * 1.6, line * 1.6, w - line * 3.2, h - line * 3.2);
  };
  const write = (c: CanvasRenderingContext2D, text: string, x: number, y: number, size: number) => {
    c.font = `700 ${size}px ${BRUSH}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#1b0c08';
    c.fillText(text, x, y);
  };
  const right = new THREE.Vector3(0, 0, 1), up = new THREE.Vector3(0, 1, 0), wall = 5.7475;
  const strip = (text: string, z: number): Print => ({ center: new THREE.Vector3(wall, 1.77, z), right, up, w: 0.17, h: 1.1, draw: (c, w, h) => { paper(c, w, h); [...text].forEach((word, i) => write(c, word, w / 2, h * (0.085 + i * 0.1385), w * 0.72)); } });
  return printSheet([
    strip('插卡輕吹福氣到', 3.655), strip('開機一響好運來', 1.945),
    { center: new THREE.Vector3(wall, 2.58, 2.8), right, up, w: 0.8, h: 0.19, draw: (c, w, h) => { paper(c, w, h); [...'一命通關'].forEach((word, i) => write(c, word, w * (0.155 + i * 0.23), h * 0.52, h * 0.74)); } },
  ], lighting, { pixels: 620, roughness: 0.7, gloss: 0.35 });
}
