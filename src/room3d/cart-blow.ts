/** 吹卡帶：插卡口裡積的灰、金手指上的霧氣與反光，以及整段動作的時間表。 */
import * as THREE from 'three';
import { makeCanvas } from './textures';

const W = 512, H = 64;
const clamp = THREE.MathUtils.clamp;
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** 插卡口裡的電路板：看進去是一條板子的斷面，上下兩排金手指往暗處退。 */
export function paintContacts(c: CanvasRenderingContext2D, width: number, height: number, pins: number): void {
  c.fillStyle = '#0b0a0a';
  c.fillRect(0, 0, width, height);
  const left = width * 0.028, span = width - left * 2, step = span / pins;
  const middle = height * 0.54, board = height * 0.07;
  for (const side of [-1, 1]) {
    const reach = height * (side < 0 ? 0.36 : 0.24), from = middle + side * board / 2, to = from + side * reach;
    const mask = c.createLinearGradient(0, from, 0, to);
    mask.addColorStop(0, '#24563e'); mask.addColorStop(0.55, '#123124'); mask.addColorStop(1, '#0b0a0a');
    c.fillStyle = mask;
    c.fillRect(left, Math.min(from, to), span, reach);
    for (let i = 0; i < pins; i++) {
      // 每一根新舊不一：有的磨得亮，有的氧化變暗。
      const worn = 0.72 + 0.28 * Math.abs(Math.sin(i * 12.9 + side));
      const gold = c.createLinearGradient(0, from, 0, to);
      const tone = (r: number, g: number, b: number) => `rgb(${r * worn | 0},${g * worn | 0},${b * worn | 0})`;
      gold.addColorStop(0, tone(255, 226, 150)); gold.addColorStop(0.22, tone(226, 176, 84)); gold.addColorStop(0.62, tone(132, 90, 36)); gold.addColorStop(1, tone(34, 24, 14));
      const x = left + (i + 0.2) * step, w = step * 0.6;
      c.fillStyle = gold;
      c.fillRect(x, Math.min(from, to), w, reach);
      // 插拔留下的細刮痕。
      c.fillStyle = `rgba(255,246,214,${0.16 + 0.22 * Math.abs(Math.sin(i * 7.3))})`;
      c.fillRect(x + w * (0.22 + 0.4 * Math.abs(Math.sin(i * 3.7))), Math.min(from, to), Math.max(1, w * 0.07), reach * 0.8);
    }
  }
  const edge = c.createLinearGradient(0, middle - board / 2, 0, middle + board / 2);
  edge.addColorStop(0, '#b9bd92'); edge.addColorStop(0.5, '#8a8f62'); edge.addColorStop(1, '#474a30');
  c.fillStyle = edge;
  c.fillRect(left, middle - board / 2, span, board);
  // 凹槽四周的陰影。
  for (const [x0, y0, x1, y1] of [[0, 0, 0, height * 0.2], [0, height, 0, height * 0.84], [0, 0, width * 0.03, 0], [width, 0, width * 0.97, 0]]) {
    const shade = c.createLinearGradient(x0, y0, x1, y1);
    shade.addColorStop(0, 'rgba(0,0,0,.85)'); shade.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = shade;
    c.fillRect(0, 0, width, height);
  }
}

export interface SlotLook {
  /** 第一口從左、第二口從右，各吹到哪裡（0–1）。 */
  first: number; second: number;
  /** 熱氣在金手指上結的霧：位置與濃度。 */
  fogAt: number; fog: number;
  /** 反光掃過金手指的位置；小於 0 沒有反光。 */
  glint: number;
}

/** 蓋在金手指前面的一層：積灰、霧氣、反光。一片卡帶一張小圖。 */
export class SlotFace {
  readonly map: THREE.CanvasTexture;
  private readonly context: CanvasRenderingContext2D;
  /** 所有卡帶共用同一份灰塵圖，用左右翻面變化；拿起卡帶時才不必重畫。 */
  private static dirt: { film: HTMLCanvasElement; rest: HTMLCanvasElement; steam: HTMLCanvasElement } | null = null;
  private readonly mirrored = Math.random() < 0.5;
  /** 灰塵邊緣要一塊一塊地掀開，不是一條直線。 */
  private readonly ragged = Array.from({ length: 16 }, () => Math.random());
  clean = false;

