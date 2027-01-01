/**
 * 一局遊戲的開始與結束（最近玩過、自動存檔、快轉狀態重設）。
 */
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { lobbyPrefs } from '../app/preferences';
import { mobileTools, offerRewindHint, refreshToolsPanels } from '../features/player-features';
import { startPlayClock, stopPlayClock } from '../features/play-time';
import { resetSpeedControls, syncFastForwardBackend } from '../features/speed';
import { heldNativeButtons } from '../input/native-input';
import { autosaveNow, hideResumeBanner, offerAutoSaveResume } from '../saves/autosave';
import { stopRecording } from '../tapes/recorder';
import { desktopStage } from '../ui/desktop-controls';
import { gameHold } from './auto-pause';

/** 每款遊戲成功開始執行後呼叫一次。 */
export function onGameStarted(): void {
  runtime.gameSessionActive = true;
  gameHold.reset();
  // 從選單載入另一款遊戲時選單還開著；新遊戲已經在跑了，收起來。
  desktopStage?.closeDrawer();
  resetSpeedControls();
  heldNativeButtons[0].clear();
  heldNativeButtons[1].clear();
  if (runtime.currentCatalogFile) lobbyPrefs.noteRecent(runtime.currentCatalogFile);
  startPlayClock();
  syncFastForwardBackend();
  refreshToolsPanels();
  void offerAutoSaveResume();
  offerRewindHint();
  online.onStart?.();
}


/** 離開目前遊戲前呼叫：自動存檔並清除本局的暫時狀態。 */
export async function endGameSession(): Promise<void> {
  if (!runtime.gameSessionActive) return;
  void stopRecording();
  stopPlayClock();
  await autosaveNow();
  online.onEnd?.();
  runtime.gameSessionActive = false;
  hideResumeBanner();
  resetSpeedControls();
  mobileTools?.close();
}
