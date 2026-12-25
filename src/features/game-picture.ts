/**
 * 目前遊戲畫面的小圖，給存檔格用。只讀畫布，不碰模擬器與存檔。
 *
 * 自製核心與街機的畫布隨時可以讀；SFC／MD 在 iframe 裡用 WebGL 畫，內容只在畫完的那一刻有效，
 * 所以遊戲停下來之前要先拍好，停著的時候就用那一張。
 */
import { runtime } from '../app/runtime';
import { findEmulatorScreen, type EmulatorScreen } from '../room3d/emulator-screen';

/** 小圖的長邊；遊戲本身比較小就照原本的大小，不放大也不糊掉。 */
const SMALL = 160, LARGE = 320;
/** 最多等這麼久；分頁在背景時畫面不會更新，不能讓遊戲一直停不下來。 */
const PATIENCE = 220;

/** 停下來那一刻的畫面。 */
let held: HTMLCanvasElement | null = null;

/** 小圖的尺寸；直式的街機遊戲以高度為準。 */
export function pictureSize(longest: number, aspect: number): { width: number; height: number } {
  const side = Math.min(LARGE, Math.max(SMALL, longest));
  return aspect >= 1 ? { width: side, height: Math.round(side / aspect) } : { width: Math.round(side * aspect), height: side };
}

type Look = 'empty' | 'flat' | 'fine';
let probe: CanvasRenderingContext2D | null = null;

/** 讀得到內容嗎？過場的全黑、全白算「flat」：先等等看有沒有更好的，真的沒有才用。 */
function look(source: HTMLCanvasElement): Look {
  if (!probe) {
    const small = document.createElement('canvas');
    small.width = small.height = 8;
    probe = small.getContext('2d', { willReadFrequently: true })!;
  }
  const c = probe;
  c.clearRect(0, 0, 8, 8);
  c.drawImage(source, 0, 0, 8, 8);
  const { data } = c.getImageData(0, 0, 8, 8);
  let low = 255, high = 0, seen = false;
  for (let i = 0; i < data.length; i += 4) {
    const value = (data[i] + data[i + 1] + data[i + 2]) / 3;
    low = Math.min(low, value); high = Math.max(high, value);
    if (data[i + 3]) seen = true;
  }
  return !seen ? 'empty' : high - low < 6 ? 'flat' : 'fine';
}

function copy({ canvas: source, aspect }: EmulatorScreen): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  Object.assign(canvas, pictureSize(Math.max(source.width, source.height), aspect));
  const c = canvas.getContext('2d')!;
  // 放大像素畫面要保持銳利，縮小時才平滑。
  c.imageSmoothingEnabled = source.width > canvas.width;
  c.imageSmoothingQuality = 'high';
  c.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** 內容隨時可讀的畫布。 */
const keeps = (screen: EmulatorScreen): boolean => screen.canvas.id === 'screen';

/** 等模擬器畫好下一張再拍。 */
function catchFrame(screen: EmulatorScreen): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    let plain: HTMLCanvasElement | null = null, done = false;
    const finish = (picture: HTMLCanvasElement | null): void => { if (done) return; done = true; window.clearTimeout(timer); channel.port1.close(); resolve(picture); };
    const timer = window.setTimeout(() => finish(plain), PATIENCE);
    // 先繞一圈再登記，才會排在模擬器這一幀的後面。
    const channel = new MessageChannel();
    const next = (): void => channel.port2.postMessage(0);
    channel.port1.onmessage = () => {
      if (done) return;
      try {
        screen.view.requestAnimationFrame(() => {
          if (done) return;
          try {
            const state = look(screen.canvas);
            if (state === 'fine') { finish(copy(screen)); return; }
            if (state === 'flat') plain ??= copy(screen);
          } catch { finish(null); return; }
          next();
        });
      } catch { finish(null); }
    };
    next();
  });
}

/** 遊戲要停下來了：先把畫面拍好。畫布隨時可讀或根本用不到時回傳 null。 */
export function holdPicture(): Promise<unknown> | null {
  held = null;
  if (runtime.activeBackend !== 'snes9x') return null;
  const screen = findEmulatorScreen();
  return screen ? catchFrame(screen).then((picture) => { held = picture; }) : null;
}

/** 存檔當下的畫面。能馬上拿到就不等（離開遊戲時畫布接著就會清掉）。 */
export function gamePicture(): HTMLCanvasElement | null | Promise<HTMLCanvasElement | null> {
  const screen = findEmulatorScreen();
  if (!screen || runtime.activeBackend === 'mupen64') return null;
  if (keeps(screen)) return look(screen.canvas) === 'empty' ? null : copy(screen);
  return runtime.isRunning ? catchFrame(screen) : held;
}
