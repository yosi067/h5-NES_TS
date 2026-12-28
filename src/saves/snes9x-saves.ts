/**
 * 以前用 Snes9x 跑的超任遊戲，存檔換成自製核心讀得懂的樣子。
 *
 * 2026 年 7 月到 12 月，瑪利歐賽車、超武鬥傳 3、皇家騎士團 2、星海遊俠、天外魔境 ZERO、瑪利歐 RPG 是用 Snes9x 跑的，
 * 存檔放在另外一組位置。開遊戲之前先看一次：那一組比較新就換過來，連同時間和當時的畫面。
 * 之後的存讀都只認自製核心這一組，其他地方不用知道這件事。
 *
 * 舊的那一組留在原位，不刪。被換掉的自製核心存檔（七月以前存的）搬到 old: 開頭的位置。
 */
import { crc32 } from '../app/crc32';
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { base64ToBytes, bytesToBase64, getSafeStorage } from '../app/storage';
import { keepSram } from '../backends/native/native-saves';
import { forgetSaveTime, getSaveTime, noteSaveTime } from '../features/save-meta';
import { copyPicture } from '../features/save-pictures';
import { readBinaryState, writeBinaryState } from '../storage/binary-state-store';
import { showToast } from '../ui/dialogs';
import { EmuWasm } from '../wasm/nes_wasm.js';
import { queueSlotOperation, readPersistentSlot, writePersistentSlot } from './persistent-slot';
import { saveKeyFor } from './save-keys';
import { TEXT_SLOT_FORMAT } from './slot-formats';
import { getSramKey, SRAM_PREFIX } from './sram';

const SLOTS = ['auto', 0, 1, 2, 3, 4] as const;
const STATE = 'emu_savestate_snes_', OLD_STATE = 'emu_savestate_snes9x_', OLD_BATTERY = 'snes9x-save-cache:';

/** 換過的是哪一份，記在 IndexedDB 裡存檔的旁邊：存檔寫得進去，它就寫得進去。 */
const TAKEN = 'snes9x-taken:';
/** 剛從備份檔還原的：不比時間，下次開遊戲就換過來。 */
const RESTORED = 'restored';
const ASIDE = 'old:';

/** 跑這款遊戲的自製核心；這款跑不了的話是 null。真的有東西要換才會準備。 */
type Core = () => EmuWasm | null;

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const print = (bytes: Uint8Array): string => `${bytes.length}.${crc32(bytes).toString(36)}`;

/** 不能用 IndexedDB 的瀏覽器，當作那裡沒有東西。 */
const read = (key: string): Promise<Uint8Array | null> => readBinaryState(key).catch(() => null);

const readTaken = async (oldKey: string): Promise<string | null> => {
  const note = await read(TAKEN + oldKey);
  return note && new TextDecoder().decode(note);
};

const writeTaken = (oldKey: string, note: string): Promise<void> => writeBinaryState(TAKEN + oldKey, encode(note));


/** Snes9x 的即時存檔。備用核心在外面多包一層 RetroArch 的殼。 */
export function isSnes9xState(bytes: Uint8Array): boolean {
  const start = String.fromCharCode(...bytes.subarray(0, 8));
  return start.startsWith('RASTATE') || start === '#!s9xsnp';
}


// ---- 即時存檔、自動存檔 ----

/** 存檔時間從 2026 年 10 月才開始記。兩邊都沒有的話：自製核心七月以後沒跑過這些遊戲，Snes9x 的比較新。 */
export function isOldLater(old: number | null, own: number | null): boolean {
  return own === null || (old !== null && old > own);
}


/** 備用核心先看 IndexedDB，再看 localStorage。 */
async function readOldState(oldKey: string): Promise<Uint8Array | null> {
  const bytes = await read(oldKey);
  if (bytes?.length) return bytes;
  const text = getSafeStorage()?.getItem(oldKey);
  return text ? base64ToBytes(text) : null;
}


async function takeSlot(slot: number | 'auto', core: Core): Promise<void> {
  const storage = getSafeStorage(), key = saveKeyFor('snes', slot), oldKey = saveKeyFor('snes9x', slot);
  const at = getSaveTime(storage, oldKey), taken = await readTaken(oldKey);
  if (taken !== RESTORED && !isOldLater(at, getSaveTime(storage, key))) return;
  const state = await readOldState(oldKey);
  if (!state) return;
  const own = await readPersistentSlot(key, TEXT_SLOT_FORMAT);
  // 同一份只換一次：這一格之後可能又存了新的，只是沒記到時間。
  if (own !== null && taken === print(state)) return;
  const nes = core();
  if (!nes) return;
  if (!nes.importSnes9xState(state)) throw new Error(`${oldKey} 讀不懂`);

  const converted = nes.exportSaveState();
  if (own !== null && own !== converted) await writeBinaryState(ASIDE + key, encode(own));
  // 自動存檔只放在 IndexedDB，讀的時候也只看那裡。
  if (slot === 'auto') await writeBinaryState(key, encode(converted));
  else await writePersistentSlot(key, converted, TEXT_SLOT_FORMAT);
  await writeTaken(oldKey, print(state));
  if (at === null) forgetSaveTime(storage, key); else noteSaveTime(storage, key, at);
  await copyPicture(oldKey, key);
  if (taken === RESTORED) online.onRestore?.([key]);
}


