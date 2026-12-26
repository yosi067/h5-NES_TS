/**
 * 離開時自動存檔與「繼續上次進度」提示。
 */
import { gamePicture } from '../features/game-picture';
import { formatSaveTime, getSaveTime, recordSaveTime } from '../features/save-meta';
import { keepPicture, savedPicture } from '../features/save-pictures';
import { readBinaryState, writeBinaryState } from '../storage/binary-state-store';
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { getSafeStorage } from '../app/storage';
import { getActiveBackend } from '../backends/registry';
import { getSaveKey } from './save-keys';
import { showToast } from '../ui/dialogs';

// ---- 自動存檔與續玩（一律開啟，不需設定） ----

function getAutoSaveKey(): string {
  return getSaveKey('auto');
}


/** 同步擷取目前狀態（必須在核心被拆掉之前呼叫）。 */
function captureAutoSave(): Uint8Array | null {
  try {
    return getActiveBackend().captureSnapshot();
  } catch (error) {
    console.warn('[自動存檔] 擷取失敗:', error);
  }
  return null;
}


/** 自動存檔只寫 IndexedDB，不占用 localStorage 配額（避免擠掉電池存檔）。 */
export function autosaveNow(): Promise<void> {
  if (!runtime.gameSessionActive || runtime.gameLoadAbortController || online.borrowed) return Promise.resolve();
  const key = getAutoSaveKey();
  const data = captureAutoSave();
  if (!data || data.length === 0) return Promise.resolve();
  // 畫面也要現在就拿：接下來遊戲可能馬上被收掉。
  const picture = gamePicture();
  return writeBinaryState(key, data)
    .then(() => {
      const at = Date.now();
      recordSaveTime(getSafeStorage(), key, at);
      void keepPicture(key, at, picture);
    })
    .catch((error) => console.warn('[自動存檔] 寫入失敗:', error));
}


async function restoreAutoSave(): Promise<boolean> {
  let data: Uint8Array | null = null;
  try {
    data = await readBinaryState(getAutoSaveKey());
  } catch {
    data = null;
  }
  if (!data || data.length === 0) return false;
  try {
    const ok = getActiveBackend().restoreSnapshot(data);
    if (ok) online.resync?.();
    return ok;
  } catch (error) {
    console.warn('[自動存檔] 讀取失敗:', error);
  }
  return false;
}


let resumeBanner: HTMLElement | null = null;


export function hideResumeBanner(): void {
  resumeBanner?.remove();
  resumeBanner = null;
}


export async function offerAutoSaveResume(): Promise<void> {
  hideResumeBanner();
  if (!getActiveBackend().supportsSaveStates || online.borrowed) return;
  const key = getAutoSaveKey();
  let exists = false;
  try {
    exists = Boolean((await readBinaryState(key))?.length);
  } catch {
    exists = false;
  }
  const savedAt = getSaveTime(getSafeStorage(), key);
  const picture = exists ? await savedPicture(key, savedAt) : null;
  if (!exists || !runtime.gameSessionActive || getAutoSaveKey() !== key) return;

  const banner = document.createElement('div');
  banner.className = 'resume-banner';
  banner.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = savedAt ? `上次玩到 ${formatSaveTime(savedAt)}` : '有上次的進度';
  if (picture) {
    // 有當時的畫面就放在最左邊，時間換到第二行，整條才不會變長。
    banner.classList.add('has-picture');
    const image = document.createElement('img');
    image.src = picture;
    image.alt = '';
    image.draggable = false;
    banner.append(image);
    if (savedAt) text.replaceChildren('上次玩到', document.createElement('br'), formatSaveTime(savedAt));
  }
  const resume = document.createElement('button');
  resume.type = 'button';
  resume.className = 'resume-banner-go';
  resume.textContent = '繼續上次進度';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'resume-banner-close';
  close.setAttribute('aria-label', '不用了');
  close.textContent = '✕';
  banner.append(text, resume, close);
  document.body.appendChild(banner);
  resumeBanner = banner;

  const timer = window.setTimeout(() => { if (resumeBanner === banner) hideResumeBanner(); }, 12_000);
  close.addEventListener('click', () => {
    window.clearTimeout(timer);
    hideResumeBanner();
  });
  resume.addEventListener('click', () => {
    window.clearTimeout(timer);
    hideResumeBanner();
    void restoreAutoSave().then((ok) => showToast(ok ? '✅ 已回到上次進度' : '❌ 上次進度無法讀取'));
  });
}
