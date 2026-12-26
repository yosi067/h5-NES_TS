/**
 * 這台裝置上的存檔，給雲端存檔用。範圍和「存檔備份」一樣，內容原封不動。
 *
 * 即時存檔放在 IndexedDB，舊版的可能還在 localStorage（讀檔時先看那裡）；兩種放法都換算成 IndexedDB 的內容，
 * 所以同一格不管放在哪裡，指紋都一樣。
 */
import { runtime } from '../app/runtime';
import { base64ToBytes, getSafeStorage } from '../app/storage';
import { isMupenN64Active, isSnes9xActive } from '../backends/active';
import { forgetUnsavedSram } from '../backends/native/native-saves';
import { listN64Saves, N64_SAVE_PREFIX, writeN64Saves } from '../features/save-backup';
import { getSaveTime, noteSaveTime } from '../features/save-meta';
import { makeLocalRoom } from '../saves/local-space';
import { queueSlotOperation, type SlotFormat } from '../saves/persistent-slot';
import { getSaveKey } from '../saves/save-keys';
import { slotFormatForTag } from '../saves/slot-formats';
import { getSramKey } from '../saves/sram';
import { listBinaryStateKeys, readBinaryState, writeBinaryState } from '../storage/binary-state-store';
import type { SaveStore } from './cloud';

const STATE = 'emu_savestate_', LOCAL = ['emu_sram_', 'snes9x-save-cache:'], N64 = 'n64:';

/** 很快的指紋，只用來看有沒有變。 */
function quick(content: string | Uint8Array): string {
  let print = 0x811c9dc5;
  for (let i = 0; i < content.length; i++) print = Math.imul(print ^ (typeof content === 'string' ? content.charCodeAt(i) : content[i]), 0x01000193);
  return `${content.length}.${(print >>> 0).toString(36)}`;
}

/** localStorage 裡的即時存檔，換成 IndexedDB 的內容；格式不對是 null。 */
function fromLocal(key: string, text: string): Uint8Array | null {
  const format = slotFormatForTag(key.slice(STATE.length).split('_', 1)[0]) as SlotFormat<unknown> | null;
  if (!format) return base64ToBytes(text);
  const value = format.fromLocal(text);
  return value === null ? null : format.toBytes(value);
}

export const deviceSaves: SaveStore = {
  async list() {
    const storage = getSafeStorage(), stamps = new Map<string, string>();
    for (const key of await listBinaryStateKeys().catch(() => [])) {
      const at = getSaveTime(storage, key);
      // 沒有記時間的，看不出有沒有變：每次都整份讀。
      if (key.startsWith(STATE)) stamps.set(key, at === null ? `?${quick(await readBinaryState(key) ?? '')}` : String(at));
    }
    for (let i = 0; storage && i < storage.length; i++) {
      const key = storage.key(i)!, text = storage.getItem(key);
      if (text && (key.startsWith(STATE) || LOCAL.some((prefix) => key.startsWith(prefix)))) stamps.set(key, `L${quick(text)}`);
    }
    for (const [path, bytes] of await listN64Saves().catch(() => [])) stamps.set(N64 + path, quick(bytes));
    return stamps;
  },

  async read(key) {
    if (key.startsWith(N64)) return (await listN64Saves()).find(([path]) => N64 + path === key)?.[1] ?? null;
    const text = getSafeStorage()?.getItem(key);
    if (!key.startsWith(STATE)) return text ? new TextEncoder().encode(text) : null;
    return (text ? fromLocal(key, text) : null) ?? readBinaryState(key);
  },

  async write(key, bytes, at) {
    if (key.startsWith(N64)) {
      const path = key.slice(N64.length);
      if (!path.startsWith(N64_SAVE_PREFIX)) return false;
      await writeN64Saves([[path, bytes]]);
      return true;
    }
    const storage = getSafeStorage();
    if (key.startsWith(STATE)) {
      await queueSlotOperation(async () => { await writeBinaryState(key, bytes); storage?.removeItem(key); });
      noteSaveTime(storage, key, at);
      return true;
    }
    const text = new TextDecoder().decode(bytes);
    const put = (): boolean => { try { storage!.setItem(key, text); forgetUnsavedSram(key); return true; } catch { return false; } };
    return put() || (await makeLocalRoom(true) > 0 && put());
  },

  time: (key) => key.startsWith(STATE) ? getSaveTime(getSafeStorage(), key) : null,

  busy(key) {
    if (!runtime.gameSessionActive) return false;
    if (key.startsWith(N64)) return isMupenN64Active();
    if (key.startsWith('snes9x-save-cache:')) return isSnes9xActive();
    return key === getSramKey() || key.startsWith(getSaveKey('auto').slice(0, -'auto'.length));
  },
};