// ---- 遊戲裡的電池存檔 ----

interface OldBattery { save: Uint8Array; rtc: Uint8Array | null; taken: boolean }

/** 備用核心替這款遊戲取的檔名（EmulatorJS 的 getBaseFileName，再由 RetroArch 換副檔名）。 */
export function oldBatteryPath(romName: string): string {
  const name = romName.replace(/[#<$+%>!`&*'|{}/\\?"=@:^\r\n]/g, '').trim();
  return `/data/saves/Snes9x/${name.replace(/\.[^.]*$/, '')}.srm`;
}


function toBytes(value: unknown): Uint8Array | null {
  return Array.isArray(value) && value.every((item) => Number.isInteger(item) && item >= 0 && item <= 0xFF) ? Uint8Array.from(value) : null;
}


/** taken 是這裡加上去的記號。備用核心讀的時候不理它，自己再存一次就不見了，所以看得出有沒有新的進度。 */
export function parseOldBattery(text: string): OldBattery | null {
  try {
    const { save, rtc, taken } = JSON.parse(text) as Record<string, unknown>, bytes = toBytes(save);
    return bytes && { save: bytes, rtc: toBytes(rtc), taken: taken === true };
  } catch {
    return null;
  }
}


/** 整份都是同一個數字：開過遊戲，但是還沒存過。 */
const isBlank = ({ save }: OldBattery): boolean => save.every((value) => value === save[0]);


/**
 * 自製核心的電池存檔：至少補滿 32 KB。
 * 卡帶裡有時鐘的（天外魔境 ZERO），最後 32 個位元組是時鐘：認得出來的字、16 格數字、那是 1970 年起第幾秒的時候。
 */
export function toOwnBattery({ save, rtc }: Pick<OldBattery, 'save' | 'rtc'>): string {
  const battery = new Uint8Array(Math.max(0x8000, save.length));
  battery.set(save);
  if (rtc?.length === 20) {
    const clock = battery.subarray(-32);
    clock.set(encode('RTC-4513'));
    clock.set(rtc.subarray(0, 16), 8);
    clock.set(rtc.subarray(16), 24);
  }
  return bytesToBase64(battery);
}


/** 備用核心自己的檔案。沒用過備用核心的瀏覽器沒有這個資料庫，不能因為看一眼就多出一個空的。 */
function readOldFile(path: string): Promise<Uint8Array | null> {
  return new Promise<Uint8Array | null>((resolve) => {
    const request = indexedDB.open('/data/saves');
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () => resolve(null);
    request.onsuccess = () => {
      const database = request.result, done = (bytes: Uint8Array | null): void => { database.close(); resolve(bytes); };
      try {
        const read = database.transaction('FILE_DATA').objectStore('FILE_DATA').get(path) as IDBRequest<{ contents?: Uint8Array } | undefined>;
        read.onsuccess = () => done(read.result?.contents ? new Uint8Array(read.result.contents) : null);
        read.onerror = () => done(null);
      } catch {
        done(null);
      }
    };
  }).catch(() => null);
}


async function takeBattery(core: Core): Promise<void> {
  const storage = getSafeStorage();
  if (!storage) return;
  const key = getSramKey(), path = oldBatteryPath(runtime.currentRomFilename), cacheKey = OLD_BATTERY + path;
  // 備用核心開遊戲時以 localStorage 這一份為準；八月以前，還有放不下的時候，只有它自己的檔案。
  const cached = parseOldBattery(storage.getItem(cacheKey) ?? ''), save = cached ? null : await readOldFile(path);
  const old = cached ?? (save && { save, rtc: await readOldFile(path.replace(/srm$/, 'rtc')), taken: await readTaken(path) === print(save) });
  if (!old?.save.length || isBlank(old)) return;

  const restored = await readTaken(cacheKey) === RESTORED;
  if (!restored) {
    if (old.taken) return;
    // 電池存檔沒有記時間，看離開遊戲時的自動存檔：換了核心以後玩過，現在這一份才是新的。
    const own = getSaveTime(storage, saveKeyFor('snes', 'auto')), before = getSaveTime(storage, saveKeyFor('snes9x', 'auto'));
    if (storage.getItem(key) && own !== null && (before === null || own > before)) return;
  }
  if (!core()) return;
  const own = storage.getItem(key), battery = toOwnBattery(old);
  if (own && own !== battery) await writeBinaryState(ASIDE + key, encode(own));
  // 放不下就先不記「換過了」，下次再換一遍。
  if (!await keepSram(key, battery)) return;
  if (cached) {
    try { markTaken(storage, cacheKey); } catch { /* 差這幾個字也放不下：下次用自動存檔的時間分辨 */ }
  } else await writeTaken(path, print(old.save));
  if (restored) { await writeTaken(cacheKey, ''); online.onRestore?.([key]); }
}


function markTaken(storage: Storage, cacheKey: string): void {
  const text = storage.getItem(cacheKey);
  if (text && parseOldBattery(text)) storage.setItem(cacheKey, JSON.stringify({ ...JSON.parse(text), taken: true }));
}


// ---- 什麼時候換 ----

/** 開遊戲之前換一次。用另外一顆核心換，不影響要跑的那一顆；哪一份換不成就留在原位，遊戲照開。 */
export async function takeSnes9xSaves(rom: Uint8Array): Promise<void> {
  const cores: EmuWasm[] = [];
  let supported = true, failed = false;
  const core: Core = () => {
    if (cores.length === 0) {
      cores.push(new EmuWasm());
      supported = cores[0].loadSnesRom(rom);
    }
    return supported ? cores[0] : null;
  };
  const attempt = async (job: () => Promise<void>): Promise<void> => {
    try {
      await job();
    } catch (error) {
      console.warn('[存檔] 舊的 Snes9x 存檔沒有換過來:', error);
      failed = true;
    }
  };
  // 電池存檔不能排進存讀的隊伍：放不下的時候要騰空間，騰空間自己也要排隊。
  await attempt(() => takeBattery(core));
  await queueSlotOperation(async () => { for (const slot of SLOTS) await attempt(() => takeSlot(slot, core)); });
  for (const used of cores) used.free();
  if (failed) showToast('⚠️ 有舊存檔換不過來，原檔還留著', true);
}


/**
 * 剛從備份檔還原了這幾格。備份只有換核心以前的那一組，開遊戲時就照它的，不比時間；
 * 備份只有現在這一組，這台裝置上比較舊的那一組就不要再換過來。
 */
export async function noteRestoredSaves(keys: readonly string[]): Promise<void> {
  const storage = getSafeStorage(), restored = new Set(keys);
  const batteries = Array.from({ length: storage?.length ?? 0 }, (_, index) => storage!.key(index)!).filter((key) => key.startsWith(SRAM_PREFIX));
  const pairs = [
    ...keys.filter((key) => key.startsWith(OLD_STATE)).map((old) => [STATE + old.slice(OLD_STATE.length), old]),
    ...keys.filter((key) => key.startsWith(STATE)).map((own) => [own, OLD_STATE + own.slice(STATE.length)]),
    ...batteries.map((own) => [own, OLD_BATTERY + oldBatteryPath(own.slice(SRAM_PREFIX.length))]),
  ];
  for (const [own, old] of pairs) {
    if (restored.has(own) === restored.has(old)) continue;
    const battery = own.startsWith(SRAM_PREFIX);
    if (restored.has(old)) {
      if (battery || await readPersistentSlot(own, TEXT_SLOT_FORMAT) !== null) await writeTaken(old, RESTORED);
    } else if (battery) {
      if (storage) markTaken(storage, old);
    } else {
      const state = await readOldState(old);
      if (state) await writeTaken(old, print(state));
    }
  }
}


// ---- 雲端上換核心以前的版本 ----

/** 這一格以前放在哪裡；不是超任遊戲的存檔就是 null。 */
export function oldSaveKey(key: string): string | null {
  if (key.startsWith(STATE)) return OLD_STATE + key.slice(STATE.length);
  return key === getSramKey() && /\.(smc|sfc|fig)$/i.test(key) ? OLD_BATTERY + oldBatteryPath(key.slice(SRAM_PREFIX.length)) : null;
}


/** 換成現在的格式。即時存檔要用正在跑的這款遊戲換，換完遊戲就在那一刻。讀不懂就是 null。 */
export function convertOldSave(oldKey: string, bytes: Uint8Array): Uint8Array | null {
  if (oldKey.startsWith(OLD_BATTERY)) {
    const old = parseOldBattery(new TextDecoder().decode(bytes));
    return old && encode(toOwnBattery(old));
  }
  return runtime.nes?.importSnes9xState(bytes) ? encode(runtime.nes.exportSaveState()) : null;
}
