/**
 * 每日小挑戰：今天的題目、玩了多久、完成了沒有，以及集點卡。
 * 純計算，不碰 3D 和畫面；只用自己的一筆紀錄，和遊戲存檔無關。
 */
import type { SystemKey } from '../app/types';
import type { GenreGroupKey } from '../catalog/genre-groups';

export const DAILY_KEY = 'h5emu.room3d-daily.v1';
/** 完成一次送幾枚遊戲幣；集點卡有幾格、集滿再多送幾枚。 */
export const PRIZE = 2, CARD = 7, CARD_PRIZE = 5;
/** 要玩幾分鐘；「兩台主機」是每一台各玩幾分鐘。 */
const MINUTES = 5, PAIR_MINUTES = 3, OLD = 1986;

/** 出題要知道的事。 */
export interface DailyGame { file: string; title: string; system: SystemKey; year: number; genre: GenreGroupKey; duo: boolean }
/** 從房間的哪裡開始玩的。 */
export type Way = 'gacha' | 'tv' | 'arcade';

export interface DailyLog {
  /** 哪一天（當地時間）。 */
  day: string;
  goal: string;
  /** 今天已經換過題目。 */
  swapped: boolean;
  /** 今天每一款玩了幾秒。 */
  seconds: Record<string, number>;
  /** 今天才第一次玩的遊戲。 */
  fresh: string[];
  via: Record<Way, string[]>;
  done: boolean;
  /** 蓋章的動畫看過了。 */
  seen: boolean;
  /** 一共完成過幾天。 */
  stamps: number;
}

/** 出題時房間裡的狀況。 */
export interface Shelf {
  games: readonly DailyGame[];
  /** 以前玩過的。 */
  known: ReadonlySet<string>;
  /** 房間裡有哪些地方可以去。 */
  ways: ReadonlySet<Way>;
}

type Kind = 'game' | 'fresh' | 'system' | 'genre' | 'old' | 'duo' | 'pair' | Way;
/** 一天輪一種，十天內不重複。 */
const ORDER: readonly Kind[] = ['system', 'gacha', 'game', 'genre', 'tv', 'fresh', 'pair', 'old', 'arcade', 'duo'];
/** N64 在手機上還跑不順，不拿來出題；自己想玩的話一樣算時間。 */
const SYSTEMS: ReadonlyArray<[SystemKey, string]> = [['nes', '紅白機'], ['snes', '超任'], ['arcade', '街機'], ['gb', ' Game Boy '], ['genesis', ' Mega Drive '], ['gg', ' Game Gear ']];
const GENRES: ReadonlyArray<[GenreGroupKey, string]> = [['action', '動作冒險'], ['shooter', '射擊'], ['rpg', 'RPG 或策略'], ['fighting', '格鬥'], ['sports', '運動或賽車'], ['puzzle', '益智']];

/** 當地的日期，寫成 2026-12-25。 */
export const dayOf = (date: Date): string => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
const dayNumber = (day: string) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000) || 0;

export const blankDay = (day: string, stamps = 0): DailyLog => ({ day, goal: '', swapped: false, seconds: {}, fresh: [], via: { gacha: [], tv: [], arcade: [] }, done: false, seen: false, stamps });

export function parseDaily(raw: string | null, day: string): DailyLog {
  try {
    const value = JSON.parse(raw ?? '') as Partial<DailyLog> | null;
    if (!value || typeof value !== 'object') return blankDay(day);
    const stamps = typeof value.stamps === 'number' && Number.isFinite(value.stamps) ? Math.max(0, Math.floor(value.stamps)) : 0;
    if (value.day !== day) return blankDay(day, stamps);
    const files = (list: unknown) => (Array.isArray(list) ? list.filter((file): file is string => typeof file === 'string') : []);
    const via = (value.via ?? {}) as Partial<Record<Way, unknown>>;
    return {
      day, stamps, goal: typeof value.goal === 'string' ? value.goal : '', swapped: value.swapped === true, done: value.done === true, seen: value.seen === true,
      seconds: Object.fromEntries(Object.entries(value.seconds ?? {}).filter(([, seconds]) => typeof seconds === 'number' && seconds > 0)),
      fresh: files(value.fresh), via: { gacha: files(via.gacha), tv: files(via.tv), arcade: files(via.arcade) },
    };
  } catch { return blankDay(day); }
}

