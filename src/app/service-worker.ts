/**
 * 正式版的離線支援註冊。
 */

/** 打開網頁、該載的都載完之後，才請它清理舊檔案。 */
const TIDY_DELAY_MS = 15_000;

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  const register = () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL })
      .then(tidyLater)
      .catch((error) => console.warn('[離線] Service Worker 註冊失敗:', error));
  };
  // 輸入通關碼或模擬核心啟動得比較久時，走到這裡 load 已經過了。
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/** 網站改版後，換上新的 public/sw.js，再請它清掉這一版用不到的舊副本。 */
function tidyLater(registration: ServiceWorkerRegistration): void {
  // 第一次來，還沒有舊檔案。
  if (!navigator.serviceWorker.controller) return;
  // 瀏覽器自己要過一陣子才會檢查。
  registration.update().catch(() => undefined);
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
  if (!entry?.startsWith(registration.scope)) return;
  window.setTimeout(() => {
    registration.active?.postMessage({ type: 'tidy', entry: entry.slice(registration.scope.length) });
  }, TIDY_DELAY_MS);
}
