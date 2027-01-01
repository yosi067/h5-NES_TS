/**
 * FBNeo 街機核心的後端 adapter。
 */
import { runtime } from '../../app/runtime';
import { clearAudioQueue, listenToOutput } from '../../audio/audio-output';
import { readLocalStateSlot, writeLocalStateSlot } from '../../saves/local-state-slot';
import { BASE64_SLOT_FORMAT, queueSlotOperation, readPersistentSlot, writePersistentSlot } from '../../saves/persistent-slot';
import { getSaveKey } from '../../saves/save-keys';
import { showToast } from '../../ui/dialogs';
import { cancelFrameLoop } from '../lifecycle';
import type { EmulatorBackend } from '../types';
import { fbneoCore, renderFbNeoFrame, startFbNeoEmulation } from './fbneo-backend';

export const fbneoAdapter: EmulatorBackend = {
  id: 'fbneo',
  supportsSaveStates: true,
  supportsFastForward: true,
  supportsPlayerTwo: () => true,
  rewindBlockedReason: () => null,

  saveKeyTag: () => 'fbneo',

  resume: startFbNeoEmulation,
  pause: cancelFrameLoop,
  render: renderFbNeoFrame,
  // FBNeo 核心沒有提供重置 API；維持原本行為（不做事）。
  reset() {},

  saveStateNow(slot) {
    const core = fbneoCore;
    if (!core) return false;
    return writeLocalStateSlot('FBNeo', slot, () => core.saveState());
  },
  loadStateNow(slot) {
    const core = fbneoCore;
    if (!core) return false;
    return readLocalStateSlot('FBNeo', slot, (data) => core.loadState(data));
  },
  // 玩家存檔：狀態在按下的當下同步擷取，再排隊寫入（先 IndexedDB，不行才 localStorage）。
  // 讀取時先看 localStorage，所以舊版存在 localStorage 的存檔照原樣讀得到。
  async saveState(slot) {
    const core = fbneoCore;
    if (!core) return false;
    let saveData: Uint8Array;
    try {
      saveData = core.saveState();
    } catch (error) {
      console.error('[FBNeo] 即時存檔失敗:', error);
      return false;
    }
    const key = getSaveKey(slot);
    return queueSlotOperation(async () => {
      try {
        const location = await writePersistentSlot(key, saveData, BASE64_SLOT_FORMAT);
        console.log(`[FBNeo] 即時存檔成功 ROM="${runtime.currentRomFilename}" slot=${slot} size=${saveData.length} 位置=${location}`);
        return true;
      } catch (error) {
        console.error('[FBNeo] 即時存檔失敗:', error);
        return false;
      }
    });
  },
  async loadState(slot) {
    const core = fbneoCore;
    if (!core) return false;
    const key = getSaveKey(slot);
    return queueSlotOperation(async () => {
      const saveData = await readPersistentSlot(key, BASE64_SLOT_FORMAT);
      if (!saveData) {
        console.log(`[FBNeo] ROM="${runtime.currentRomFilename}" slot=${slot} 沒有存檔`);
        return false;
      }
      // 等候期間玩家可能已換了遊戲；換了就不能把讀到的狀態套進去。
      if (fbneoCore !== core || getSaveKey(slot) !== key) return false;
      try {
        core.loadState(saveData);
        console.log(`[FBNeo] 即時讀檔成功 ROM="${runtime.currentRomFilename}" slot=${slot}`);
        return true;
      } catch (error) {
        console.error('[FBNeo] 即時讀檔失敗:', error);
        return false;
      }
    });
  },

  captureSnapshot: () => fbneoCore?.saveState() ?? null,
  restoreSnapshot(data) {
    if (!fbneoCore) return false;
    fbneoCore.loadState(data);
    clearAudioQueue();
    return true;
  },

  // 街機沒有電池存檔。
  persistBatterySave() {},
  restoreBatterySave() {},

  // 快轉由幀迴圈每個時間片多跑幾幀處理。
  applySpeed() {},
  listen: async (hear) => listenToOutput(hear),

  exportStateFile() {
    showToast('FBNeo 即時存檔尚未支援');
  },
};