interface Goal { text: string; fits(game: DailyGame, log: DailyLog): boolean; pair?: boolean }

/** @returns 看不懂的題目，或指定的遊戲已經不在架上，都是 null */
function goalOf(id: string, games: readonly DailyGame[]): Goal | null {
  const at = id.indexOf(':'), kind = at < 0 ? id : id.slice(0, at), what = at < 0 ? '' : id.slice(at + 1), time = `${MINUTES} 分鐘`;
  const system = SYSTEMS.find(([key]) => key === what), genre = GENRES.find(([key]) => key === what), game = games.find(({ file }) => file === what);
  const goals: Partial<Record<string, Goal | null>> = {
    game: game ? { text: `玩今天的指定遊戲 ${time}：${game.title}`, fits: ({ file }) => file === what } : null,
    system: system ? { text: `玩${system[1]}遊戲 ${time}`, fits: (item) => item.system === what } : null,
    genre: genre ? { text: `玩${genre[1]}遊戲 ${time}`, fits: (item) => item.genre === what } : null,
    fresh: { text: `挑一款從來沒玩過的，玩 ${time}`, fits: ({ file }, log) => log.fresh.includes(file) },
    old: { text: `玩 ${OLD} 年以前的老遊戲 ${time}`, fits: ({ year }) => year <= OLD },
    duo: { text: `玩雙人遊戲 ${time}，找人一起更好玩`, fits: ({ duo }) => duo },
    pair: { text: `玩兩台不同的主機，各 ${PAIR_MINUTES} 分鐘`, fits: () => true, pair: true },
    gacha: { text: `用扭蛋機抽一款，玩 ${time}`, fits: ({ file }, log) => log.via.gacha.includes(file) },
    tv: { text: `去電視前轉台，挑一款玩 ${time}`, fits: ({ file }, log) => log.via.tv.includes(file) },
    arcade: { text: `去街機區挑一台，玩 ${time}`, fits: ({ file }, log) => log.via.arcade.includes(file) },
  };
  return goals[kind] ?? null;
}

const easy = (games: readonly DailyGame[]) => games.filter(({ system }) => system !== 'n64');

/** 這一種題目今天要出什麼；架上湊不出來就是空的。 */
function pose(kind: Kind, n: number, { games, known, ways }: Shelf): string {
  const round = Math.floor(n / ORDER.length), list = easy(games);
  const turn = <T>(items: readonly T[]): T | undefined => items[round % Math.max(1, items.length)];
  if (kind === 'system') { const pick = turn(SYSTEMS.filter(([key]) => list.some(({ system }) => system === key))); return pick ? `system:${pick[0]}` : ''; }
  if (kind === 'genre') { const pick = turn(GENRES.filter(([key]) => list.filter(({ genre }) => genre === key).length >= 3)); return pick ? `genre:${pick[0]}` : ''; }
  // 乘上一個大數再取餘數，連著幾天的指定遊戲才不會是清單上相鄰的。
  if (kind === 'game') return list.length ? `game:${list[(Math.imul(n, 2654435761) >>> 0) % list.length].file}` : '';
  if (kind === 'gacha' || kind === 'tv' || kind === 'arcade') return ways.has(kind) && list.length ? kind : '';
  const enough = { fresh: () => list.some(({ file }) => !known.has(file)), old: () => list.some(({ year }) => year <= OLD), duo: () => list.some(({ duo }) => duo), pair: () => new Set(list.map(({ system }) => system)).size > 1 };
  return enough[kind]() ? kind : '';
}

/** 今天的題目。同一天怎麼算都一樣；換題目時跳到五天後的那一種，不會和明天重複。 */
export function goalFor(day: string, shelf: Shelf, swapped = false): string {
  const n = dayNumber(day), first = swapped ? goalFor(day, shelf) : '';
  for (let i = 0; i < ORDER.length; i++) {
    const id = pose(ORDER[(n + i + (swapped ? 5 : 0)) % ORDER.length], n, shelf);
    if (id && id !== first) return id;
  }
  return '';
}

