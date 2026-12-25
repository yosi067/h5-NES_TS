import { beforeEach, describe, expect, it, vi } from 'vitest';

const binaryStore = vi.hoisted(() => ({
  entries: new Map<string, Uint8Array>(),
  failWrites: false,
  failReads: false,
  /** 模擬「交易回報成功，但實際沒有寫進去」。 */
  dropWrites: false,
}));

vi.mock('../src/storage/binary-state-store', () => ({
  readBinaryState: async (key: string) => {
    if (binaryStore.failReads) throw new Error('IndexedDB unavailable');
    const value = binaryStore.entries.get(key);
    return value ? new Uint8Array(value) : null;
  },
  writeBinaryState: async (key: string, data: Uint8Array) => {
    if (binaryStore.failWrites) throw new Error('IndexedDB unavailable');
    if (!binaryStore.dropWrites) binaryStore.entries.set(key, new Uint8Array(data));
  },
}));

import {
  BASE64_SLOT_FORMAT, queueSlotOperation, readPersistentSlot, textSlotFormat, writePersistentSlot,
} from '../src/saves/persistent-slot';

const KEY = 'emu_savestate_nes_game_nes_0';
const NES_FORMAT = textSlotFormat((text) => text.startsWith('NES-SAVE-1:'));
const TEXT_FORMAT = textSlotFormat();
const encode = (text: string) => new TextEncoder().encode(text);

