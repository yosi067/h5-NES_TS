/**
 * 快轉與倒帶（自製核心與街機的快照環形緩衝）。
 */
import { RewindBuffer } from './rewind';
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { featureSettings, featureState } from '../app/preferences';
import { clearAudioQueue } from '../audio/audio-output';
import { isFbNeoActive, isNativeCoreActive } from '../backends/active';
import { getActiveBackend } from '../backends/registry';
import { fbneoCore } from '../backends/fbneo/fbneo-backend';
import { restoreRewindSnapshot } from '../backends/native/native-core';
import { refreshToolsPanels } from './player-features';
import { showToast } from '../ui/dialogs';

// ===== 玩家功能：快轉、倒帶、自動存檔、存檔備份 =====
// 未使用時，模擬迴圈、存檔格式與按鍵配置都維持原樣。

let fastForwardHeld = false;

/** 手機／選單切換的快轉倍率；1 表示關閉。 */
export let fastForwardLevel: 1 | 2 | 4 = 1;

export let rewindHeld = false;

/**
 * 倒帶快照隔幾個畫面拍一份，倒帶時隔幾個畫面退回一份。
 * 自製核心一份只有幾十 KB、0.1 毫秒，拍得密，倒起來就順；街機一份要 1～3 毫秒，拍得疏一點。
 */
const NATIVE_REWIND = { interval: 10, stepTicks: 3 };
const ARCADE_REWIND = { interval: 20, stepTicks: 5 };

const REWIND_SECONDS = 20;

const MEGABYTE = 1024 * 1024;

/** 手機拍一份超過這麼多毫秒就不拍了：玩得順比能倒帶重要。 */
const SLOW_CAPTURE_MS = 5;

let rewindPace = NATIVE_REWIND;

let rewindBuffer = createRewindBuffer();

let captureMs = 0;

let captureTooSlow = false;

let rewindStepCountdown = 0;

let rewindAudioCleared = false;

/** 這一次按住已經倒回幾個畫面。 */
let rewoundFrames = 0;


function createRewindBuffer(): RewindBuffer<Uint8Array> {
  const memoryBudget = (document.body.classList.contains('desktop-ui') ? 32 : 12) * MEGABYTE;
  return new RewindBuffer({ captureInterval: rewindPace.interval, maxSeconds: REWIND_SECONDS, memoryBudget });
}


export function getSpeedMultiplier(): number {
  // 一起玩的時候，兩邊要跑一樣快。
  if (rewindHeld || online.gate) return 1;
  if (fastForwardLevel > 1) return fastForwardLevel;
  return fastForwardHeld ? featureState.fastForwardSpeed : 1;
}


/** 每跑一個畫面呼叫一次；時候到了就拍一份倒帶快照。 */
function captureRewind(take: () => Uint8Array): void {
  if (captureTooSlow || online.gate || !runtime.gameSessionActive || !rewindBuffer.tick()) return;
  const started = performance.now();
  try {
    rewindBuffer.push(take());
  } catch (error) {
    console.warn('[倒帶] 拍快照失敗:', error);
    return;
  }
  if (document.body.classList.contains('desktop-ui')) return;
  captureMs += (performance.now() - started - captureMs) / 8;
  if (captureMs > SLOW_CAPTURE_MS) {
    captureTooSlow = true;
    rewindBuffer.clear();
  }
}


/** 倒回一步；回傳 true 代表這個時間片不執行模擬。 */
function stepRewind(restore: (snapshot: Uint8Array) => void): boolean {
  if (!rewindAudioCleared) {
    clearAudioQueue();
    rewindAudioCleared = true;
  }
  if (--rewindStepCountdown > 0) return true;
  rewindStepCountdown = rewindPace.stepTicks;
  // 剩最後一份時會一直還原同一份，畫面停在最前面。
  if (rewindBuffer.length > 1) rewoundFrames += rewindPace.interval;
  const snapshot = rewindBuffer.pop();
  if (!snapshot) return true;
  try {
    restore(snapshot);
  } catch (error) {
    console.warn('[倒帶] 還原快照失敗:', error);
  }
  updateSpeedIndicator();
  return true;
}


export function nativeRewindBlockedReason(): string | null {
  if (!isNativeCoreActive()) return '這款遊戲不支援倒帶';
  if (runtime.textOverlay) return '中文化遊戲不支援倒帶';
  return null;
}


export function captureNativeRewind(): void {
  const core = runtime.nes;
  if (core && !nativeRewindBlockedReason()) captureRewind(() => core.exportRewindState());
}