  constructor(private readonly light: number, private readonly pins: number) {
    const [canvas, context] = makeCanvas(W, H);
    this.context = context;
    SlotFace.dirt ??= { film: SlotFace.lint(1), rest: SlotFace.lint(0.22), steam: SlotFace.steam() };
    this.map = new THREE.CanvasTexture(canvas);
    this.map.colorSpace = THREE.SRGBColorSpace;
    this.map.generateMipmaps = false;
    this.map.minFilter = THREE.LinearFilter;
    this.paint({ first: 0, second: 0, fogAt: 0, fog: 0, glint: -1 });
  }

  /** 熱氣結成的一團霧。先畫好一張，吹的時候只要貼上去。 */
  private static steam(): HTMLCanvasElement {
    const [canvas, c] = makeCanvas(288, 76), pixels = c.createImageData(288, 76);
    for (let i = 0; i < 288 * 76; i++) {
      const r = Math.hypot((i % 288 - 144) / 144, ((i / 288 | 0) - 38) / 38), a = 0.36 * (1 - smooth(0.1, 1, r));
      pixels.data.set([206, 214, 220, a * 255], i * 4);
    }
    c.putImageData(pixels, 0, 0);
    return canvas;
  }

  /** 積在縫裡的灰：角落厚、中間薄，夾著幾根棉絮。 */
  private static lint(amount: number): HTMLCanvasElement {
    const [canvas, c] = makeCanvas(W, H), random = Math.random;
    for (let i = 0; i < 260 * amount; i++) {
      const edge = random() < 0.62, x = 8 + random() * (W - 16), y = edge ? (random() < 0.7 ? 60 - random() ** 2 * 20 : 6 + random() * 12) : 14 + random() * 40, r = 3 + random() * 9;
      const g = c.createRadialGradient(x, y, 0, x, y, r), a = (0.1 + random() * 0.22);
      g.addColorStop(0, `rgba(168,158,142,${a})`); g.addColorStop(1, 'rgba(168,158,142,0)');
      c.fillStyle = g;
      c.fillRect(x - r, y - r, r * 2, r * 2);
    }
    for (let i = 0; i < 420 * amount; i++) {
      c.fillStyle = `rgba(${196 + random() * 40 | 0},${186 + random() * 40 | 0},${168 + random() * 40 | 0},${0.25 + random() * 0.55})`;
      const s = 0.7 + random() * 1.5;
      c.fillRect(8 + random() * (W - 16), 8 + random() ** 0.7 * 50, s, s);
    }
    c.lineCap = 'round';
    for (let i = 0; i < 9 * amount; i++) {
      const x = 20 + random() * (W - 60), y = 22 + random() * 32;
      c.strokeStyle = `rgba(206,198,184,${0.35 + random() * 0.4})`;
      c.lineWidth = 0.8 + random() * 0.8;
      c.beginPath();
      c.moveTo(x, y);
      c.bezierCurveTo(x + 10, y - 16 * random(), x + 18, y + 16 * random(), x + 24 + random() * 22, y - 6 + random() * 12);
      c.stroke();
    }
    return canvas;
  }

  paint({ first, second, fogAt, fog, glint }: SlotLook): void {
    const { context: c, ragged } = this;
    c.clearRect(0, 0, W, H);
    if (!this.clean && SlotFace.dirt) {
      const { film, rest } = SlotFace.dirt;
      const draw = (image: HTMLCanvasElement, from: number, to: number, y: number, h: number) => {
        c.save();
        if (this.mirrored) { c.translate(W, 0); c.scale(-1, 1); }
        const x = this.mirrored ? W - to : from;
        c.drawImage(image, x, y, to - from, h, x, y, to - from, h);
        c.restore();
      };
      const strip = H / ragged.length;
      ragged.forEach((r, i) => {
        const y = i * strip, a = Math.round((first * 1.16 - r * 0.16) * W), b = Math.round((1 - second * 1.16 + r * 0.16) * W);
        // 還沒吹到的地方是整層灰；第一口過後留一點點，第二口清乾淨。
        if (a < W) draw(film, Math.max(0, a), W, y, strip);
        const until = Math.min(a, b);
        if (until > 0) draw(rest, 0, until, y, strip);
      });
    }
    if (fog > 0.01 && SlotFace.dirt) {
      c.globalAlpha = fog;
      c.drawImage(SlotFace.dirt.steam, fogAt * W - 144, H / 2 - 38);
      c.globalAlpha = 1;
    }
    // 整層吃和卡帶一樣的光，不會自己發亮。
    c.globalCompositeOperation = 'source-atop';
    c.fillStyle = `rgba(0,0,0,${1 - this.light})`;
    c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'source-over';
    if (glint >= 0) {
      // 只有金屬會反光：一根一根亮過去，和 paintContacts 的排列對齊。
      const left = W * 0.028, step = (W - left * 2) / this.pins;
      for (let i = 0; i < this.pins; i++) {
        const power = Math.exp(-(((i + 0.5) / this.pins - glint * 1.3 + 0.15) ** 2) / 0.0045);
        if (power < 0.03) continue;
        const shine = c.createLinearGradient(0, H * 0.5, 0, H * 0.16);
        shine.addColorStop(0, `rgba(255,246,214,${0.9 * power})`); shine.addColorStop(1, 'rgba(255,240,196,0)');
        c.fillStyle = shine;
        c.fillRect(left + (i + 0.2) * step, H * 0.16, step * 0.6, H * 0.34);
        c.fillStyle = `rgba(255,240,196,${0.45 * power})`;
        c.fillRect(left + (i + 0.2) * step, H * 0.58, step * 0.6, H * 0.12);
      }
    }
    this.map.needsUpdate = true;
  }

