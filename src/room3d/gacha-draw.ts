/** 扭蛋機抽哪一款：純計算，不碰 3D。收藏紀錄只是一份檔名清單，和存檔無關。 */
export const GACHA_KEY = 'h5emu.room3d-gacha.v1';

export interface GachaLog {
  /** 轉到過的遊戲，最近轉到的在最後面。 */
  drawn: string[];
}

export function parseLog(raw: string | null): GachaLog {
  try {
    const value = JSON.parse(raw ?? '') as GachaLog;
    return { drawn: Array.isArray(value?.drawn) ? value.drawn.filter((file): file is string => typeof file === 'string') : [] };
  } catch {
    return { drawn: [] };
  }
}

/** 每七次有五次從還沒轉到過的遊戲裡挑，收集才會前進；剛玩過、剛轉到的先跳過。 */
const FRESH = 5 / 7;
const SKIP_LATEST = 12;

export function drawGame(files: string[], log: GachaLog, recent: string[], random: () => number = Math.random): string | null {
  if (!files.length) return null;
  const skip = new Set([...log.drawn.slice(-SKIP_LATEST), ...recent.slice(0, 6)]);
  const pool = files.filter((file) => !skip.has(file));
  const seen = new Set(log.drawn), fresh = pool.filter((file) => !seen.has(file));
  const from = fresh.length && (fresh.length === pool.length || random() < FRESH) ? fresh : pool.length ? pool : files;
  return from[Math.min(from.length - 1, Math.floor(random() * from.length))];
}

/** @returns 是不是第一次轉到 */
export function noteDraw(log: GachaLog, file: string): boolean {
  const first = !log.drawn.includes(file);
  log.drawn = [...log.drawn.filter((item) => item !== file), file];
  return first;
}

/** 已經收集到、而且還在架上的款數。 */
export function collected(log: GachaLog, files: string[]): number {
  const seen = new Set(log.drawn);
  return files.reduce((sum, file) => sum + (seen.has(file) ? 1 : 0), 0);
}
