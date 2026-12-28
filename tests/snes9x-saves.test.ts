import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ entries: new Map<string, Uint8Array>(), broken: false }));
vi.mock('../src/storage/binary-state-store', () => ({
  readBinaryState: async (key: string) => {
    if (store.broken) throw new Error('IndexedDB unavailable');
    return store.entries.get(key)?.slice() ?? null;
  },
  writeBinaryState: async (key: string, data: Uint8Array) => {
    if (store.broken) throw new Error('IndexedDB unavailable');
    store.entries.set(key, data.slice());
  },
}));

const pictures = vi.hoisted(() => ({ copyPicture: vi.fn(async () => {}) }));
vi.mock('../src/features/save-pictures', () => pictures);

/** 假的核心：Snes9x 的存檔是「RASTATE」加內容，換出來是「own:」加內容；內容有「壞」就讀不懂。 */
const cores = vi.hoisted(() => ({ made: 0, freed: 0, supported: true }));
vi.mock('../src/wasm/nes_wasm.js', () => ({
  default: async () => {},
  EmuWasm: class {
    private now = '';
    constructor() { cores.made++; }
    free() { cores.freed++; }
    loadSnesRom() { return cores.supported; }
    importSnes9xState(state: Uint8Array) {
      const text = new TextDecoder().decode(state);
      if (!text.startsWith('RASTATE') || text.includes('壞')) return false;
      this.now = `own:${text.slice(7)}`;
      return true;
    }
    exportSaveState() { return this.now; }
  },
}));

import { online } from '../src/app/online';
import { runtime } from '../src/app/runtime';
import { base64ToBytes, bytesToBase64 } from '../src/app/storage';
import { getSaveTime, noteSaveTime } from '../src/features/save-meta';
import { convertOldSave, isOldLater, isSnes9xState, noteRestoredSaves, oldBatteryPath, oldSaveKey, takeSnes9xSaves, toOwnBattery } from '../src/saves/snes9x-saves';

const ROM = new Uint8Array(8), NAME = 'Super Mario Kart (Japan).sfc';
const OWN = 'emu_savestate_snes_Super_Mario_Kart__Japan__sfc_', OLD = 'emu_savestate_snes9x_Super_Mario_Kart__Japan__sfc_';
const SRAM = `emu_sram_${NAME}`, CACHE = 'snes9x-save-cache:/data/saves/Snes9x/Super Mario Kart (Japan).srm';
const JULY = 1_000, OCTOBER = 2_000, DECEMBER = 3_000;

const encode = (text: string) => new TextEncoder().encode(text);
const inStore = (key: string) => { const bytes = store.entries.get(key); return bytes && new TextDecoder().decode(bytes); };
const time = (key: string) => getSaveTime(localStorage, key);
const putOld = (slot: number | 'auto', text: string, at?: number) => { store.entries.set(OLD + slot, encode(`RASTATE${text}`)); if (at) noteSaveTime(localStorage, OLD + slot, at); };
const putOwn = (slot: number | 'auto', text: string, at?: number) => { store.entries.set(OWN + slot, encode(text)); if (at) noteSaveTime(localStorage, OWN + slot, at); };
const toast = () => document.querySelector('.toast-message')?.textContent ?? '';

