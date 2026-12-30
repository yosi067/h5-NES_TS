/**
 * 自製 WASM 核心的存檔：即時存檔欄位、FC 的持久存檔、電池存檔（SRAM）與匯出。
 *
 * FC：同一個核心實例內用「暫存 token」快速存讀；玩家存檔另外寫一份可跨重新整理的
 *     持久格式（NES-SAVE-1:）。
 * GB / GG / SFC：玩家存檔是核心匯出的字串。
 *
 * 玩家存檔一律先寫 IndexedDB、讀取時先看 localStorage（規則見 saves/persistent-slot.ts），
 * 所以舊版存在 localStorage 的存檔照原樣讀得到。
 *
 * 電池存檔留在 localStorage：關掉網頁的那一刻只有它來得及寫完。
 */
import { EmuWasm } from '../../wasm/nes_wasm.js';
import { runtime } from '../../app/runtime';
import { audioMuted, clearAudioQueue } from '../../audio/audio-output';
import { base64ToBytes, bytesToBase64, downloadBlob } from '../../app/storage';
import { makeLocalRoom } from '../../saves/local-space';
import { queueSlotOperation, readPersistentSlot, writePersistentSlot } from '../../saves/persistent-slot';
import type { Placed, Records } from '../../saves/preset-records';
import { getSaveKey } from '../../saves/save-keys';
import { NES_SLOT_FORMAT, TEXT_SLOT_FORMAT } from '../../saves/slot-formats';
import { getSramKey } from '../../saves/sram';
import { showToast } from '../../ui/dialogs';
import { renderFrame } from '../lifecycle';
import { tellClock } from './cartridge-clock';
import { logSnesLoadStateDiagnostics } from './snes-diagnostics';

// Native NES snapshots own complete hardware inside the current Rust instance.
// A token is NOT a portable save file: never put it in localStorage. WeakMap
// also prevents a replacement/freed EmuWasm from inheriting another core's slots.
const nesTemporaryStates = new WeakMap<EmuWasm, Map<string, string>>();

const NES_TEMP_STATE_PREFIX = '#NES-TEMP-2:';

/** FC 存檔欄位上限（Rust 端固定 16 格）。 */
const NES_SLOT_COUNT = 16;


function isNativeNes(core: EmuWasm | null): boolean {
  return core?.getCoreType() === 'nes';
}


/** 收得起來、換一台裝置也讀得到的存檔。FC 的 exportSaveState 只在同一個核心裡有用。 */
export function exportState(core: EmuWasm): string {
  return isNativeNes(core) ? core.exportPersistentSaveState() : core.exportSaveState();
}


/** FC 存讀前的共同檢查：載入中或欄位超出範圍時一律拒絕。 */
function canUseNesSlot(slot: number): boolean {
  return Boolean(runtime.currentRomFilename) && !runtime.gameLoadAbortController
    && Number.isInteger(slot) && slot >= 0 && slot < NES_SLOT_COUNT;
}


function rememberNesToken(core: EmuWasm, key: string, token: string): void {
  let slots = nesTemporaryStates.get(core);
  if (!slots) { slots = new Map(); nesTemporaryStates.set(core, slots); }
  slots.delete(key);
  slots.set(key, token);
  // User slots are stable in Rust; diagnostic exports use a separate registry.
  while (slots.size > NES_SLOT_COUNT) slots.delete(slots.keys().next().value!);
}


/** 讀檔後丟掉舊的聲音、維持玩家的靜音設定，並立刻畫出新畫面。 */
function settleNesAfterLoad(core: EmuWasm): void {
  clearAudioQueue();
  core.consumeAudioSamples();
  core.setAudioEnabled(!audioMuted);
  renderFrame();
}


/** 排隊等候期間玩家可能已換了遊戲；換了就不能把讀到的狀態套進去。 */
function isStillCurrent(core: EmuWasm, key: string, slot: number): boolean {
  return runtime.nes === core && getSaveKey(slot) === key;
}


/**
 * 同步即時存檔（主控台 window.saveState）：FC 存成同核心暫存 token，其他核心寫進 localStorage。
 * 同步讀檔只看得到 token 與 localStorage；玩家操作一律走下面的 saveNativeState / loadNativeState。
 */
