/**
 * localStorage（整個網站約 5 MB）快滿時，把舊的即時存檔搬去 IndexedDB 騰出位置。
 *
 * 平常不搬：舊版留在 localStorage 的存檔照原樣讀得到（見 persistent-slot.ts）。但是空間一滿，
 * 遊戲內存檔（電池存檔）和各種設定就再也寫不進去，所以只在快滿時才搬，而且夠用就停。
 *
 * 每一格都是：複製 → 讀回來還原成原件逐字比對 → 確認原件這段時間沒被改過 → 才刪掉原件。
 * 任何一步不對就留著原件，讀檔時一樣先讀到它。認不得的舊格式不搬也不刪。
 */
import { getSafeStorage } from '../app/storage';
import { readBinaryState, writeBinaryState } from '../storage/binary-state-store';
import { queueSlotOperation, type SlotFormat } from './persistent-slot';
import { slotFormatForTag } from './slot-formats';

/** 用到這麼多字元就算快滿；各家瀏覽器的上限都在 5,120 K 字元左右。 */
export const CROWDED_CHARS = 4_000 * 1024;
/** 搬到剩這麼多就停。 */
export const ROOMY_CHARS = 2_500 * 1024;

/** 只搬玩家的存檔欄位；自動存檔本來就只放 IndexedDB。 */
const PLAYER_SLOT = /^emu_savestate_([a-z0-9]+)_.+_\d+$/;


export function usedChars(storage: Storage): number {
  let total = 0;
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key !== null) total += key.length + (storage.getItem(key)?.length ?? 0);
  }
  return total;
}


/** 搬一格，回傳騰出多少字元；沒有搬成時回傳 0，原件不動。 */
async function moveSlot<T>(storage: Storage, key: string, format: SlotFormat<T>): Promise<number> {
  const original = storage.getItem(key);
  const value = original === null ? null : format.fromLocal(original);
  if (original === null || value === null) return 0;
  await writeBinaryState(key, format.toBytes(value));
  const stored = await readBinaryState(key);
  const restored = stored ? format.fromBytes(stored) : null;
  if (restored === null || format.toLocal(restored) !== original) return 0;
  if (storage.getItem(key) !== original) return 0;
  storage.removeItem(key);
  return key.length + original.length;
}


/**
 * 需要時騰出 localStorage 的空間，回傳騰出多少字元。
 * @param urgent 剛剛已經有東西寫不進去：不管用量多少都要騰一些出來
 */
export function makeLocalRoom(urgent = false): Promise<number> {
  // 和玩家的存讀排同一條隊，才不會搬到一半又被覆寫。
  return queueSlotOperation(async () => {
    const storage = getSafeStorage();
    if (!storage) return 0;
    const used = usedChars(storage);
    if (!urgent && used < CROWDED_CHARS) return 0;
    const target = urgent ? Math.min(ROOMY_CHARS, used / 2) : ROOMY_CHARS;

    const slots = Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '').flatMap((key) => {
      const tag = PLAYER_SLOT.exec(key)?.[1] ?? '';
      const format = slotFormatForTag(tag) as SlotFormat<unknown> | null;
      return format ? [{ key, tag, format, size: storage.getItem(key)?.length ?? 0 }] : [];
    });
    // FC 最先搬：一格約 0.5 MB 最佔空間，而且舊版網站也會去 IndexedDB 找 FC 的存檔。其餘由大到小。
    slots.sort((a, b) => Number(b.tag === 'nes') - Number(a.tag === 'nes') || b.size - a.size);

    let freed = 0;
    let moved = 0;
    for (const slot of slots) {
      if (used - freed <= target) break;
      try {
        const chars = await moveSlot(storage, slot.key, slot.format);
        freed += chars;
        if (chars > 0) moved++;
      } catch (error) {
        console.warn(`[存檔] 搬不動，留在原位 key="${slot.key}":`, error);
      }
    }
    if (moved > 0) console.info(`[存檔] localStorage 快滿了：${moved} 格舊存檔搬到 IndexedDB，騰出 ${Math.round(freed / 1024)} K 字元`);
    return freed;
  });
}
