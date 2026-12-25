/**
 * 手機的返回鍵（手勢）和瀏覽器的上一頁：一次只退一層，不會一按就離開網站。
 *
 * 做法：只要不在首頁，就在瀏覽紀錄最上面多放一筆同樣的網址。按返回時被拿掉的是這一筆，
 * 網頁不會換掉，再由這裡決定要取消下載、收起選單、詢問要不要離開遊戲，或是回到上一層。
 */
import { isIOSDevice } from '../ui/responsive';

export interface BackLayer {
  isOpen(): boolean;
  goBack(): unknown;
}

const STEP = 'h5emu-step';

let layers: BackLayer[] = [];
let enabled = false;
/** 自己拿掉多放的那一筆時，瀏覽器也會通知一次；這個時間以前的通知不是玩家按的。 */
let removingUntil = 0;

const onStep = (): boolean => (history.state as { kind?: string } | null)?.kind === STEP;
const topLayer = (): BackLayer | undefined => layers.find((layer) => layer.isOpen());

/** @param order 疊在最上面的排最前面 */
export function setupBackButton(order: BackLayer[]): void {
  // iPhone 沒有上一頁時，從邊緣滑動本來就沒有作用；多放一筆反而會讓玩到一半的滑動跳出問題。
  enabled = history.length > 1 || !isIOSDevice();
  if (!enabled) return;
  layers = order;
  // 玩到一半重新整理，會停在上次多放的那一筆：當成普通的一筆，現在是首頁。
  if (onStep()) history.replaceState(null, '');
  window.addEventListener('popstate', () => {
    const own = performance.now() < removingUntil;
    removingUntil = 0;
    // 站在多放的那一筆上，代表按的是「下一頁」。
    if (!own && !onStep()) void Promise.resolve(topLayer()?.goBack()).finally(syncBackButton);
    syncBackButton();
  });
}

/** 畫面換了一層就呼叫：不在首頁時多放一筆，回到首頁就拿掉。 */
export function syncBackButton(): void {
  if (!enabled || performance.now() < removingUntil) return;
  const needed = topLayer() !== undefined;
  if (needed && !onStep()) {
    history.pushState({ kind: STEP }, '');
  } else if (!needed && onStep()) {
    removingUntil = performance.now() + 1000;
    history.back();
  }
}