/** 2 KB 的電池存檔，前面幾個位元組是進度。 */
const battery = (...progress: number[]) => { const save = new Array(2048).fill(0x60); progress.forEach((value, i) => { save[i] = value; }); return save; };
const putCache = (save: number[], extra: object = {}) => localStorage.setItem(CACHE, JSON.stringify({ save, rtc: null, ...extra }));
const progress = (count = 3) => { const text = localStorage.getItem(SRAM); return text && [...base64ToBytes(text).subarray(0, count)]; };

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.body.innerHTML = '';
  store.entries.clear();
  Object.assign(store, { broken: false });
  Object.assign(cores, { made: 0, freed: 0, supported: true });
  pictures.copyPicture.mockClear();
  runtime.currentRomFilename = NAME;
  online.onRestore = null;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('以前用 Snes9x 存的即時存檔', () => {
  it('每一格都換過來，時間和畫面一起帶著，舊的留在原位', async () => {
    putOld('auto', '離開時', DECEMBER);
    putOld(0, '第一格', OCTOBER);
    putOld(2, '沒有時間');
    localStorage.setItem(`${OLD}1`, bytesToBase64(encode('RASTATE放在小空間')));
    const before = new Map(store.entries);
    await takeSnes9xSaves(ROM);

    expect(['auto', 0, 1, 2, 3].map((slot) => inStore(OWN + slot))).toEqual(['own:離開時', 'own:第一格', 'own:放在小空間', 'own:沒有時間', undefined]);
    expect(['auto', 0, 1, 2].map((slot) => time(OWN + slot))).toEqual([DECEMBER, OCTOBER, null, null]);
    expect(pictures.copyPicture).toHaveBeenCalledWith(`${OLD}auto`, `${OWN}auto`);
    for (const [key, bytes] of before) expect(store.entries.get(key)).toEqual(bytes);
    expect(localStorage.getItem(`${OLD}1`)).toBe(bytesToBase64(encode('RASTATE放在小空間')));
    expect([cores.made, cores.freed, toast()]).toEqual([1, 1, '']);
  });

  it('換核心以後存的比較新，就不動它；沒有東西要換的時候連核心都不用準備', async () => {
    putOld(0, '舊', OCTOBER);
    putOwn(0, '新', DECEMBER);
    await takeSnes9xSaves(ROM);
    expect([inStore(`${OWN}0`), cores.made]).toEqual(['新', 0]);
  });

  it('別台裝置還在用舊的網頁，後來又存了：換過來，被換掉的收在旁邊', async () => {
    putOwn(0, '新網頁存的', OCTOBER);
    putOld(0, '舊網頁後來存的', DECEMBER);
    await takeSnes9xSaves(ROM);
    expect([inStore(`${OWN}0`), inStore(`old:${OWN}0`), time(`${OWN}0`)]).toEqual(['own:舊網頁後來存的', '新網頁存的', DECEMBER]);
  });

  it('兩邊都沒有時間：Snes9x 的比較新，而且只換一次', async () => {
    localStorage.setItem(`${OWN}0`, '七月以前');
    putOld(0, '夏天存的');
    await takeSnes9xSaves(ROM);
    expect([inStore(`${OWN}0`), inStore(`old:${OWN}0`), localStorage.getItem(`${OWN}0`)]).toEqual(['own:夏天存的', '七月以前', null]);
    // 小空間滿了的時候，存檔的時間會記不住
    putOwn(0, '換核心以後存的');
    await takeSnes9xSaves(ROM);
    expect([inStore(`${OWN}0`), inStore(`old:${OWN}0`)]).toEqual(['換核心以後存的', '七月以前']);
  });

  it('有一格讀不懂：其他的照換，告訴玩家原檔還在', async () => {
    putOld('auto', '壞', DECEMBER);
    putOld(0, '好', DECEMBER);
    await takeSnes9xSaves(ROM);
    expect([inStore(`${OWN}auto`), inStore(`${OWN}0`), inStore(`${OLD}auto`)]).toEqual([undefined, 'own:好', 'RASTATE壞']);
    expect(toast()).toContain('原檔還留著');
  });

  it('自製核心跑不了的遊戲維持原樣，也不打擾玩家', async () => {
    cores.supported = false;
    putOld(0, '其他晶片', DECEMBER);
    putCache(battery(1, 2, 3));
    await takeSnes9xSaves(ROM);
    expect([inStore(`${OWN}0`), localStorage.getItem(SRAM), toast()]).toEqual([undefined, null, '']);
  });

  it('不能用 IndexedDB 的瀏覽器，沒有舊存檔就什麼都不說', async () => {
    store.broken = true;
    await takeSnes9xSaves(ROM);
    expect(toast()).toBe('');
  });

  it('時間的比法', () => {
    expect([isOldLater(1, null), isOldLater(null, null), isOldLater(2, 1), isOldLater(1, 1), isOldLater(1, 2), isOldLater(null, 1)]).toEqual([true, true, true, false, false, false]);
  });

  it('認得 Snes9x 的存檔，有沒有外殼都可以', () => {
    expect(['RASTATE\x01', '#!s9xsnp:0012', 'U05FUwE=', ''].map((text) => isSnes9xState(encode(text)))).toEqual([true, true, false, false]);
  });
});

