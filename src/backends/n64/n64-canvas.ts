/**
 * N64 的 WebGL 畫布切換與尺寸鎖定。
 */
import { type N64PerformanceProfile } from '../../n64/performance';
import { runtime } from '../../app/runtime';
import { waitForNextFrame } from '../../app/async';

interface N64GraphicsCapability {
  supported: boolean;
  message: string;
  renderer?: string;
}


/**
 * 用完的 3D 畫面馬上交還。手機的瀏覽器同時只能有 8 個，等它自己清掉太慢：
 * 開過幾款之後就會滿，再開就把別的收走。
 */
function releaseGraphics(gl: WebGL2RenderingContext | null): void {
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
}


/** 可以用的話，檢查過一次就好。 */
let capability: N64GraphicsCapability | null = null;


// N64 的 Mupen64Plus/Rice 後端需要瀏覽器提供 WebGL2，也就是 WebGL ES 3 等級的 context。
export function getN64GraphicsCapability(): N64GraphicsCapability {
  if (capability) return capability;
  if (typeof WebGL2RenderingContext === 'undefined') {
    return { supported: false, message: '這個瀏覽器沒有提供 WebGL2 API。' };
  }

  const testCanvas = document.createElement('canvas');
  const gl = testCanvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) {
    return { supported: false, message: '瀏覽器無法建立 WebGL2 context，常見原因是硬體加速關閉或顯示卡/驅動被瀏覽器封鎖。' };
  }

  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = debugInfo
    ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
    : String(gl.getParameter(gl.RENDERER));
  releaseGraphics(gl);
  capability = { supported: true, message: 'WebGL2 可用', renderer };
  return capability;
}


export function drawN64GraphicsError(message: string): void {
  if (!runtime.canvas) return;

  runtime.canvas.id = 'screen';
  runtime.canvas.width = 320;
  runtime.canvas.height = 240;
  runtime.canvas.style.aspectRatio = '4 / 3';

  const errorContext = runtime.canvas.getContext('2d');
  if (!errorContext) return;

  errorContext.fillStyle = '#20202a';
  errorContext.fillRect(0, 0, runtime.canvas.width, runtime.canvas.height);
  errorContext.fillStyle = '#f2e9d8';
  errorContext.font = 'bold 18px sans-serif';
  errorContext.fillText('N64 圖形初始化失敗', 24, 62);
  errorContext.font = '13px sans-serif';
  const lines = [
    message,
    '請使用新版 Chrome/Edge，並確認硬體加速已開啟。',
    'chrome://gpu 可檢查 WebGL2 是否為 Hardware accelerated。',
  ];
  lines.forEach((line, index) => errorContext.fillText(line, 24, 102 + index * 26));
}


export function activateN64Canvas(profile: N64PerformanceProfile): HTMLCanvasElement {
  if (!runtime.wasmCanvas) {
    throw new Error('找不到可替換的 2D 畫布');
  }

  document.body.classList.add('n64-mode', 'n64-initializing');
  const n64Canvas = document.createElement('canvas');
  n64Canvas.id = 'canvas';
  n64Canvas.width = profile.width;
  n64Canvas.height = profile.height;
  n64Canvas.style.setProperty('--n64-render-width', `${profile.width}px`);
  n64Canvas.style.aspectRatio = '4 / 3';
  n64Canvas.style.width = '100%';
  n64Canvas.style.height = 'auto';
  runtime.wasmCanvas.replaceWith(n64Canvas);

  runtime.canvas = n64Canvas;
  runtime.ctx = null;
  runtime.imageData = null;
  return n64Canvas;
}


export async function settleN64CanvasLayout(n64Canvas: HTMLCanvasElement): Promise<void> {
  await waitForNextFrame();
  await waitForNextFrame();
  n64Canvas.getBoundingClientRect();
}


export function lockN64RenderSize(
  n64Canvas: HTMLCanvasElement,
  profile: N64PerformanceProfile,
): void {
  n64Canvas.width = profile.width;
  n64Canvas.height = profile.height;
  // 核心之後拿到的就是這裡建的 context。一定要不透明，否則半透明的地方會透出網頁的底色。
  const gl = n64Canvas.getContext('webgl2', { alpha: false, antialias: true });
  gl?.viewport(0, 0, profile.width, profile.height);
}


/** 放得再大也只畫到這麼寬；再上去看不出差別，只是讓顯示卡多做工。 */
const MAX_RENDER_WIDTH = 1440;

/**
 * 電腦改了視窗大小（例如按全螢幕）之後，請核心用正確的大小重畫。
 *
 * 核心在視窗改變的當下就量畫面大小，那時外框還沒重新排好，量到的是舊的。如果剛好和它記得的一樣，
 * 它會換掉畫布卻不更新畫面，遊戲就只畫在左下角。所以等排好了再請它量一次。
 * @param missed 啟動途中視窗已經變過，一開始就要請它量一次
 * @returns 遊戲結束時呼叫，不再注意視窗大小
 */
export function followStageSize(n64Canvas: HTMLCanvasElement, missed: boolean): () => void {
  let timer = 0, telling = false;
  const tell = (width: number, height: number): void => {
    const { style } = n64Canvas, before = style.cssText;
    style.setProperty('width', `${width}px`, 'important');
    style.setProperty('height', `${height}px`, 'important');
    window.dispatchEvent(new Event('resize'));
    style.cssText = before;
  };
  const settled = (): void => {
    const { width, height } = n64Canvas.getBoundingClientRect();
    if (!width || !height || !document.body.classList.contains('desktop-ui')) return;
    const scale = Math.min(1, MAX_RENDER_WIDTH / width);
    telling = true;
    // 大小和它記得的一樣時它不會更新，先報一個差一點的。
    tell(Math.round(width * scale) - 4, Math.round(height * scale) - 3);
    tell(Math.round(width * scale), Math.round(height * scale));
    telling = false;
  };
  const later = (): void => {
    if (telling) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(settled, 80);
  };
  window.addEventListener('resize', later);
  document.addEventListener('fullscreenchange', later);
  if (missed) later();
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('resize', later);
    document.removeEventListener('fullscreenchange', later);
  };
}


export function restoreWasmCanvas(): void {
  document.body.classList.remove('n64-initializing');
  if (!runtime.wasmCanvas || runtime.canvas === runtime.wasmCanvas) return;

  releaseGraphics(runtime.canvas?.getContext('webgl2') ?? null);
  runtime.canvas?.replaceWith(runtime.wasmCanvas);
  runtime.canvas = runtime.wasmCanvas;
  runtime.canvas.id = 'screen';
  runtime.ctx = runtime.canvas.getContext('2d');
  if (runtime.ctx) runtime.ctx.imageSmoothingEnabled = false;
  runtime.imageData = null;
}