beforeEach(() => {
  localStorage.clear();
  binaryStore.entries.clear();
  binaryStore.failWrites = false;
  binaryStore.failReads = false;
  binaryStore.dropWrites = false;
  vi.restoreAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('既有存檔的讀取（只讀取，不改動）', () => {
  it('舊版存在 localStorage 的 FC 存檔照原樣讀得到，資料留在原位', async () => {
    localStorage.setItem(KEY, 'NES-SAVE-1:legacy');
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:legacy');
    expect(localStorage.getItem(KEY)).toBe('NES-SAVE-1:legacy');
    expect(binaryStore.entries.size).toBe(0);
  });

  it('舊版因額度不足改存 IndexedDB 的 FC 存檔讀得到', async () => {
    binaryStore.entries.set(KEY, encode('NES-SAVE-1:from-idb'));
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:from-idb');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('舊版存在 localStorage 的 SFC／GB／GG 字串存檔讀得到', async () => {
    localStorage.setItem(KEY, 'U05FUwE=');
    expect(await readPersistentSlot(KEY, TEXT_FORMAT)).toBe('U05FUwE=');
    expect(localStorage.getItem(KEY)).toBe('U05FUwE=');
  });

  it('舊版存在 localStorage 的街機存檔（base64）讀得到', async () => {
    localStorage.setItem(KEY, btoa('\x01\x02\xff'));
    expect(Array.from((await readPersistentSlot(KEY, BASE64_SLOT_FORMAT))!)).toEqual([1, 2, 255]);
    expect(localStorage.getItem(KEY)).toBe(btoa('\x01\x02\xff'));
  });

  it('兩邊都有時以 localStorage 為準（它一定比較新）', async () => {
    binaryStore.entries.set(KEY, encode('NES-SAVE-1:older'));
    localStorage.setItem(KEY, 'NES-SAVE-1:newer');
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:newer');
  });

  it('localStorage 是不認得的舊格式時改用 IndexedDB，且不刪除它', async () => {
    localStorage.setItem(KEY, '4e455357#NES-TEMP-2:x');
    binaryStore.entries.set(KEY, encode('NES-SAVE-1:valid'));
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:valid');
    expect(localStorage.getItem(KEY)).toBe('4e455357#NES-TEMP-2:x');
  });

  it('沒有存檔、或 IndexedDB 不能用時回傳 null', async () => {
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBeNull();
    binaryStore.failReads = true;
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBeNull();
    localStorage.setItem(KEY, 'NES-SAVE-1:still-readable');
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:still-readable');
  });
});

describe('寫入：先 IndexedDB，不行才 localStorage', () => {
  it('新存檔寫進 IndexedDB，不占用 localStorage', async () => {
    expect(await writePersistentSlot(KEY, 'NES-SAVE-1:new', NES_FORMAT)).toBe('indexeddb');
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:new');
  });

  it('覆寫舊的 localStorage 存檔：確認寫入後才清掉舊資料，之後讀到新的', async () => {
    localStorage.setItem(KEY, 'NES-SAVE-1:legacy');
    expect(await writePersistentSlot(KEY, 'NES-SAVE-1:new', NES_FORMAT)).toBe('indexeddb');
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:new');
  });

  it('只動被覆寫的那一格，其他格與電池存檔不受影響', async () => {
    localStorage.setItem('emu_savestate_nes_game_nes_1', 'NES-SAVE-1:slot1');
    localStorage.setItem('emu_sram_game.nes', 'c3JhbQ==');
    localStorage.setItem(KEY, 'NES-SAVE-1:legacy');
    await writePersistentSlot(KEY, 'NES-SAVE-1:new', NES_FORMAT);
    expect(localStorage.getItem('emu_savestate_nes_game_nes_1')).toBe('NES-SAVE-1:slot1');
    expect(localStorage.getItem('emu_sram_game.nes')).toBe('c3JhbQ==');
  });

  it('IndexedDB 不能用時退回 localStorage', async () => {
    binaryStore.failWrites = true;
    expect(await writePersistentSlot(KEY, 'NES-SAVE-1:new', NES_FORMAT)).toBe('localStorage');
    expect(localStorage.getItem(KEY)).toBe('NES-SAVE-1:new');
  });

  it('IndexedDB 有較舊的同一格、這次只能寫 localStorage 時，讀到的仍是新的', async () => {
    binaryStore.entries.set(KEY, encode('NES-SAVE-1:older'));
    binaryStore.failWrites = true;
    await writePersistentSlot(KEY, 'NES-SAVE-1:newer', NES_FORMAT);
    binaryStore.failWrites = false;
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:newer');
  });

  it('IndexedDB 回報成功但讀回不符時，不清掉 localStorage，改把新存檔寫在 localStorage', async () => {
    localStorage.setItem(KEY, 'NES-SAVE-1:legacy');
    binaryStore.dropWrites = true;
    expect(await writePersistentSlot(KEY, 'NES-SAVE-1:new', NES_FORMAT)).toBe('localStorage');
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:new');
  });

  it('兩邊都寫不進去時丟出錯誤，原有存檔原封不動', async () => {
    localStorage.setItem(KEY, 'NES-SAVE-1:legacy');
    binaryStore.failWrites = true;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    await expect(writePersistentSlot(KEY, 'NES-SAVE-1:new', NES_FORMAT)).rejects.toThrow();
    expect(localStorage.getItem(KEY)).toBe('NES-SAVE-1:legacy');
    expect(await readPersistentSlot(KEY, NES_FORMAT)).toBe('NES-SAVE-1:legacy');
  });

  it('街機存檔在 IndexedDB 存位元組，退回 localStorage 時存 base64（與舊版相同）', async () => {
    const state = new Uint8Array([1, 2, 255]);
    await writePersistentSlot(KEY, state, BASE64_SLOT_FORMAT);
    expect(Array.from(binaryStore.entries.get(KEY)!)).toEqual([1, 2, 255]);
    binaryStore.failWrites = true;
    await writePersistentSlot(KEY, state, BASE64_SLOT_FORMAT);
    expect(localStorage.getItem(KEY)).toBe(btoa('\x01\x02\xff'));
  });
});

describe('存讀排隊', () => {
  it('存檔還沒寫完就按讀檔，讀到的是剛存的那一份', async () => {
    localStorage.setItem(KEY, 'NES-SAVE-1:legacy');
    const save = queueSlotOperation(() => writePersistentSlot(KEY, 'NES-SAVE-1:new', NES_FORMAT));
    const load = queueSlotOperation(() => readPersistentSlot(KEY, NES_FORMAT));
    expect(await load).toBe('NES-SAVE-1:new');
    await save;
  });

  it('前一個操作失敗不會卡住後面的操作', async () => {
    const failed = queueSlotOperation(async () => { throw new Error('boom'); });
    const next = queueSlotOperation(async () => 'ok');
    await expect(failed).rejects.toThrow('boom');
    expect(await next).toBe('ok');
  });
});