/** 換了一天、題目還沒出，或指定的遊戲拿下架了，就重新出題。 */
export function readyDay(log: DailyLog, day: string, shelf: Shelf): DailyLog {
  const today = log.day === day ? log : blankDay(day, log.stamps);
  if (!goalOf(today.goal, shelf.games)) today.goal = goalFor(day, shelf);
  return today;
}

export interface Progress { text: string; note: string; ratio: number; reached: boolean }

export function progressOf(log: DailyLog, games: readonly DailyGame[]): Progress | null {
  const goal = goalOf(log.goal, games);
  if (!goal) return null;
  const played = games.filter((game) => log.seconds[game.file] && goal.fits(game, log)).map((game) => ({ system: game.system, seconds: log.seconds[game.file] }));
  if (goal.pair) {
    const need = PAIR_MINUTES * 60, best = [...played.reduce((sum, { system, seconds }) => sum.set(system, (sum.get(system) ?? 0) + seconds), new Map<SystemKey, number>()).values()].sort((a, b) => b - a).slice(0, 2);
    const enough = best.filter((seconds) => seconds >= need).length;
    return { text: goal.text, note: `玩過 ${enough}／2 台`, ratio: best.reduce((sum, seconds) => sum + Math.min(1, seconds / need) / 2, 0), reached: enough === 2 };
  }
  const total = played.reduce((sum, { seconds }) => sum + seconds, 0), need = MINUTES * 60;
  return { text: goal.text, note: `玩了 ${Math.min(MINUTES, Math.floor(total / 60))}／${MINUTES} 分鐘`, ratio: Math.min(1, total / need), reached: total >= need };
}

/** 時間夠了就算完成、蓋一格章。@returns 送幾枚遊戲幣；還沒完成或早就完成了是 0 */
export function finish(log: DailyLog, games: readonly DailyGame[]): number {
  if (log.done || !progressOf(log, games)?.reached) return 0;
  log.done = true;
  log.seen = false;
  log.stamps++;
  return PRIZE + (log.stamps % CARD ? 0 : CARD_PRIZE);
}

/** 記下玩了多久。@param isNew 以前沒玩過 @returns 這一次剛好完成的話送幾枚 */
export function countPlay(log: DailyLog, games: readonly DailyGame[], file: string, seconds: number, isNew: boolean): number {
  if (!file || !(seconds > 0)) return 0;
  log.seconds[file] = (log.seconds[file] ?? 0) + seconds;
  if (isNew && !log.fresh.includes(file)) log.fresh.push(file);
  return finish(log, games);
}

/** 正在玩的這一段先算進去的話，是不是就完成了；不改動紀錄。 */
export function wouldFinish(log: DailyLog, games: readonly DailyGame[], file: string, seconds: number, isNew: boolean): boolean {
  return !log.done && countPlay({ ...log, seconds: { ...log.seconds }, fresh: [...log.fresh] }, games, file, seconds, isNew) > 0;
}

/** 一天可以換一次題目。@returns 有沒有換成 */
export function swapGoal(log: DailyLog, shelf: Shelf): boolean {
  const next = log.done || log.swapped ? '' : goalFor(log.day, shelf, true);
  if (!next || next === log.goal) return false;
  log.goal = next;
  log.swapped = true;
  return true;
}

/** 集點卡上蓋了幾格；集滿的那一天整張都是章，隔天換新的一張。 */
export function stampsOf({ stamps, done }: DailyLog): number { return stamps % CARD || (done && stamps ? CARD : 0); }

/** 這一題要去哪裡，或可以拿哪幾款來玩。 */
export function waysTo(log: DailyLog, { games, known }: Shelf): { way: Way } | { games: DailyGame[] } {
  const { goal: id } = log, goal = goalOf(id, games);
  if (id === 'gacha' || id === 'tv' || id === 'arcade') return { way: id };
  if (!goal || goal.pair) {
    const seen = new Set(games.filter(({ file }) => log.seconds[file] >= PAIR_MINUTES * 60).map(({ system }) => system));
    return { games: easy(games).filter(({ system }) => !seen.has(system)) };
  }
  return { games: id === 'fresh' ? easy(games).filter(({ file }) => !known.has(file)) : (id.startsWith('game:') ? games : easy(games)).filter((game) => goal.fits(game, log)) };
}
