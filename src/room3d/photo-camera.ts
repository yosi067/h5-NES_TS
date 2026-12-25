/**
 * 玩遊戲時在旁邊拍照，離開時交出最後的畫面，連同它前面三秒的動態（會動的照片）。
 *
 * 動態是一直記在同一張大圖的格子裡，滿了就蓋掉最舊的一格，所以玩再久都只佔這麼多記憶體。
 * 只讀畫布，不碰模擬器與存檔。
 */
import type { EmulatorScreen } from './emulator-screen';

/** 最後幾秒的動態：一張大圖，由左到右、由上到下，從最舊排到最新。 */
export interface Reel {
  type: string;
  bytes: ArrayBuffer;
  columns: number;
  frames: number;
  fps: number;
  /** 遊戲畫面應有的比例；格子裡是原始像素，不一定是正方形的。 */
  aspect: number;
}

/** 洗好的照片；玩得太短、畫面沒有動靜時就沒有動態。 */
export interface Shot { type: string; bytes: ArrayBuffer; reel?: Reel }

/** 隔幾毫秒記一格：三十格就是最後三秒。 */
export const FILM_EVERY = 100;
const COLUMNS = 6, CELLS = 30;
/** 少於這麼多格，或一秒不到這麼多格，看起來不像在動。 */
const FEWEST = 10, SLOWEST = 4;
/** 照片的長邊。 */
const PRINT = 640;
/** 自製核心和街機的畫布就是遊戲原本的像素，不超過這麼寬就照原樣記；放大過的畫面縮到後面這個寬度。 */
const NATIVE = 400, REDUCED = 320;
/** 看一格是不是空白、有沒有在動：一格取這麼多乘這麼多個點。 */
const DOTS = 16;
/** 無損的圖超過這麼大（色彩很多的街機），才看看有損的會不會比較小。 */
const HEAVY = 600_000;

/** 照片的尺寸：像素放大整數倍，寬度依遊戲的比例；本來就很大的畫面才縮小。 */
export function printSize(height: number, aspect: number): { width: number; height: number; crisp: boolean } {
  const longest = Math.max(height, height * aspect), crisp = longest <= PRINT, zoom = crisp ? Math.floor(PRINT / longest) : PRINT / longest;
  return { width: Math.round(height * aspect * zoom), height: Math.round(height * zoom), crisp };
}

/** 一格的樣子；flat 是整片同色：過場的全黑全白，或剛好讀到空白的畫布。 */
export interface Look { flat: boolean; dots: Uint8Array }

/**
 * 每個時間點要放哪一格；空白的格子就停在前一格。
 * @param order 由舊到新的格子編號
 * @returns 大部分是空白、或從頭到尾沒有動靜時是 null
 */
export function arrange(looks: readonly Look[], order: readonly number[]): number[] | null {
  const good = order.filter((cell) => !looks[cell].flat);
  if (good.length < Math.max(FEWEST, order.length / 3)) return null;
  const last = looks[good[good.length - 1]].dots;
  if (!good.some((cell) => looks[cell].dots.some((value, i) => Math.abs(value - last[i]) > 12))) return null;
  let shown = good[0];
  return order.map((cell) => { if (!looks[cell].flat) shown = cell; return shown; });
}

/** 平均一秒幾格；中途暫停過的空檔不算。 */
export function paceOf(times: readonly number[]): number {
  let span = 0;
  for (let i = 1; i < times.length; i++) span += Math.min(250, times[i] - times[i - 1]);
  return span > 0 ? (times.length - 1) / span * 1000 : 0;
}

function lookAt(data: Uint8ClampedArray, stride: number, x: number, y: number, size: number): Look {
  const dots = new Uint8Array(size * size);
  let low = 255, high = 0;
  for (let i = 0; i < dots.length; i++) {
    const at = ((y + Math.floor(i / size)) * stride + x + i % size) * 4, value = (data[at] + data[at + 1] + data[at + 2]) / 3;
    dots[i] = value;
    low = Math.min(low, value); high = Math.max(high, value);
  }
  return { flat: high - low < 14, dots };
}

/**
 * 像素畫面用無損的反而小很多：同一張大圖裡，前後幾格幾乎一模一樣。
 * 3D 遊戲這種平滑的畫面才用有損的。
 */
async function encode(canvas: HTMLCanvasElement, exact: boolean, quality: number): Promise<{ type: string; bytes: ArrayBuffer } | null> {
  const make = (type: string, q: number) => new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, type, q); });
  let best = exact ? await make('image/webp', 1) : null;
  if (!best || best.size > HEAVY) {
    const webp = await make('image/webp', quality);
    // 不會存 webp 的瀏覽器會給很大的 png，改用 jpeg。
    const small = webp?.type === 'image/webp' ? webp : await make('image/jpeg', quality);
    if (small && (!best || small.size < best.size)) best = small;
  }
  return best && { type: best.type, bytes: await best.arrayBuffer() };
}

export class PhotoCamera {
  /** 洗出來的那一張。 */
  private readonly photo = document.createElement('canvas');
  private readonly sheet = document.createElement('canvas');
  private readonly probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  private filled = false;
  /** 照片上是遊戲原本的像素，沒有縮小過。 */
  private exact = false;
  /** 一格多大；exact 的意思同上。 */
  private cell = { w: 0, h: 0, aspect: 0, exact: false };
  private readonly times: number[] = [];
  /** 一共記過幾格。 */
  private count = 0;
  /** 記一格要花幾毫秒（平均）；很慢的裝置就少記幾格，玩遊戲比較重要。 */
  private cost = 0;
  private rest = 0;