describe('以前用 Snes9x 存的電池存檔', () => {
  it('換過來，舊的只多一個記號，備用核心照樣讀得到', async () => {
    putCache(battery(1, 2, 3));
    await takeSnes9xSaves(ROM);
    expect(progress()).toEqual([1, 2, 3]);
    expect(base64ToBytes(localStorage.getItem(SRAM)!)).toHaveLength(0x8000);
    expect(JSON.parse(localStorage.getItem(CACHE)!)).toEqual({ save: battery(1, 2, 3), rtc: null, taken: true });
  });

  it('換過以後在遊戲裡存的新進度，下次開不會被舊的蓋掉', async () => {
    putCache(battery(1, 2, 3));
    await takeSnes9xSaves(ROM);
    localStorage.setItem(SRAM, toOwnBattery({ save: Uint8Array.from(battery(9, 9, 9)), rtc: null }));
    await takeSnes9xSaves(ROM);
    expect(progress()).toEqual([9, 9, 9]);
  });

  it('七月以前自製核心存的比較舊：換掉，收在旁邊', async () => {
    localStorage.setItem(SRAM, 'anVseQ==');
    putCache(battery(1, 2, 3));
    await takeSnes9xSaves(ROM);
    expect([progress(), inStore(`old:${SRAM}`)]).toEqual([[1, 2, 3], 'anVseQ==']);
  });

  it('雲端送來舊網頁的進度：看誰比較晚離開遊戲', async () => {
    localStorage.setItem(SRAM, toOwnBattery({ save: Uint8Array.from(battery(9, 9, 9)), rtc: null }));
    putOwn('auto', '現在', DECEMBER);
    putOld('auto', '舊網頁', OCTOBER);
    putCache(battery(1, 2, 3));
    await takeSnes9xSaves(ROM);
    expect(progress()).toEqual([9, 9, 9]);
    noteSaveTime(localStorage, `${OLD}auto`, DECEMBER + 1);
    await takeSnes9xSaves(ROM);
    expect(progress()).toEqual([1, 2, 3]);
  });

  it('開過遊戲但沒有存過的，不拿來蓋掉以前的進度', async () => {
    localStorage.setItem(SRAM, 'anVseQ==');
    putCache(battery());
    await takeSnes9xSaves(ROM);
    expect(localStorage.getItem(SRAM)).toBe('anVseQ==');
  });

  it('天外魔境的時鐘一起帶過來', () => {
    const digits = [5, 4, 3, 2, 1, 0, 8, 2, 2, 1, 6, 0, 1, 1, 0, 6], own = base64ToBytes(toOwnBattery({ save: new Uint8Array(0x2000).fill(7), rtc: Uint8Array.from([...digits, 0x78, 0x56, 0x34, 0x12]) }));
    expect(own).toHaveLength(0x8000);
    expect([own[0x1FFF], own[0x2000]]).toEqual([7, 0]);
    expect(new TextDecoder().decode(own.subarray(0x7FE0, 0x7FE8))).toBe('RTC-4513');
    expect([...own.subarray(0x7FE8)]).toEqual([...digits, 0x78, 0x56, 0x34, 0x12, 0, 0, 0, 0]);
  });

  it('瀏覽器空間滿了：不卡住、不記成換過了，下次再換', async () => {
    putCache(battery(1, 2, 3));
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith('emu_sram_')) throw new DOMException('quota', 'QuotaExceededError');
      real.call(this, key, value);
    });
    await takeSnes9xSaves(ROM);
    expect([localStorage.getItem(SRAM), JSON.parse(localStorage.getItem(CACHE)!).taken]).toEqual([null, undefined]);
    full.mockRestore();
    await takeSnes9xSaves(ROM);
    expect(progress()).toEqual([1, 2, 3]);
  });

  it('檔名照備用核心的規則', () => {
    expect(oldBatteryPath(NAME)).toBe('/data/saves/Snes9x/Super Mario Kart (Japan).srm');
    expect(oldBatteryPath('天外魔境_零.smc')).toBe('/data/saves/Snes9x/天外魔境_零.srm');
    expect(oldBatteryPath(" Pokémon #1: Tom & Jerry's v1.2.sfc")).toBe('/data/saves/Snes9x/Pokémon 1 Tom  Jerrys v1.2.srm');
  });
});