/** 倒帶中回傳 true，代表這個時間片不執行模擬。 */
export function stepNativeRewind(): boolean {
  return runtime.nes !== null && !nativeRewindBlockedReason() && stepRewind(restoreRewindSnapshot);
}


/** 快轉時多跑的幀（只丟棄聲音）；回傳實際多跑了幾幀。 */
export function runFastForwardNativeFrames(coreType: string): number {
  let extraFrames = 0;
  for (let extra = getSpeedMultiplier() - 1; extra > 0 && runtime.nes; extra--) {
    runtime.nes.frame();
    extraFrames++;
    if (coreType === 'nes' && runtime.activeGamePresentation) runtime.activeGamePresentationFrame++;
    runtime.nes.consumeAudioSamples();
    captureNativeRewind();
  }
  return extraFrames;
}


export function captureFbNeoRewind(): void {
  const core = fbneoCore;
  if (core) captureRewind(() => core.saveState());
}


export function stepFbNeoRewind(): boolean {
  const core = fbneoCore;
  return core !== null && stepRewind((snapshot) => {
    core.loadState(snapshot);
    core.consumeAudioSamples();
  });
}


function rewindUnavailableReason(): string | null {
  if (!runtime.gameSessionActive) return '請先開始遊戲';
  if (online.gate) return '和朋友一起的時候不能倒帶';
  if (captureTooSlow) return '這台裝置跑這款遊戲比較吃力，不提供倒帶';
  return getActiveBackend().rewindBlockedReason();
}


export function canRewind(): boolean {
  return rewindUnavailableReason() === null;
}


/** 倒帶時寫出倒回多少，才知道什麼時候該放手。 */
function rewindText(): string {
  const seconds = Math.round(rewoundFrames / 60);
  if (rewindBuffer.length <= 1) return seconds ? `⏪ 倒回 ${seconds} 秒（最前面了）` : '⏪ 還沒有可以倒回的畫面';
  return seconds ? `⏪ 倒回 ${seconds} 秒` : '⏪ 倒帶中';
}


let speedIndicator: HTMLElement | null = null;


function updateSpeedIndicator(): void {
  if (!speedIndicator) {
    speedIndicator = document.createElement('div');
    speedIndicator.className = 'speed-indicator';
    speedIndicator.setAttribute('aria-live', 'polite');
    document.body.appendChild(speedIndicator);
  }
  const multiplier = getSpeedMultiplier();
  const text = rewindHeld ? rewindText() : multiplier > 1 ? `⏩ ${multiplier}×` : '';
  if (speedIndicator.textContent !== text) speedIndicator.textContent = text;
  speedIndicator.hidden = !text;
}


export function canFastForward(): boolean {
  return runtime.gameSessionActive && !online.gate && getActiveBackend().supportsFastForward;
}


export function syncFastForwardBackend(): void {
  getActiveBackend().applySpeed(getSpeedMultiplier());
  updateSpeedIndicator();
}


export function setFastForwardHeld(active: boolean): void {
  if (fastForwardHeld === active) return;
  if (active && !canFastForward()) return;
  fastForwardHeld = active;
  syncFastForwardBackend();
}


export function setFastForwardLevel(level: 1 | 2 | 4): void {
  if (level > 1 && !canFastForward()) {
    showToast('這款遊戲不能快轉');
    return;
  }
  fastForwardLevel = level;
  if (level !== 1) featureSettings.update({ fastForwardSpeed: level });
  syncFastForwardBackend();
  refreshToolsPanels();
}


export function setRewindHeld(active: boolean): void {
  if (active === rewindHeld) return;
  if (active) {
    const reason = rewindUnavailableReason();
    if (reason) {
      showToast(reason);
      return;
    }
    rewindHeld = true;
    rewindStepCountdown = 0;
    rewindAudioCleared = false;
    rewoundFrames = 0;
  } else {
    rewindHeld = false;
    rewindAudioCleared = false;
  }
  syncFastForwardBackend();
}


export function resetSpeedControls(): void {
  fastForwardHeld = false;
  fastForwardLevel = 1;
  rewindHeld = false;
  rewindAudioCleared = false;
  rewindPace = isFbNeoActive() ? ARCADE_REWIND : NATIVE_REWIND;
  rewindBuffer = createRewindBuffer();
  captureMs = 0;
  captureTooSlow = false;
  updateSpeedIndicator();
}