  reset(): void { this.filled = false; this.count = this.cost = this.rest = 0; }

  /** 玩完了：大圖很佔記憶體，先還給手機。 */
  release(): void { this.sheet.width = this.sheet.height = this.cell.w = this.count = 0; }

  /** 每隔幾秒：確定有拍到東西的一張。離開前剛好一片黑時就用它。 @returns 有沒有拍到 */
  take({ canvas: source, aspect }: EmulatorScreen): boolean {
    const { probe } = this;
    probe.canvas.width = probe.canvas.height = 8;
    probe.drawImage(source, 0, 0, 8, 8);
    // 全黑、全白的過場畫面不拍，留著上一張。
    if (lookAt(probe.getImageData(0, 0, 8, 8).data, 8, 0, 0, 8).flat) return false;
    this.print(source, 0, 0, source.width, source.height, aspect, source.id === 'screen');
    return true;
  }

  /**
   * 每 0.1 秒記一格。
   * @param again 疊在剛剛那一格上：更新率比遊戲高的螢幕上，WebGL 的畫布有一半的時間是空的
   */
  film({ canvas: source, aspect }: EmulatorScreen, now: number, again = false): void {
    if (again ? !this.count : now < this.rest) return;
    const exact = source.id === 'screen' && source.width <= NATIVE, w = exact ? source.width : Math.min(REDUCED, source.width), h = Math.round(source.height * w / source.width);
    if (w !== this.cell.w || h !== this.cell.h || Math.abs(aspect - this.cell.aspect) > 0.01) {
      // 換了解析度就從頭記。
      this.cell = { w, h, aspect, exact };
      this.sheet.width = w * COLUMNS;
      this.sheet.height = h * CELLS / COLUMNS;
      this.count = 0;
    }
    const started = performance.now(), at = again ? (this.count - 1) % CELLS : this.count++ % CELLS, c = this.sheet.getContext('2d')!, [x, y] = this.at(at);
    c.imageSmoothingEnabled = w !== source.width;
    if (!again) { c.clearRect(x, y, w, h); this.times[at] = now; }
    c.drawImage(source, x, y, w, h);
    this.cost = this.cost * 0.9 + (performance.now() - started) * 0.1;
    this.rest = now + this.cost * 50 - 8;
  }

  /** 第幾格在大圖上的位置。 */
  private at(cell: number): [number, number] { return [cell % COLUMNS * this.cell.w, Math.floor(cell / COLUMNS) * this.cell.h]; }

  private print(source: HTMLCanvasElement, x: number, y: number, w: number, h: number, aspect: number, exact: boolean): void {
    const { photo } = this, { width, height, crisp } = printSize(h, aspect);
    if (photo.width !== width || photo.height !== height) { photo.width = width; photo.height = height; }
    const c = photo.getContext('2d')!;
    c.imageSmoothingEnabled = !crisp;
    c.imageSmoothingQuality = 'high';
    c.drawImage(source, x, y, w, h, 0, 0, width, height);
    this.filled = true;
    this.exact = exact && crisp;
  }

  /** 每一格的樣子；直接取點、不平均，隔壁格的顏色才不會混進來。 */
  private inspect(): Look[] {
    const { probe, sheet } = this, width = COLUMNS * DOTS, height = CELLS / COLUMNS * DOTS;
    probe.canvas.width = width;
    probe.canvas.height = height;
    probe.imageSmoothingEnabled = false;
    probe.drawImage(sheet, 0, 0, width, height);
    const { data } = probe.getImageData(0, 0, width, height);
    return Array.from({ length: CELLS }, (_, i) => lookAt(data, width, i % COLUMNS * DOTS, Math.floor(i / COLUMNS) * DOTS, DOTS));
  }

  /** 照時間排好的大圖。 */
  private bind(plan: readonly number[]): HTMLCanvasElement {
    const { cell: { w, h }, sheet } = this, canvas = document.createElement('canvas');
    canvas.width = w * COLUMNS;
    canvas.height = h * Math.ceil(plan.length / COLUMNS);
    const c = canvas.getContext('2d')!;
    plan.forEach((cell, i) => c.drawImage(sheet, ...this.at(cell), w, h, ...this.at(i), w, h));
    return canvas;
  }

  /** 洗照片：要用的畫面當下就先留好，之後再開始玩別款也不會混在一起。 */
  async develop(): Promise<Shot | null> {
    const { count, cell: { w, h, aspect, exact } } = this, order = Array.from({ length: Math.min(count, CELLS) }, (_, i) => (count - Math.min(count, CELLS) + i) % CELLS);
    const looks = order.length ? this.inspect() : [], last = order.filter((cell) => !looks[cell].flat).pop(), plan = arrange(looks, order), fps = paceOf(order.map((cell) => this.times[cell]));
    // 動態的最後一格就是照片，動完停下來才會是同一張。
    if (last !== undefined) this.print(this.sheet, ...this.at(last), w, h, aspect, exact);
    if (!this.filled) return null;
    const [picture, strip] = await Promise.all([encode(this.photo, this.exact, 0.86), plan && fps >= SLOWEST ? encode(this.bind(plan), exact, 0.7) : null]);
    return picture && { ...picture, ...(strip ? { reel: { ...strip, columns: COLUMNS, frames: order.length, fps, aspect } } : {}) };
  }
}