  dispose(): void { this.map.dispose(); }
}

/** 一次吹卡帶的時間表（秒）。 */
export const BLOW = { turn: 0.5, inhale: 0.92, first: [0.92, 1.92], second: [2.12, 2.66], look: 2.78, taps: [3.02, 3.24], back: 3.62, end: 4.1 } as const;

const FIRST = 0.82, SECOND = 0.42;

export interface BlowPose {
  /** 0–1：從正面翻到插卡口朝向自己。 */
  turned: number;
  /** 0–1：靠近嘴邊。 */
  near: number;
  /** 沿著插卡口左右移動、偏轉、多往上翻的角度、被氣推開、敲一下的位移。 */
  slide: number; yaw: number; tip: number; pushed: number; knock: number;
  /** 正在吹的力道 0–1。 */
  force: number;
  look: SlotLook;
}

/** 某一刻的姿勢與插卡口的樣子；沒有狀態，方便測試。 */
export function blowPose(s: number): BlowPose {
  const turned = smooth(0, BLOW.turn, s) * (1 - smooth(BLOW.back, BLOW.end, s));
  const breath = ([a, b]: readonly [number, number] | readonly number[]) => smooth(a, a + 0.09, s) * (1 - smooth(b - 0.2, b, s));
  const one = breath(BLOW.first), two = breath(BLOW.second), force = Math.max(one * 0.85, two);
  const first = clamp((s - BLOW.first[0]) / FIRST, 0, 1), second = clamp((s - BLOW.second[0]) / SECOND, 0, 1);
  const lean = smooth(BLOW.turn - 0.12, BLOW.inhale, s) * (1 - smooth(BLOW.second[1], BLOW.look + 0.1, s));
  const near = turned * (0.62 + 0.38 * lean);
  // 嘴巴不動，是手拿著卡帶左右移，讓每一根金手指都吹到。
  const travel = s < BLOW.second[0] - 0.1 ? THREE.MathUtils.lerp(-1, 1, smooth(BLOW.first[0], BLOW.first[0] + FIRST, s)) : THREE.MathUtils.lerp(1, -1, smooth(BLOW.second[0], BLOW.second[0] + SECOND, s));
  const settle = smooth(BLOW.turn, BLOW.inhale, s) * (1 - smooth(BLOW.second[1], BLOW.look + 0.15, s));
  const knock = BLOW.taps.reduce((sum, at) => sum + (s > at ? Math.exp(-(s - at) * 17) * Math.cos((s - at) * 34) : 0), 0);
  const looking = smooth(BLOW.look - 0.1, BLOW.look + 0.12, s) * (1 - smooth(BLOW.back - 0.1, BLOW.back + 0.1, s));
  const fogged = s < BLOW.second[0] ? smooth(BLOW.first[0], BLOW.first[0] + 0.3, s) * (1 - smooth(BLOW.first[1] - 0.2, BLOW.second[0], s) * 0.5) : (0.5 + 0.5 * two) * (1 - smooth(BLOW.second[1] - 0.1, BLOW.taps[1], s));
  return {
    turned, near, slide: -travel * settle, yaw: travel * settle, tip: looking, pushed: force, knock, force,
    look: { first, second, fogAt: s < BLOW.second[0] ? first : 1 - second, fog: fogged, glint: s > BLOW.taps[1] - 0.05 && s < BLOW.back ? smooth(BLOW.taps[1] - 0.05, BLOW.back, s) : -1 },
  };
}
