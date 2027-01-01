/**
 * 玩家功能的組裝：手機功能選單、功能面板 API 與快轉／倒帶快捷鍵。
 */
import { resolveKeyAction } from '../ui/input-bindings';
import { isEditableTarget, type MobileTools, mountMobileTools } from '../ui/mobile-tools';
import { mountShellDecor } from '../ui/shell-decor';
import { type ToolsApi } from '../ui/tools-panel';
import { runtime } from '../app/runtime';
import { getSafeStorage } from '../app/storage';
import { featureSettings, inputBindings } from '../app/preferences';
import { registerServiceWorker } from '../app/service-worker';
import { isMupenN64Active } from '../backends/active';
import { getActiveBackend } from '../backends/registry';
import { type RewindControl, scheduleRewindHint, setupRewindGesture } from './rewind-gesture';
import { canFastForward, canRewind, fastForwardLevel, setFastForwardHeld, setFastForwardLevel, setRewindHeld } from './speed';
import { getBindingLayout } from '../input/actions';
import { shareGame } from './share-game';
import { getSaveTime } from './save-meta';
import { onPictureSaved, savedPicture, setupSavePictures } from './save-pictures';
import { isRecording, startRecording, stopRecording, watchRecorder } from '../tapes/recorder';
import { autosaveNow } from '../saves/autosave';
import { exportSaveBackup, importSaveBackup } from '../saves/backup-flow';
import { makeLocalRoom } from '../saves/local-space';
import { getSaveKey } from '../saves/save-keys';
import { describeSaveSlot, loadStateForUser, saveStateForUser } from '../saves/save-states';
import { romCatalog } from '../lobby/lobby-view';
import { gameHold } from '../session/auto-pause';
import { confirmReturnToMachineMenu } from '../session/game-loader';
import { applyPadAppearance } from '../ui/controller-layout';
import { desktopStage } from '../ui/desktop-controls';
import { showToast } from '../ui/dialogs';
import type { SlotLook } from '../ui/slot-picture';

export let mobileTools: MobileTools | null = null;

export const toolsPanelRefreshers = new Set<() => void>();


export function refreshToolsPanels(): void {
  for (const refresh of toolsPanelRefreshers) refresh();
  mobileTools?.refresh();
}


// ---- 功能面板 ----

/** 存檔格要顯示的圖；沒有即時存檔的主機（N64）是 null。 */
export async function lookSaveSlot(slot: number): Promise<SlotLook | null> {
  if (!getActiveBackend().supportsSaveStates) return null;
  const key = getSaveKey(slot);
  const [text, picture] = await Promise.all([describeSaveSlot(slot), savedPicture(key, getSaveTime(getSafeStorage(), key))]);
  return { saved: text !== '空', picture };
}


export function createToolsApi(): ToolsApi {
  return {
    settings: featureSettings,
    canFastForward,
    fastForwardLevel: () => fastForwardLevel,
    setFastForwardLevel,
    canRewind,
    recording: isRecording,
    toggleRecording() {
      if (isRecording()) { void stopRecording(); return; }
      // 遊戲要動才有聲音可以錄：收起選單接著玩。
      gameHold.playOn();
      desktopStage?.closeDrawer();
      mobileTools?.close();
      void startRecording();
    },
    exportBackup: exportSaveBackup,
    importBackup: importSaveBackup,
    notify: showToast,
    canShare: () => romCatalog.some((rom) => rom.file === runtime.currentCatalogFile),
    share: () => { void shareGame(runtime.currentCatalogFile, runtime.currentGameTitle); },
    slots: {
      list: [0, 1, 2],
      label: (slot) => (slot === 0 ? '第 1 格（💾📂 同一格）' : `第 ${slot + 1} 格`),
      describe: describeSaveSlot,
      look: lookSaveSlot,
      save: (slot) => saveStateForUser(slot),
      load: (slot) => loadStateForUser(slot),
    },
  };
}


const rewindControl: RewindControl = {
  isPlaying: () => runtime.gameSessionActive && !gameHold.paused,
  canRewind,
  setHeld: setRewindHeld,
};


/** 還沒用過倒帶的手機玩家，玩一陣子後提示一次。 */
export function offerRewindHint(): void {
  scheduleRewindHint(rewindControl, () => showToast('兩根手指按住遊戲畫面，可以倒回剛剛', true));
}


export function setupPlayerFeatures(): void {
  applyPadAppearance();
  featureSettings.subscribe(() => {
    applyPadAppearance();
  });

  setupSavePictures();
  watchRecorder(() => refreshToolsPanels());
  onPictureSaved(() => {
    refreshToolsPanels();
    desktopStage?.refreshSlots();
  });

  if (runtime.gameboyShell) mountShellDecor(runtime.gameboyShell);
  mobileTools = mountMobileTools({
    ...createToolsApi(),
    returnToLobby: () => { void confirmReturnToMachineMenu(); },
    hold: () => gameHold.hold(),
  });

  const isGameHold = (event: KeyboardEvent) => document.body.classList.contains('game-active')
    && !document.body.classList.contains('binding-capture')
    && !isEditableTarget(event.target)
    && !isMupenN64Active();
  const onHoldKey = (event: KeyboardEvent, pressed: boolean) => {
    if (!isGameHold(event) || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.code === 'Tab') {
      // 選單開啟時 Tab 用於移動焦點。
      if (document.querySelector('.stage-drawer.is-open, .mobile-tools-sheet.is-open, #app-dialog-overlay:not([hidden])')) return;
      event.preventDefault();
      if (pressed && event.repeat) return;
      setFastForwardHeld(pressed);
    } else if (event.code === 'Backspace') {
      if (resolveKeyAction(inputBindings.layout(getBindingLayout()), 'Backspace')) return;
      event.preventDefault();
      if (pressed && event.repeat) return;
      setRewindHeld(pressed);
    }
  };
  document.addEventListener('keydown', (event) => onHoldKey(event, true));
  document.addEventListener('keyup', (event) => onHoldKey(event, false));
  setupRewindGesture(rewindControl);
  window.addEventListener('blur', () => {
    setFastForwardHeld(false);
    setRewindHeld(false);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      setFastForwardHeld(false);
      setRewindHeld(false);
      void autosaveNow();
    }
  });
  window.addEventListener('pagehide', () => { void autosaveNow(); void stopRecording(); });
  // 開站忙完之後看一眼：小空間快滿了就先騰出來，玩到一半才不會存不進去。
  window.setTimeout(() => { void makeLocalRoom(); }, 5000);
  registerServiceWorker();
}