export function saveNativeStateNow(slot: number): boolean {
  const core = runtime.nes;
  if (!core) return false;

  try {
    const nativeNes = isNativeNes(core);
    if (nativeNes && !canUseNesSlot(slot)) return false;
    const saveData = nativeNes ? core.exportSaveStateForSlot(slot) : core.exportSaveState();
    if (!saveData) return false;
    const key = getSaveKey(slot);
    if (nativeNes) {
      // Fail closed with an older WASM build; its NESW v1 export is incomplete.
      if (!saveData.includes(NES_TEMP_STATE_PREFIX)) {
        console.warn('[NES] 核心尚未支援安全暫存，請更新 WASM；未寫入不完整存檔');
        return false;
      }
      rememberNesToken(core, key, saveData);
      console.log(`[NES] 快速暫存成功（同核心）ROM="${runtime.currentRomFilename}" slot=${slot}`);
      return true;
    }
    localStorage.setItem(key, saveData);
    console.log(`[SaveState] 存檔成功 ROM="${runtime.currentRomFilename}" key="${key}" slot=${slot} size=${saveData.length}`);
    return true;
  } catch (e) {
    console.error('[SaveState] 存檔失敗:', e);
    return false;
  }
}


export function loadNativeStateNow(slot: number): boolean {
  const core = runtime.nes;
  if (!core) return false;

  try {
    const key = getSaveKey(slot);
    const nativeNes = isNativeNes(core);
    if (nativeNes && !canUseNesSlot(slot)) return false;
    const saveData = nativeNes ? nesTemporaryStates.get(core)?.get(key) : localStorage.getItem(key);

    if (!saveData) {
      console.log(`[SaveState] ROM="${runtime.currentRomFilename}" key="${key}" slot=${slot} 沒有存檔`);
      return false;
    }

    const success = core.importSaveState(saveData);
    if (success) {
      if (nativeNes) settleNesAfterLoad(core);
      else placeNativeRecords();
      console.log(`[SaveState] 讀取成功 ROM="${runtime.currentRomFilename}" key="${key}" slot=${slot}`);
      logSnesLoadStateDiagnostics();
    } else {
      if (nativeNes) nesTemporaryStates.get(core)?.delete(key);
      console.warn(`[SaveState] 讀取失敗（資料不相容）ROM="${runtime.currentRomFilename}" key="${key}"`);
    }
    return success;
  } catch (e) {
    console.error('[SaveState] 讀取存檔失敗:', e);
    return false;
  }
}


/** 玩家存檔：狀態在按下的當下同步擷取，再排隊寫入（先 IndexedDB，不行才 localStorage）。 */
export async function saveNativeState(slot: number): Promise<boolean> {
  const core = runtime.nes;
  if (!core) return false;
  const nativeNes = isNativeNes(core);
  if (nativeNes && !canUseNesSlot(slot)) return false;

  let token = '';
  let state = '';
  try {
    if (nativeNes) {
      token = core.exportSaveStateForSlot(slot);
      state = core.exportPersistentSaveState();
      if (!token || !state) return false;
    } else {
      state = core.exportSaveState();
      if (!state) return false;
    }
  } catch (error) {
    console.error('[SaveState] 擷取狀態失敗:', error);
    return false;
  }
  const key = getSaveKey(slot);

  return queueSlotOperation(async () => {
    try {
      const location = await writePersistentSlot(key, state, nativeNes ? NES_SLOT_FORMAT : TEXT_SLOT_FORMAT);
      if (nativeNes) rememberNesToken(core, key, token);
      console.log(`[SaveState] 存檔成功 ROM="${runtime.currentRomFilename}" key="${key}" slot=${slot} size=${state.length} 位置=${location}`);
      return true;
    } catch (error) {
      console.error('[SaveState] 存檔失敗:', error);
      return false;
    }
  });
}


export async function loadNativeState(slot: number): Promise<boolean> {
  const core = runtime.nes;
  if (!core) return false;
  const nativeNes = isNativeNes(core);
  if (nativeNes && !canUseNesSlot(slot)) return false;
  const key = getSaveKey(slot);

  return queueSlotOperation(async () => {
    if (!isStillCurrent(core, key, slot)) return false;
    // 同一次遊玩中存過的欄位，直接用同核心 token（最快也最完整）。
    if (nativeNes && nesTemporaryStates.get(core)?.get(key)) return loadNativeStateNow(slot);

    const state = await readPersistentSlot(key, nativeNes ? NES_SLOT_FORMAT : TEXT_SLOT_FORMAT);
    if (!state) {
      console.log(`[SaveState] ROM="${runtime.currentRomFilename}" key="${key}" slot=${slot} 沒有存檔`);
      return false;
    }
    if (!isStillCurrent(core, key, slot)) return false;
    try {
      const success = nativeNes ? core.importPersistentSaveState(state) : core.importSaveState(state);
      if (!success) {
        console.warn(`[SaveState] 讀取失敗（資料不相容或已損壞）ROM="${runtime.currentRomFilename}" key="${key}"`);
        return false;
      }
      if (nativeNes) settleNesAfterLoad(core);
      else { tellClock(); placeNativeRecords(); logSnesLoadStateDiagnostics(); }
      console.log(`[SaveState] 讀取成功 ROM="${runtime.currentRomFilename}" key="${key}" slot=${slot}`);
      return true;
    } catch (error) {
      console.error('[SaveState] 讀取存檔失敗:', error);
      return false;
    }
  });
}


