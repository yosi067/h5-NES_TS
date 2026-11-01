/**
 * 遊戲列表的次級分類：把雜誌風的英文類型（ACTION、SHOOT ’EM UP…）歸成幾個大類。
 */

export type GenreGroupKey = 'action' | 'shooter' | 'rpg' | 'fighting' | 'sports' | 'puzzle' | 'compilation' | 'other';

export const GENRE_GROUPS: ReadonlyArray<{ key: GenreGroupKey; label: string }> = [
  { key: 'action', label: '動作・冒險' },
  { key: 'shooter', label: '射擊' },
  { key: 'rpg', label: 'RPG・策略' },
  { key: 'fighting', label: '格鬥' },
  { key: 'sports', label: '運動・競速' },
  { key: 'puzzle', label: '益智・桌遊' },
  { key: 'compilation', label: '合輯' },
  { key: 'other', label: '其他' },
];

/** 依序比對：運動 RPG 歸運動、卡片 RPG 歸 RPG。 */
const RULES: ReadonlyArray<[RegExp, GenreGroupKey]> = [
  [/COMPILATION/, 'compilation'],
  [/FIGHTING/, 'fighting'],
  [/SPORTS|RACING/, 'sports'],
  [/RPG|STRATEGY|SIMULATION/, 'rpg'],
  [/SHOOT/, 'shooter'],
  [/PUZZLE|BREAKOUT|BOARD|TABLE|MAZE/, 'puzzle'],
  [/ACTION|BEAT|RUN AND GUN|ADVENTURE|PLATFORM/, 'action'],
];

export function genreGroupOf(genre: string): GenreGroupKey {
  const value = genre.toUpperCase();
  return RULES.find(([pattern]) => pattern.test(value))?.[1] ?? 'other';
}

/** 遊戲數量夠多、且至少分得出兩類時才值得顯示分類列。 */
export const GENRE_FILTER_MIN_GAMES = 30;