describe('從備份檔還原', () => {
  it('備份只有以前的那一組：照備份的，不管這台裝置上的比較新', async () => {
    const restored = vi.fn();
    online.onRestore = restored;
    putOwn(0, '這台裝置的', DECEMBER);
    localStorage.setItem(SRAM, toOwnBattery({ save: Uint8Array.from(battery(9, 9, 9)), rtc: null }));
    putOwn('auto', '這台裝置的', DECEMBER);
    putOld(0, '備份的', JULY);
    putOwn(1, '這台裝置的', DECEMBER);
    putOld(1, '備份的，沒有時間');
    putCache(battery(1, 2, 3), { taken: true });
    await noteRestoredSaves([`${OLD}0`, `${OLD}1`, CACHE]);
    await takeSnes9xSaves(ROM);
    expect([inStore(`${OWN}0`), time(`${OWN}0`), progress()]).toEqual(['own:備份的', JULY, [1, 2, 3]]);
    expect([inStore(`${OWN}1`), time(`${OWN}1`)]).toEqual(['own:備份的，沒有時間', null]);
    expect(restored.mock.calls.flat(2).sort()).toEqual([`${OWN}0`, `${OWN}1`, SRAM].sort());
    // 只照一次：之後再存的就是新的
    putOwn(0, '之後存的', DECEMBER);
    localStorage.setItem(SRAM, toOwnBattery({ save: Uint8Array.from(battery(7, 7, 7)), rtc: null }));
    await takeSnes9xSaves(ROM);
    expect([inStore(`${OWN}0`), progress()]).toEqual(['之後存的', [7, 7, 7]]);
  });

  it('備份只有現在這一組：這台裝置上以前的不會再蓋過去', async () => {
    putOld(0, '這台裝置的', DECEMBER);
    putCache(battery(1, 2, 3));
    putOwn(0, '備份的', OCTOBER);
    localStorage.setItem(SRAM, toOwnBattery({ save: Uint8Array.from(battery(9, 9, 9)), rtc: null }));
    await noteRestoredSaves([`${OWN}0`, SRAM]);
    await takeSnes9xSaves(ROM);
    expect([inStore(`${OWN}0`), progress()]).toEqual(['備份的', [9, 9, 9]]);
  });

  it('備份兩組都有：照平常的比時間', async () => {
    putOld(0, '比較舊', OCTOBER);
    putOwn(0, '比較新', DECEMBER);
    await noteRestoredSaves([`${OLD}0`, `${OWN}0`]);
    await takeSnes9xSaves(ROM);
    expect(inStore(`${OWN}0`)).toBe('比較新');
  });

  it('還原別的遊戲不會留下記號', async () => {
    putOld(0, '沒有現在這一組', OCTOBER);
    await noteRestoredSaves([`${OLD}0`, 'emu_savestate_snes9x_dq4_nes_0', 'emu_savestate_nes_dq_nes_0', 'emu_sram_dq.nes']);
    expect([...store.entries.keys()]).toEqual([`${OLD}0`]);
  });
});

describe('雲端上換核心以前的版本', () => {
  it('知道以前放在哪裡', () => {
    expect([`${OWN}auto`, `${OWN}3`, SRAM].map(oldSaveKey)).toEqual([`${OLD}auto`, `${OLD}3`, CACHE]);
    runtime.currentRomFilename = 'dq.nes';
    expect(['emu_savestate_nes_dq_nes_0', 'emu_sram_dq.nes'].map(oldSaveKey)).toEqual([null, null]);
  });

  it('換成現在的格式；讀不懂就是 null', () => {
    const cache = encode(JSON.stringify({ save: battery(1, 2, 3), rtc: null }));
    expect([...base64ToBytes(new TextDecoder().decode(convertOldSave(CACHE, cache)!)).subarray(0, 3)]).toEqual([1, 2, 3]);
    expect(convertOldSave(CACHE, encode('{}'))).toBeNull();
    runtime.nes = { importSnes9xState: (state: Uint8Array) => state.length > 7, exportSaveState: () => 'own' } as unknown as typeof runtime.nes;
    expect(convertOldSave(`${OLD}0`, encode('RASTATE好'))).toEqual(encode('own'));
    expect(convertOldSave(`${OLD}0`, encode('壞'))).toBeNull();
  });
});