/** 寫不進 localStorage 的電池存檔先留在這裡，騰出空間後補寫；同一次開啟內再玩同一款也讀得到。 */
const unsavedSram = new Map<string, string>();

let warnedSramKey = '';


function writeSram(key: string, data: string): boolean {
  try {
    localStorage.setItem(key, data);
    unsavedSram.delete(key);
    return true;
  } catch {
    return false;
  }
}


/** 遊戲內建電池存檔 → localStorage。空間滿了就把舊的即時存檔搬走再補寫，還是不行才告訴玩家。 */
export function persistNativeSram(): void {
  if (!runtime.nes || !runtime.currentRomFilename) return;
  const key = getSramKey();
  let data = '';
  try {
    data = runtime.nes.exportSram();
  } catch (e) {
    console.error('SRAM 儲存失敗:', e);
  }
  if (data) void keepSram(key, data);
}


/** @returns 有沒有寫進 localStorage；沒有的話，這次開著網頁的期間還讀得到 */
export async function keepSram(key: string, data: string): Promise<boolean> {
  if (writeSram(key, data)) return true;
  unsavedSram.set(key, data);
  await makeLocalRoom(true);
  // 等待期間可能又存了更新的一份，補寫的一律是最新的。
  const latest = unsavedSram.get(key);
  if (latest === undefined || writeSram(key, latest)) return true;
  console.error(`SRAM 儲存失敗：localStorage 空間不足 key="${key}"`);
  if (warnedSramKey !== key) {
    warnedSramKey = key;
    showToast('⚠️ 遊戲裡的存檔寫不進瀏覽器，請改用選單的「存」', true);
  }
  return false;
}


/** 這款遊戲的電池存檔剛從備份還原：還在等著補寫的舊資料不要了。 */
export function forgetUnsavedSram(key: string): void {
  unsavedSram.delete(key);
}


export function restoreNativeSram(): void {
  if (!runtime.nes || !runtime.currentRomFilename) return;
  try {
    const sramData = unsavedSram.get(getSramKey()) ?? localStorage.getItem(getSramKey());
    if (sramData) {
      runtime.nes.importSram(sramData);
      console.log('SRAM 已從 localStorage 載入');
    }
  } catch (e) {
    console.error('SRAM 讀取失敗:', e);
  }
}


/** 這顆核心跑的遊戲有滿級紀錄可以放。 */
const presetRecords = new WeakMap<EmuWasm, Records>();


/**
 * 把滿級紀錄放進電池存檔的空格。開遊戲、讀回電池存檔之後呼叫一次；
 * 之後讀了更早的即時存檔，電池存檔會換成那時候的，所以讀檔後都再看一次。
 */
export function placeNativeRecords(records?: Records | null): Placed[] {
  const core = runtime.nes;
  if (!core) return [];
  if (records) presetRecords.set(core, records);
  const place = presetRecords.get(core);
  if (!place) return [];
  const save = base64ToBytes(core.exportSram()), placed = place(save);
  return placed.length && core.importSram(bytesToBase64(save)) ? placed : [];
}


export function exportNativeStateFile(): void {
  const core = runtime.nes;
  if (!core) return;
  if (isNativeNes(core)) {
    const saveData = core.exportPersistentSaveState();
    if (!saveData) {
      showToast('NES 尚未準備好，不能匯出存檔');
      return;
    }
    downloadBlob(new Blob([saveData], { type: 'application/x-nes-save' }), `nes_savestate_${Date.now()}.nes-save`);
    showToast('✅ 存檔已匯出');
    return;
  }
  const saveData = core.exportSaveState();
  downloadBlob(new Blob([saveData], { type: 'text/plain' }), `${core.getCoreType() || 'emu'}_savestate_${Date.now()}.txt`);
}
