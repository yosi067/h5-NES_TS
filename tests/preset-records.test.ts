import { afterEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock('../src/features/save-backup', () => ({
  N64_SAVE_PREFIX: '/mupen64plus/saves/',
  listN64Saves: async () => [...files].map(([key, bytes]) => [key, new Uint8Array(bytes)]),
  writeN64Saves: async (entries: [string, Uint8Array][]) => { for (const [key, bytes] of entries) files.set(key, new Uint8Array(bytes)); },
}));

import { n64Print, placedMessage, placeN64Records, placeRecords } from '../src/saves/preset-records';
import { type Book, BOOKS, ootSum } from '../src/saves/record-books';
import { recordsOf } from '../src/saves/record-data';

afterEach(() => files.clear());

const SIZES: Record<string, number> = { ocarina: 0x8000, mario64: 0x200 };
const games = Object.keys(BOOKS), blank = (id: string): Uint8Array => new Uint8Array(SIZES[id] ?? 0x8000);
/** 有一格是玩家自己的：拿做好的紀錄改幾個位元組來當。 */
const withPlayer = (id: string, slot: number): Uint8Array => { const save = blank(id); BOOKS[id].put(save, slot, recordsOf(id)[0].data); return save; };
const usedSlots = (book: Book, save: Uint8Array): number[] => Array.from({ length: book.slots }, (_, i) => i).filter((slot) => book.used(save, slot));
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((value, i) => value === b[i]);

type Area = [from: number, size: number];
/** 每一格佔哪些地方；own 是放過的記號和遊戲認得存檔的檔頭。時之笛的位元組四個一組反過來。 */
const AREAS: Record<string, { turned?: number; of(slot: number): Area[]; own: Area[] }> = {
  ocarina: { turned: 3, of: (slot) => [slot, slot + 3].map((copy) => [0x20 + copy * 0x1450, 0x1450]), own: [[0, 12], [0x7FF0, 4]] },
  mario64: { of: (slot) => [[slot * 0x70, 0x70]], own: [[0x1C0, 0x40]] },
  ff6: { of: (slot) => [[slot * 0xA00, 0xA00]], own: [[0x1FF8, 8], [0x7FF0, 4]] },
  chrono: { of: (slot) => [[slot * 0xA00, 0xA00], [0x1FF0 + slot * 2, 2], [0x1FF8 + slot * 2, 2]], own: [[0x7FF0, 4]] },
  mana2: { of: (slot) => [[slot * 0x400, 0x2BC], [slot * 0x400 + 0x1000, 0x2BC]], own: [[0x7FF0, 4]] },
  mana3: { of: (slot) => [[slot * 0x800, 0x800]], own: [[0x7FF0, 4]] },
};

describe.each(games)('%s 的滿級紀錄', (id) => {
  const book = BOOKS[id], records = recordsOf(id), last = book.slots - 1;

  it('全新的存檔：放在最後兩格，第一格留給玩家', () => {
    const save = blank(id), placed = placeRecords(save, book, records);
    expect(usedSlots(book, save)).toEqual([last - 1, last]);
    expect(placed).toEqual([{ slot: book.slotName(last - 1), name: records[0].name }, { slot: book.slotName(last), name: records[1].name }]);
  });

  it('只放一次；玩家後來清掉了也不會再放', () => {
    const save = blank(id), empty = blank(id);
    placeRecords(save, book, records);
    const given = book.given(save);
    expect(given).toBe(3);
    expect(placeRecords(save, book, records)).toEqual([]);
    book.remember(empty, given);
    const before = new Uint8Array(empty);
    expect(placeRecords(empty, book, records)).toEqual([]);
    expect(same(before, empty)).toBe(true);
  });

  it.each(Array.from({ length: BOOKS[id].slots }, (_, i) => i))('玩家用了第 %i 個位置：那一格一個位元組都沒變', (slot) => {
    const save = withPlayer(id, slot), before = new Uint8Array(save);
    placeRecords(save, book, records);
    const kept = blank(id);
    // 把放進去的兩格清掉、只留玩家那格來比：做法是重新放一次玩家那格，再看內容。
    book.put(kept, slot, records[0].data);
    expect(book.used(save, slot)).toBe(true);
    const slotOnly = (whole: Uint8Array): number[] => { const alone = blank(id); book.put(alone, slot, records[0].data); return [...alone.keys()].filter((i) => alone[i] !== 0).map((i) => whole[i]); };
    expect(slotOnly(save)).toEqual(slotOnly(before));
    expect(usedSlots(book, save)).toContain(slot);
    expect(usedSlots(book, save).length).toBe(Math.min(book.slots, 3));
  });

  it.each(Array.from({ length: BOOKS[id].slots }, (_, i) => i))('玩家用了第 %i 個位置：只動放紀錄的格子和自己的記號', (slot) => {
    const save = withPlayer(id, slot), { turned = 0, of, own } = AREAS[id], every = Array.from({ length: book.slots }, (_, i) => i);
    const inside = (areas: Area[], i: number): boolean => areas.some(([from, size]) => (i ^ turned) >= from && (i ^ turned) < from + size);
    // 格子以外的地方隨便填：遊戲可能在那裡記了別的東西。
    for (const i of save.keys()) if (!inside([...own, ...every.flatMap(of)], i)) save[i] = i * 7 + 1;
    const before = new Uint8Array(save), placed = placeRecords(save, book, records).map((one) => one.slot);
    const allowed = [...own, ...every.filter((one) => placed.includes(book.slotName(one))).flatMap(of)];
    expect(placed.length).toBe(2);
    expect([...save.keys()].filter((i) => save[i] !== before[i] && !inside(allowed, i))).toEqual([]);
  });

  it('只剩一格空的就先放後期；全滿就什麼都不做，之後空出來再放', () => {
    const save = blank(id);
    for (let slot = 1; slot < book.slots; slot++) book.put(save, slot, records[0].data);
    expect(placeRecords(save, book, records)).toEqual([{ slot: book.slotName(0), name: records[1].name }]);
    expect(book.given(save)).toBe(2);
    const full = blank(id);
    for (let slot = 0; slot < book.slots; slot++) book.put(full, slot, records[0].data);
    const before = new Uint8Array(full);
    expect(placeRecords(full, book, records)).toEqual([]);
    expect(same(before, full)).toBe(true);
  });
});

describe('薩爾達傳說 時之笛', () => {
  it('檢查碼對、寫著 ZELDAZ、每格都有一份一樣的備份', () => {
    for (const { data } of recordsOf('ocarina')) {
      expect(data.length).toBe(0x1354);
      expect(data[0x1352] << 8 | data[0x1353]).toBe(ootSum(data));
      expect(String.fromCharCode(...data.subarray(0x1C, 0x22))).toBe('ZELDAZ');
    }
  });

  it('檢查碼壞掉、但看得出有人存過的格子不去動', () => {
    const save = blank('ocarina');
    [...'ZELDAZ'].forEach((letter, i) => { save[(0x20 + 2 * 0x1450 + 0x1C + i) ^ 3] = letter.charCodeAt(0); });
    placeRecords(save, BOOKS.ocarina, recordsOf('ocarina'));
    expect(usedSlots(BOOKS.ocarina, save)).toEqual([0, 1, 2]);
    expect(save[(0x20 + 2 * 0x1450) ^ 3]).toBe(0);
  });
});

describe('超任遊戲開機時會看的地方', () => {
  const word = (save: Uint8Array, at: number): number => save[at] | save[at + 1] << 8;

  it('太空戰士 6：四個記號都寫上，不然遊戲一開機就全部清掉；原本的雜訊不會變成紀錄', () => {
    const save = blank('ff6').fill(0x60);
    placeRecords(save, BOOKS.ff6, recordsOf('ff6'));
    expect([0x1FF8, 0x1FFA, 0x1FFC, 0x1FFE].map((at) => word(save, at))).toEqual([0xE41B, 0xE41B, 0xE41B, 0xE41B]);
    expect(usedSlots(BOOKS.ff6, save)).toEqual([1, 2]);
  });

  it('超時空之鑰：全新的卡帶不會以為已經破關過', () => {
    const save = blank('chrono').fill(0x60);
    placeRecords(save, BOOKS.chrono, recordsOf('chrono'));
    expect([...save.subarray(0x1FE0, 0x1FE3)]).toEqual([0, 0, 0]);
  });

  it('聖劍傳說 2、3：全新的卡帶，讀檔的游標停在有紀錄的那一格', () => {
    const second = blank('mana2'), third = blank('mana3');
    placeRecords(second, BOOKS.mana2, recordsOf('mana2'));
    placeRecords(third, BOOKS.mana3, recordsOf('mana3'));
    expect(second[0x1FFF]).toBe(3);
    expect(word(third, 0x4E)).toBe(2);
  });
});

describe('放進 N64 的存檔', () => {
  const rom = (print: string, swap = 0): ArrayBuffer => {
    const bytes = new Uint8Array(0x1000), put = (at: number, value: number): void => { bytes[at ^ swap] = value; };
    [0x80, 0x37, 0x12, 0x40].forEach((value, i) => put(i, value));
    print.match(/../g)!.forEach((pair, i) => put(0x10 + i, parseInt(pair, 16)));
    return bytes.buffer;
  };
  const MARIO = '/mupen64plus/saves/Super Mario 64 (U) [!].eep', MARIO_PRINT = '635a2bff8b022326';

  it('三種位元組排列都認得', () => {
    for (const swap of [0, 1, 3]) expect(n64Print(rom(MARIO_PRINT, swap))).toBe(MARIO_PRINT);
    expect(n64Print(new ArrayBuffer(8))).toBe('');
  });

  it('沒存過：做一份新的；存過：只加在空格，並說放在哪裡', async () => {
    const placed = await placeN64Records(rom(MARIO_PRINT));
    expect(placedMessage(placed)).toBe('🎁 滿級紀錄放好了：MARIO C前期、MARIO D後期');
    expect(files.get(MARIO)!.length).toBe(0x200);
    expect(await placeN64Records(rom(MARIO_PRINT))).toEqual([]);
    files.clear();
    files.set(MARIO, withPlayer('mario64', 3));
    expect((await placeN64Records(rom(MARIO_PRINT))).map((one) => one.slot)).toEqual(['MARIO B', 'MARIO C']);
  });

  it('別的遊戲、改過的版本、大小不對的存檔都不碰', async () => {
    expect(await placeN64Records(rom('0123456789abcdef'))).toEqual([]);
    expect(files.size).toBe(0);
    files.set(MARIO, new Uint8Array(16));
    expect(await placeN64Records(rom(MARIO_PRINT))).toEqual([]);
    expect(files.get(MARIO)!.length).toBe(16);
  });
});
