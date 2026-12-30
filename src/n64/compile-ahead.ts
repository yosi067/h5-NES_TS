import type { CompileReply, CompileRequest } from './compile-worker';

type Code = Uint8Array<ArrayBuffer>;
/** 回傳原來的 `bytes` 代表沒有先編好，讓核心照平常的方法編。 */
export type CompileAhead = (bytes: Code, tableSize: number) => Promise<WebAssembly.Module | Code>;

/**
 * Chrome 拿到新的程式，要到第一次執行時才在當下真的編譯，手機上一大段要二十幾毫秒，
 * 換到新的場景時畫面和聲音就會頓。編好的結果整個分頁共用，所以先在背景執行緒編好再交給核心。
 * 其他瀏覽器拿到的時候就在背景編了，不必多開一條。
 *
 * @param ended 這一局結束的訊號。
 */
export function createCompileAhead(ended: AbortSignal, userAgent = navigator.userAgent): CompileAhead | undefined {
  if (!/Chrome\//.test(userAgent)) return undefined;
  /** 已經交出去的，照順序回來。 */
  const waiting: { bytes: Code; done(result: WebAssembly.Module | Code): void }[] = [];
  let worker: Worker | null = null;
  const close = (): void => {
    worker?.terminate();
    worker = null;
    for (const { bytes, done } of waiting.splice(0)) done(bytes);
  };
  try {
    worker = new Worker(new URL('./compile-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<CompileReply>) => {
      const first = waiting.shift();
      first?.done(data ?? first.bytes);
    };
    worker.onerror = worker.onmessageerror = close;
  } catch {
    return undefined;
  }
  ended.addEventListener('abort', close, { once: true });
  return (bytes, tableSize) => new Promise((done) => {
    if (!worker) {
      done(bytes);
      return;
    }
    waiting.push({ bytes, done });
    worker.postMessage({ bytes, tableSize } satisfies CompileRequest);
  });
}
