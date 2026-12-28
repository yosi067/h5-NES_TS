/**
 * 存檔備份的匯出與還原流程。
 */
import { base64ToBytes as backupBase64ToBytes, buildBackup, listN64Saves, parseBackup, summarizeBackup, writeN64Saves } from '../features/save-backup';
import { SAVE_META_KEY } from '../features/save-meta';
import { listBinaryStates, writeBinaryState } from '../storage/binary-state-store';
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { downloadBlob, getSafeStorage, timestampForFile } from '../app/storage';
import { forgetUnsavedSram } from '../backends/native/native-saves';
import { refreshToolsPanels } from '../features/player-features';
import { lobbyTools } from '../lobby/lobby-view';
import { showRomSelector } from '../session/game-loader';
import { autosaveNow } from './autosave';
import { makeLocalRoom } from './local-space';
import { isNesPersistentState } from './slot-formats';
import { noteRestoredSaves } from './old-core-saves';
import { saveSram } from './sram';
import { showAppAlert, showAppConfirm, showToast } from '../ui/dialogs';

// ---- 存檔備份 ----

export async function exportSaveBackup(): Promise<void> {
  // 先把正在玩的進度寫進去，備份檔裡才是最新的。
  if (runtime.gameSessionActive) {
    saveSram();
    await autosaveNow();
  }
  const storage = getSafeStorage();
  const localEntries: Array<[string, string]> = [];
  if (storage) {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      const value = key ? storage.getItem(key) : null;
      if (key && value !== null) localEntries.push([key, value]);
    }
  }
  const binaryEntries = await listBinaryStates().catch(() => [] as Array<[string, Uint8Array]>);
  const n64Entries = await listN64Saves().catch(() => [] as Array<[string, Uint8Array]>);
  const backup = buildBackup({ localEntries, binaryEntries, n64Entries });
  const summary = summarizeBackup(backup);
  const total = summary.localCount + summary.binaryCount + summary.n64Count;
  if (total === 0) {
    showToast('目前沒有存檔可以備份');
    return;
  }
  downloadBlob(new Blob([JSON.stringify(backup)], { type: 'application/json' }), `h5emu-saves-${timestampForFile()}.json`);
  showToast(`✅ 已備份 ${total} 筆存檔`);
}


/** 存檔時間跟著存檔走：還原了哪幾格，就用備份裡那幾格的時間，旁邊的小圖才不會配到這台裝置上的舊畫面。 */
function mergeSaveTimes(existing: string | null, incoming: string, restored: readonly string[]): string {
  try {
    const times = existing ? JSON.parse(existing) as Record<string, number> : {};
    const next = JSON.parse(incoming) as Record<string, number>;
    for (const key of restored) {
      if (typeof next[key] === 'number') times[key] = next[key];
      else delete times[key];
    }
    return JSON.stringify(times);
  } catch {
    return incoming;
  }
}


function mergeJsonList(existing: string | null, incoming: string): string {
  try {
    const base = existing ? JSON.parse(existing) as unknown[] : [];
    const next = JSON.parse(incoming) as unknown[];
    const merged = [...base];
    for (const item of next) if (!merged.includes(item)) merged.push(item);
    return JSON.stringify(merged);
  } catch {
    return incoming;
  }
}


/** 放進 IndexedDB。讀檔會先看 localStorage：裝置上同一格的舊資料要讓位，備份裡的這一格才讀得到。 */
async function restoreBinary(storage: Storage | null, key: string, bytes: Uint8Array): Promise<boolean> {
  try {
    await writeBinaryState(key, bytes);
    if (key.startsWith('emu_savestate_')) storage?.removeItem(key);
    return true;
  } catch {
    return false;
  }
}


export async function importSaveBackup(file: File): Promise<void> {
  let backup;
  try {
    backup = parseBackup(await file.text());
  } catch (error) {
    await showAppAlert(error instanceof Error ? error.message : '無法讀取備份檔', '還原失敗');
    return;
  }
  const summary = summarizeBackup(backup);
  const total = summary.localCount + summary.binaryCount + summary.n64Count;
  if (total === 0) {
    showToast('備份檔裡沒有存檔');
    return;
  }
  const confirmed = await showAppConfirm(
    `備份檔有 ${total} 筆存檔。還原後，同一款遊戲同一格的存檔會被備份取代，其他存檔不受影響。${runtime.gameSessionActive ? '還原時會先離開目前的遊戲。' : ''}要還原嗎？`,
    '還原存檔備份',
  );
  if (!confirmed) return;
  // 離開遊戲時會寫自動存檔和電池存檔：先離開再還原，備份裡的進度才不會被蓋掉。
  if (runtime.gameSessionActive) await showRomSelector();

  const storage = getSafeStorage();
  const { [SAVE_META_KEY]: times, ...localEntries } = backup.localStorage;
  const restored: string[] = [];
  const failed: string[] = [];
  const note = (key: string, done: boolean) => { (done ? restored : failed).push(key); };
  // 同一格兩邊都有時，localStorage 那一份才是新的，所以後寫。
  for (const [key, encoded] of Object.entries(backup.binaryStates)) {
    note(key, await restoreBinary(storage, key, backupBase64ToBytes(encoded)));
  }
  for (const [key, value] of Object.entries(localEntries)) {
    const write = (): boolean => {
      try {
        storage?.setItem(key, key === 'h5emu.lobby.favorites.v1' ? mergeJsonList(storage.getItem(key), value) : value);
        forgetUnsavedSram(key);
        return true;
      } catch {
        return false;
      }
    };
    // 放不下的時候：FC 的存檔可以直接放 IndexedDB，讀檔時會去那裡找；其他的先把舊的即時存檔搬走，再寫一次。
    note(key, write() || (isNesPersistentState(value)
      ? await restoreBinary(storage, key, new TextEncoder().encode(value))
      : await makeLocalRoom(true) > 0 && write()));
  }
  let written = restored.length;
  try {
    storage?.setItem(SAVE_META_KEY, mergeSaveTimes(storage.getItem(SAVE_META_KEY), times ?? '{}', restored));
    if (times) written++;
  } catch {
    // 時間只是輔助資訊；寫入失敗不影響存檔本身。
  }
  const n64Entries = Object.entries(backup.n64Saves).map(([key, encoded]) => [key, backupBase64ToBytes(encoded)] as [string, Uint8Array]);
  try {
    await writeN64Saves(n64Entries);
    written += n64Entries.length;
  } catch {
    failed.push(...n64Entries.map(([key]) => key));
  }
  await noteRestoredSaves(restored).catch((error) => console.warn('[存檔] 沒有記到哪幾格是剛還原的:', error));
  online.onRestore?.([...restored, ...n64Entries.map(([key]) => `n64:${key}`)]);
  lobbyTools?.refresh();
  refreshToolsPanels();
  if (failed.length > 0) {
    await showAppAlert(`已還原 ${written} 筆，${failed.length} 筆因瀏覽器儲存空間不足而失敗。`, '部分還原失敗');
  } else {
    showToast(`✅ 已還原 ${written} 筆存檔`);
  }
}
