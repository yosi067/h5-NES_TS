/**
 * 滿級紀錄：有幾款遊戲開始時，把做好的「前期」和「後期」紀錄放進遊戲自己的空格，不用玩家做什麼。
 *
 * 從最後一格往前放，玩家自己的那幾格完全不動；每份只放一次（怎麼記得，見 record-books.ts）。
 * 認的是遊戲的內容，不是檔名：換了別的版本就不放，因為存檔的格式可能不一樣。
 */
import { crc32 } from '../app/crc32';
import { listN64Saves, N64_SAVE_PREFIX, writeN64Saves } from '../features/save-backup';
import type { Book } from './record-books';

/** 內容正好是這一份的遊戲。SFC 看整個檔案的 CRC-32，N64 看卡帶自己寫在檔頭的那一組。 */
const SFC_GAMES: { size: number; crc: number; id: string }[] = [
  { size: 3670528, crc: 0x9a4375e7, id: 'ff6' },
  { size: 4194304, crc: 0x4d3e335c, id: 'chrono' },
  { size: 3145728, crc: 0x022c0cdd, id: 'mana2' },
  { size: 4194304, crc: 0x863ed0b8, id: 'mana3' },
];
const N64_GAMES: Record<string, { id: string; file: string; size: number }> = {
  '693ba2aeb7f14e9f': { id: 'ocarina', file: 'Legend of Zelda, The - Ocarina of Time (U) (V1.2) [!].sra', size: 0x8000 },
  '635a2bff8b022326': { id: 'mario64', file: 'Super Mario 64 (U) [!].eep', size: 0x200 },
};

export interface PresetRecord { name: string; data: Uint8Array }
export interface Placed { slot: string; name: string }

/** 把還沒放過的紀錄放進空格。放了哪幾份就回傳哪幾份，同時改掉 save。 */
export function placeRecords(save: Uint8Array, book: Book, records: readonly PresetRecord[]): Placed[] {
  let given = book.given(save);
  const placed: Placed[] = [];
  // 排在後面的（後期）先放，放在最後面的空格。
  let slot = book.slots - 1;
  for (let i = records.length - 1; i >= 0; i--) {
    if (given >> i & 1) continue;
    while (slot >= 0 && book.used(save, slot)) slot--;
    if (slot < 0) break;
    book.put(save, slot, records[i].data);
    given |= 1 << i;
    placed.unshift({ slot: book.slotName(slot), name: records[i].name });
  }
  if (placed.length) book.remember(save, given);
  return placed;
}

/** 這一款的紀錄；記得同一份就好，讀檔之後還要再看一次。 */
export type Records = (save: Uint8Array) => Placed[];

async function load(id: string): Promise<Records | null> {
  try {
    const { BOOKS } = await import('./record-books'), { recordsOf } = await import('./record-data');
    return (save) => placeRecords(save, BOOKS[id], recordsOf(id));
  } catch (error) {
    // 沒有連線、還沒存到裝置裡：遊戲照開，下次再放。
    console.warn('[滿級紀錄] 沒有載到:', error);
    return null;
  }
}

export function sfcRecords(rom: Uint8Array): Promise<Records | null> {
  const sameSize = SFC_GAMES.filter((game) => game.size === rom.length);
  const crc = sameSize.length ? crc32(rom) : 0, game = sameSize.find((one) => one.crc === crc);
  return game ? load(game.id) : Promise.resolve(null);
}

/** 檔頭 0x10 起的八個位元組；三種位元組排列都認得。 */
export function n64Print(rom: ArrayBuffer): string {
  if (rom.byteLength < 0x40) return '';
  const header = new Uint8Array(rom, 0, 0x40), swap = header[0] === 0x37 ? 1 : header[0] === 0x40 ? 3 : 0;
  return Array.from({ length: 8 }, (_, i) => header[(0x10 + i) ^ swap].toString(16).padStart(2, '0')).join('');
}

/** N64 的存檔是核心開始時從瀏覽器讀的一個檔案，所以要在那之前放好。 */
export async function placeN64Records(rom: ArrayBuffer): Promise<Placed[]> {
  const game = N64_GAMES[n64Print(rom)], place = game ? await load(game.id) : null;
  if (!place) return [];
  const path = N64_SAVE_PREFIX + game.file, old = (await listN64Saves()).find(([key]) => key === path)?.[1];
  // 大小不對的不是這一款自己存的，不去動它。
  if (old && old.length < game.size) return [];
  const save = old ?? new Uint8Array(game.size), placed = place(save);
  if (placed.length) await writeN64Saves([[path, save]]);
  return placed;
}

export const placedMessage = (placed: readonly Placed[]): string => `🎁 滿級紀錄放好了：${placed.map(({ slot, name }) => `${slot}${name}`).join('、')}`;
