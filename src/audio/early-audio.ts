/**
 * 在點遊戲的當下就先開好音效輸出，給自己開音效的核心用（N64、EmulatorJS）。
 *
 * 這些核心要到載入完才開。那時離點擊已經好幾秒，iPhone 的 Safari 不讓它出聲，要再點一下螢幕才行。
 * 點擊當下開的不受影響。其他主機用網站自己的那一個，本來就在點擊時開始。
 */
import type { SystemKey } from '../app/types';

let ready: AudioContext | null = null;


export const opensOwnAudio = (system: SystemKey): boolean => system === 'n64' || system === 'genesis';


/** 要在點擊的處理程式裡直接呼叫，前面不能有 await。已經準備好的會沿用。 */
export function prepareAudio(): void {
  try {
    if (!ready || ready.state === 'closed') ready = new AudioContext();
    if (ready.state !== 'running') void ready.resume().catch(() => { /* 不是點擊時呼叫的：等下一次點擊。 */ });
  } catch {
    ready = null; // 開不了就照舊由核心自己開。
  }
}


/** 交給核心；之後由拿走的人用 closeAudio 關。 */
export function takeAudio(): AudioContext | undefined {
  const context = ready?.state === 'closed' ? null : ready;
  ready = null;
  return context ?? undefined;
}


/** 沒有用到：取消下載、載入失敗，或這款遊戲用不到。 */
export function dropAudio(): void {
  closeAudio(takeAudio());
}


/** 核心可能已經自己關過。 */
export function closeAudio(context?: AudioContext): void {
  if (context && context.state !== 'closed') void context.close().catch(() => { /* 核心剛好也在關。 */ });
}
