/**
 * 找出目前模擬核心正在畫的畫布，交給 3D 電視使用。
 *
 * - 自製核心、FBNeo：頁面上的 2D 畫布
 * - N64：頁面上的 WebGL 畫布
 * - EmulatorJS（SFC / MD / 部分 FC）：iframe 裡的 WebGL 畫布
 *
 * WebGL 畫布的內容只在「畫完的那一刻」有效，擷取方式見 FrameSource。
 */
import { parseAspectRatio } from '../ui/stage-fit';

export interface EmulatorScreen {
  canvas: HTMLCanvasElement;
  aspect: number;
  /** 畫布所在的視窗；iframe 核心要用它的 requestAnimationFrame 才能同步。 */
  view: Window;
}

export function findEmulatorScreen(): EmulatorScreen | null {
  const frame = document.getElementById('snes9x-screen');
  if (frame instanceof HTMLIFrameElement) {
    try {
      const canvas = frame.contentDocument?.querySelector('canvas');
      if (canvas && frame.contentWindow && canvas.width > 1) {
        return { canvas: canvas as HTMLCanvasElement, aspect: parseAspectRatio(frame.style.aspectRatio) ?? 4 / 3, view: frame.contentWindow };
      }
    } catch {
      // 讀不到 iframe 時由呼叫端改用掌機模式。
    }
    return null;
  }
  for (const id of ['canvas', 'screen']) {
    const canvas = document.getElementById(id);
    if (canvas instanceof HTMLCanvasElement && canvas.width > 1) {
      return { canvas, aspect: parseAspectRatio(canvas.style.aspectRatio) ?? canvas.width / canvas.height, view: window };
    }
  }
  return null;
}

/**
 * 模擬器每畫好一張新畫面就通知一次。
 *
 * WebGL 畫布送出畫面後內容就清空，螢幕更新率高於遊戲時（例如 120Hz 對 60fps）
 * 自己定時去讀會有一半以上讀到全黑，電視就會閃。所以改在核心畫完的當下
 * （同一段程式結束、瀏覽器送出畫面之前）立刻擷取。
 */
export class FrameSource {
  private attached = false;
  private queued = false;
  /** 2D 畫布的內容會一直保留，隨時可讀。 */
  private keeps: boolean;
  private readonly undo: Array<() => void> = [];
  private readonly probe: CanvasRenderingContext2D;

  constructor(readonly canvas: HTMLCanvasElement, private readonly onFrame: () => void) {
    this.keeps = canvas.id === 'screen' || canvas.id === 'lobby-crt-screen';
    const small = document.createElement('canvas');
    small.width = small.height = 4;
    this.probe = small.getContext('2d', { willReadFrequently: true })!;
  }

  /** 每幀呼叫一次。 */
  poll(): void {
    if (this.keeps) { this.onFrame(); return; }
    // 確定核心已建好繪圖環境前，絕不能先呼叫 getContext（會搶先建立）；讀得到內容才接上。
    if (this.attached || !this.hasPicture()) return;
    this.attach();
    this.onFrame();
  }

  private hasPicture(): boolean {
    this.probe.clearRect(0, 0, 4, 4);
    this.probe.drawImage(this.canvas, 0, 0, 4, 4);
    return this.probe.getImageData(0, 0, 4, 4).data.some((value) => value > 0);
  }

  private attach(): void {
    this.attached = true;
    const gl = (this.canvas.getContext('webgl2') ?? this.canvas.getContext('webgl')) as WebGL2RenderingContext | null;
    if (!gl) { this.keeps = true; return; }
    const target = gl as unknown as Record<string, unknown>;
    // 核心常先畫到離屏緩衝區；只有真的畫到畫布本身才算新畫面。
    let onScreen = gl.getParameter(gl.FRAMEBUFFER_BINDING) === null;
    const bind = gl.bindFramebuffer;
    gl.bindFramebuffer = (where, framebuffer) => {
      if (where !== gl.READ_FRAMEBUFFER) onScreen = !framebuffer;
      bind.call(gl, where, framebuffer);
    };
    this.undo.push(() => { delete target.bindFramebuffer; });
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'blitFramebuffer']) {
      const original = target[name];
      if (typeof original !== 'function') continue;
      target[name] = (...args: unknown[]) => {
        if (onScreen && !this.queued) {
          this.queued = true;
          queueMicrotask(() => { this.queued = false; if (this.undo.length) this.onFrame(); });
        }
        return original.apply(gl, args);
      };
      this.undo.push(() => { delete target[name]; });
    }
  }

  dispose(): void {
    for (const restore of this.undo.splice(0)) restore();
  }
}

/** 核心正在等使用者點一下才能出聲（Safari 常見），3D 模式點不到它。 */
export function emulatorNeedsTap(): boolean {
  const frame = document.getElementById('snes9x-screen');
  if (!(frame instanceof HTMLIFrameElement)) return false;
  try {
    const popup = frame.contentDocument?.querySelector<HTMLElement>('.ejs_popup_container');
    return Boolean(popup && popup.offsetParent !== null && popup.querySelector('button'));
  } catch {
    return false;
  }
}

/**
 * 排在模擬器之後執行的每幀回呼。
 * 每次都等目前這一幀的所有回呼跑完才重新登記，因此永遠是同一幀裡的最後一個。
 */
export class FrameClock {
  private running = false;
  private view: Window = window;
  private handle = 0;
  private watchdog = 0;
  private last = 0;
  private readonly channel = new MessageChannel();

  constructor(private readonly tick: (now: number) => void) {
    this.channel.port1.onmessage = () => this.request();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.request();
    // iframe 被移除後它的 rAF 不會再觸發；偵測到停擺就換回主視窗。
    this.watchdog = window.setInterval(() => {
      if (document.hidden || performance.now() - this.last < 400) return;
      this.view = window;
      this.request();
    }, 400);
  }

  stop(): void {
    this.running = false;
    window.clearInterval(this.watchdog);
    try { this.view.cancelAnimationFrame(this.handle); } catch { /* iframe 已移除 */ }
  }

  /** 不再使用：訊息通道開著的話，瀏覽器會一直留著它和它背後的整間房間。 */
  dispose(): void { this.stop(); this.channel.port1.close(); }

  follow(view: Window): void {
    if (this.view === view) return;
    try { this.view.cancelAnimationFrame(this.handle); } catch { /* iframe 已移除 */ }
    this.view = view;
    if (this.running) this.request();
  }

  private request(): void {
    if (!this.running) return;
    try {
      this.view.cancelAnimationFrame(this.handle);
      this.handle = this.view.requestAnimationFrame(() => {
        if (!this.running) return;
        this.last = performance.now();
        this.channel.port2.postMessage(0);
        this.tick(this.last);
      });
    } catch {
      this.view = window;
    }
  }
}
