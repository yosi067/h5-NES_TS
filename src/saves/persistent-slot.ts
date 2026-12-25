/**
 * 玩家即時存檔欄位的存放規則（自製核心與 FBNeo 共用）。
 *
 * 寫入：先寫 IndexedDB（沒有 localStorage 約 5 MB 的上限）。成功後才清掉 localStorage 裡同一格的舊資料；
 *       IndexedDB 不能用時退回 localStorage。
 * 讀取：先看 localStorage，再看 IndexedDB。舊版存在 localStorage 的存檔照原樣讀取，不搬動也不轉換。
 *
 * 讀取順序成立的前提：localStorage 裡只要還有某一格，它就不會比 IndexedDB 的同一格舊。
 * 寫 IndexedDB 成功一定會清掉 localStorage 那一格；會留在 localStorage 的只有舊版存檔、
 * IndexedDB 失敗時的退路，以及主控台的同步存檔（window.saveState）。
 */
import { base64ToBytes, bytesToBase64 } from '../app/storage';
import { readBinaryState, writeBinaryState } from '../storage/binary-state-store';

/** 一種存檔內容在兩個存放位置的表示法。兩邊的格式都是既有格式，不可更改。 */
export interface SlotFormat<T> {
  /** IndexedDB 的內容。 */
  toBytes(value: T): Uint8Array;
  fromBytes(bytes: Uint8Array): T | null;
  /** localStorage 的內容。 */
  toLocal(value: T): string;
  /** 不是這種存檔時回傳 null，讀取流程會改查 IndexedDB。 */
  fromLocal(text: string): T | null;
}

export type SlotLocation = 'indexeddb' | 'localStorage';


/** 核心匯出的字串：localStorage 直接存字串，IndexedDB 存 UTF-8 位元組。 */
export function textSlotFormat(isValid: (text: string) => boolean = () => true): SlotFormat<string> {
  const accept = (text: string): string | null => (text.length > 0 && isValid(text) ? text : null);
  return {
    toBytes: (value) => new TextEncoder().encode(value),
    fromBytes: (bytes) => accept(new TextDecoder().decode(bytes)),
    toLocal: (value) => value,
    fromLocal: accept,
  };
}


/** 核心匯出的位元組：localStorage 存 base64，IndexedDB 直接存位元組。 */
export const BASE64_SLOT_FORMAT: SlotFormat<Uint8Array> = {
  toBytes: (value) => value,
  fromBytes: (bytes) => bytes,
  toLocal: bytesToBase64,
  fromLocal: (text) => {
    const bytes = base64ToBytes(text);
    return bytes.length > 0 ? bytes : null;
  },
};


/**
 * localStorage 裡還有同一格時，先確認 IndexedDB 真的寫進去了才清掉它；
 * 確認不了就丟出錯誤，讓呼叫端改走 localStorage。
 */
async function dropSupersededLocalCopy(key: string, expectedLength: number): Promise<void> {
  let hasLocalCopy: boolean;
  try {
    hasLocalCopy = localStorage.getItem(key) !== null;
  } catch {
    // localStorage 不能讀時，讀檔流程本來就只會用 IndexedDB。
    return;
  }
  if (!hasLocalCopy) return;
  const stored = await readBinaryState(key);
  if (!stored || stored.length !== expectedLength) throw new Error('IndexedDB 寫入後讀回的內容不符');
  localStorage.removeItem(key);
}


/** 寫入一格存檔並回傳實際存放位置；兩個位置都寫不進去時丟出錯誤（原有存檔不受影響）。 */
export async function writePersistentSlot<T>(key: string, value: T, format: SlotFormat<T>): Promise<SlotLocation> {
  const bytes = format.toBytes(value);
  try {
    await writeBinaryState(key, bytes);
    await dropSupersededLocalCopy(key, bytes.length);
    return 'indexeddb';
  } catch (error) {
    console.warn('[存檔] IndexedDB 寫入失敗，改用 localStorage:', error);
  }
  localStorage.setItem(key, format.toLocal(value));
  return 'localStorage';
}


/** 讀取一格存檔；沒有有效存檔時回傳 null。只讀取，不改動任何既有資料。 */
export async function readPersistentSlot<T>(key: string, format: SlotFormat<T>): Promise<T | null> {
  try {
    const text = localStorage.getItem(key);
    if (text) {
      const value = format.fromLocal(text);
      if (value !== null) return value;
      console.warn('[存檔] 忽略 localStorage 中格式不符的資料，改查 IndexedDB');
    }
  } catch (error) {
    console.warn('[存檔] localStorage 讀取失敗，改查 IndexedDB:', error);
  }
  try {
    const bytes = await readBinaryState(key);
    if (bytes && bytes.length > 0) {
      const value = format.fromBytes(bytes);
      if (value !== null) return value;
      console.warn('[存檔] 忽略 IndexedDB 中格式不符的資料');
    }
  } catch (error) {
    console.warn('[存檔] IndexedDB 讀取失敗:', error);
  }
  return null;
}


let pendingOperation: Promise<void> = Promise.resolve();

/** 存讀一律排隊執行：連按存檔再讀檔時，讀檔一定等存檔寫完。 */
export function queueSlotOperation<T>(operation: () => Promise<T>): Promise<T> {
  const result = pendingOperation.then(operation, operation);
  pendingOperation = result.then(() => undefined, () => undefined);
  return result;
}
