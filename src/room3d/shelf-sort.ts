/** 卡帶牆的排列方式：純計算，不碰 3D。格子永遠不動，只換每一款站在哪一格。 */
import { GENRE_GROUPS, genreGroupOf } from '../catalog/genre-groups';
import type { ShelfSlot, ShelfZone } from './shelf-layout';

export type SortKey = 'default' | 'year' | 'genre' | 'favorite' | 'unplayed';
export const SORT_KEY = 'h5emu.room3d-sort.v1';

export const SORTS: ReadonlyArray<{ key: SortKey; label: string; hint: string }> = [
  { key: 'default', label: '原本順序', hint: '卡帶都回到原本的位置' },
  { key: 'year', label: '年份', hint: '依年份排好了，最早的在左上角' },
  { key: 'genre', label: '類型', hint: '同類型的排在一起：動作、射擊、RPG、格鬥、運動、益智' },
  { key: 'favorite', label: '最愛', hint: '最愛的排在最前面' },
  { key: 'unplayed', label: '沒玩過', hint: '還沒玩過的排在最前面' },
];

export interface SortFacts { year: string; genre: string; favorite: boolean; played: boolean }

const yearOf = (text: string) => Number(/\d{4}/.exec(text)?.[0] ?? 9999);

/** @returns 依格子的順序（由左到右、由上到下），每一格要放第幾款 */
export function shelfOrder(facts: readonly SortFacts[], key: SortKey): number[] {
  const groups = GENRE_GROUPS.map((group) => group.key);
  const rank: Record<SortKey, (fact: SortFacts) => number> = {
    default: () => 0, year: ({ year }) => yearOf(year), genre: ({ genre, year }) => groups.indexOf(genreGroupOf(genre)) * 10000 + yearOf(year),
    favorite: ({ favorite }) => (favorite ? 0 : 1), unplayed: ({ played }) => (played ? 1 : 0),
  };
  const values = facts.map(rank[key]);
  return facts.map((_, i) => i).sort((a, b) => values[a] - values[b] || a - b);
}

/**
 * 換成新的順序。
 * @param base 這一區原本的格子，由左到右、由上到下
 * @returns 每一款原本站的格子；完全沒變就回傳 null
 */
export function rearrange(zone: ShelfZone, base: readonly ShelfSlot[], order: readonly number[]): ShelfSlot[] | null {
  const before = [...zone.slots];
  order.forEach((rom, place) => { zone.slots[rom] = base[place]; });
  return zone.slots.some((slot, i) => slot !== before[i]) ? before : null;
}

/** 這一區左上角那一格放的是第幾款。 */
export function firstOf(zone: ShelfZone, inView: (slot: ShelfSlot) => boolean = () => true): number {
  let best = 0, score = Infinity;
  zone.slots.forEach((slot, i) => {
    const value = -slot.y * 100 + slot.x;
    if (value < score && inView(slot)) { score = value; best = i; }
  });
  return best;
}
