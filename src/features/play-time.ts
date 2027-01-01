/**
 * 每款遊戲總共玩了多久、最後一次是什麼時候。3D 收藏室的遊戲盒子背面會寫。
 * 從哪個大廳開始玩都會記；只用自己的一筆紀錄，和遊戲存檔無關。
 */
import { runtime } from '../app/runtime';
import { getSafeStorage } from '../app/storage';

export const PLAY_TIME_KEY = 'h5emu.play-time.v1';
/** 隔多久看一次；兩次之間最多算這麼久，電腦睡著的時間才不會算進去。 */
const BEAT = 5000, MOST = 10;
/** 幾次才寫進瀏覽器一次。 */
const SAVE_EVERY = 3;

export interface Played { seconds: number; at: number }

export class PlayLog {
  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null) {}

  private read(): Record<string, [number, number]> {
    try {
      const value = JSON.parse(this.storage?.getItem(PLAY_TIME_KEY) ?? 'null') as unknown;
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
      return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, [number, number]] => Array.isArray(entry[1]) && entry[1].length === 2 && entry[1].every((n) => Number.isFinite(n) && n >= 0)));
    } catch { return {}; }
  }

  of(file: string): Played | null {
    const entry = this.read()[file];
    return entry ? { seconds: entry[0], at: entry[1] } : null;
  }

  /** 每次都重新讀過再加上去，開兩個分頁也不會互相蓋掉。 */
  add(file: string, seconds: number, at = Date.now()): void {
    if (!file || !(seconds > 0)) return;
    const all = this.read(), before = this.of(file);
    try { this.storage?.setItem(PLAY_TIME_KEY, JSON.stringify({ ...all, [file]: [Math.round((before?.seconds ?? 0) + seconds), at] })); } catch { /* 存不進去就不記，不影響遊戲 */ }
  }
}

export const playLog = new PlayLog(getSafeStorage());

let timer = 0, file = '', waiting = 0, last = 0, beats = 0;

const save = (): void => { playLog.add(file, waiting); waiting = 0; beats = 0; };

/** 停著、開著選單或切到別的分頁時不算在玩。 */
function look(): void {
  const now = performance.now();
  if (!document.hidden && runtime.isRunning) waiting += Math.min(MOST, (now - last) / 1000);
  last = now;
  if (++beats >= SAVE_EVERY) save();
}

const onHide = (): void => {
  // 剛切走的那一刻 document.hidden 已經是 true；到這裡為止的時間要算。
  if (document.hidden) { if (runtime.isRunning) waiting += Math.min(MOST, (performance.now() - last) / 1000); save(); }
  last = performance.now();
};
const onLeave = (): void => { look(); save(); };

export function startPlayClock(): void {
  stopPlayClock();
  file = runtime.currentCatalogFile;
  if (!file) return;
  last = performance.now();
  timer = window.setInterval(look, BEAT);
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', onLeave);
}

export function stopPlayClock(): void {
  if (!timer) return;
  window.clearInterval(timer);
  timer = 0;
  onLeave();
  document.removeEventListener('visibilitychange', onHide);
  window.removeEventListener('pagehide', onLeave);
}
