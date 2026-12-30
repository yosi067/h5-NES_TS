/**
 * N64 核心的步調。核心一圈只跑一個 VI（主機的一次畫面更新），跑完就交還給瀏覽器；
 * 什麼時候跑下一個、來不及的時候哪一張畫面不畫、畫好的什麼時候交給螢幕，都由這裡決定，
 * 核心自己從不等時間。
 *
 * 畫面要出現得順，兩張之間隔的時間就要一樣長。畫好之後瀏覽器還要合成、再交給系統，
 * 趕不上這一次就晚一整次更新；如果有的趕上、有的差一點，看起來就會抖。所以：
 *
 * - 畫得快的裝置，在螢幕更新的那一刻就跑，畫面最早出現。
 * - 來不及的裝置，等瀏覽器把這次更新做完才跑，畫面固定晚一次（再慢就兩次）更新交出去。
 *   這樣快的和慢的都趕得上同一次，而且顯示晶片可以和下一段模擬同時工作。
 */

/** 螢幕每次更新時，欠到這麼多個 VI 就跑一個。避開 60、90、120 Hz 會剛好停在上面的數字。 */
const DUE = 0.225;
/** 同一次更新裡要不要再跑一個，看更新的那一刻還欠多少，不看這次跑了多久。 */
const MORE_DUE = 0.75;
/** 已經落後這麼多，就不等下一次更新了。 */
const BEHIND = 1.2;
/** 上次更新之後過了幾次更新的時間還沒有下一次，就當作螢幕停住了，自己先跑。 */
const PATIENCE = 1.7;
/** 落後這麼多才少畫一張。 */
const LATE = 2.5;
/** 最多欠這麼多；再多就不追了，遊戲慢下來。要比 LATE 多出一張畫面的時間（最慢的遊戲 3 個 VI 畫一張）。 */
const MAX_DEBT = 6;

/** 交出去之後到趕上螢幕，大約是跑那一圈的幾倍時間。兩樣都看裝置快慢，所以用倍數。 */
const TO_SCREEN = 0.6;
/** 最近這麼多張裡有 8% 趕不上，就多晚一次；這麼多張裡幾乎都用不到，才少晚一次。 */
const RECENT = 40, LONG = 160;
/** 最多晚這麼多毫秒。 */
const MAX_DELAY_MS = 34;

/** 輪到核心時要它做什麼；數字和核心裡的一樣。 */
export const TURN = {
  /** 沒事，等下一次螢幕更新。 */
  wait: 0,
  /** 跑一個 VI。 */
  run: 1,
  /** 讓瀏覽器先忙完，馬上再輪一次。 */
  soon: 2,
  /** 把留著的畫面交出去，再問一次。 */
  show: 3,
} as const;
export type Turn = (typeof TURN)[keyof typeof TURN];

export interface Clock {
  now(): number;
  /** 這次螢幕更新的時刻。輪到我們時常常已經晚了幾毫秒，用這個判斷，步調才整齊。 */
  refresh(): number;
}

export interface Pacer {
  /** `held`：有一張畫好的畫面留著。`overdue`：這一輪不是螢幕更新，是等不到才開始的。 */
  turn(rate: number, held: boolean, overdue?: boolean): Turn;
  /** 跑完一個 VI。要不要馬上再輪一次，不等下一次螢幕更新。 */
  turnEnded(): boolean;
  /** 等下一次螢幕更新，從現在起最多等幾毫秒。 */
  patience(): number;
  /** 這張畫面要不要乾脆不畫。只要螢幕還在更新，絕不會連續兩張都不畫。 */
  leaveOutPicture(): boolean;
  /** 這張準備好了：先留著（之後 turn 會說什麼時候交出去），還是馬上交出去。 */
  holdPicture(): boolean;
  /** 暫停過：從現在重新算起。 */
  restart(): void;
  /** 總共有幾張畫面沒畫。 */
  readonly leftOut: number;
  /** 現在畫面統一晚幾次螢幕更新交出去。 */
  readonly delay: number;
}

const browserClock: Clock = {
  now: () => performance.now(),
  refresh() {
    const now = performance.now();
    const refresh = Number(document.timeline?.currentTime ?? NaN);
    return refresh <= now && now - refresh < 50 ? refresh : now;
  },
};

/** @param vis 核心到目前為止跑了幾個 VI。 */
export function createPacer(vis: () => number, clock: Clock = browserClock): Pacer {
  let start: { time: number; vi: number } | null = null;
  let rate = 60;
  let refreshAt = 0;
  /** 說好了馬上再輪一次，所以下一次還是同一次螢幕更新。 */
  let goesOn = false;
  let leftOutLast = false;
  let leftOut = 0;
  /** 螢幕停住了：這段時間只求聲音不斷，畫面最多先準備好一張，再多也看不到。 */
  let stalled = false;
  let ready = false;

  /** 最近幾次螢幕更新各隔多久、幾張畫面各隔多久。 */
  const refreshes: number[] = [];
  const pictures: number[] = [];
  /** 最近幾張畫面的那一圈，多久之後跑完；單位是一次更新。 */
  const took: number[] = [];
  /** 畫面晚幾次更新交出去。 */
  let delay = 0;
  /** 現在這個 VI 本來該在哪一次更新跑、有沒有畫面。 */
  let planned = 0;
  let drew = false;
  /** 最近三次更新，輪到的 VI 各晚了幾次更新才跑。 */
  const lags: number[] = [];
  let firstRun = false;
  let lastPicture = 0;
  let showAt = 0;

  const debtAt = (time: number): number => {
    const vi = vis();
    start ??= { time, vi };
    const debt = ((time - start.time) * rate) / 1000 - (vi - start.vi);
    if (debt <= MAX_DEBT) return debt;
    start = { time: time - (MAX_DEBT * 1000) / rate, vi };
    return MAX_DEBT;
  };

  /** 螢幕多久更新一次。偶爾會漏掉幾次，所以不看平均。 */
  const refreshMs = (): number => quantile(refreshes, 0.25) ?? 1000 / 60;

  /** 晚這麼多次的話，花 `turns` 次更新才跑完的畫面趕得上嗎？ */
  const inTime = (turns: number, delayed: number): boolean => turns * (1 + TO_SCREEN) <= delayed + 1;

  const adjustDelay = (now: number): void => {
    const every = refreshMs();
    keepLast(took, (now - planned) / every, LONG);
    keepLast(pictures, planned - lastPicture, RECENT);
    lastPicture = planned;
    if (took.length < RECENT / 2) return;
    if (!inTime(quantile(took.slice(-RECENT), 0.92) ?? 0, delay)) delay++;
    else if (delay > 0 && took.length === LONG && inTime(quantile(took, 0.98) ?? 0, delay - 1)) delay--;
    // 不能晚到下一張都要畫了。
    delay = Math.min(delay, Math.floor(Math.min(MAX_DELAY_MS, quantile(pictures, 0.25) ?? 0) / every + 0.1));
  };

  return {
    turn(newRate, held, overdue = false) {
      if (newRate !== rate) {
        rate = newRate;
        start = null;
      }
      const atRefresh = !goesOn && !overdue;
      goesOn = false;
      if (overdue && !stalled) {
        stalled = true;
        ready = held;
      }
      if (stalled && !atRefresh) {
        drew = false;
        return debtAt(clock.now()) >= BEHIND ? TURN.run : TURN.wait;
      }
      if (atRefresh) {
        stalled = false;
        firstRun = true;
        const time = clock.refresh();
        if (time - refreshAt > 2) keepLast(refreshes, time - refreshAt, RECENT);
        refreshAt = time;
      }
      const every = refreshMs();
      const debt = debtAt(refreshAt);
      const show = held && refreshAt >= showAt - every / 2;
      if (!show && debt < DUE && debtAt(clock.now()) < BEHIND) return TURN.wait;
      if (show || (atRefresh && delay > 0)) goesOn = true;
      if (atRefresh && delay > 0) return TURN.soon;
      if (show) return TURN.show;
      const lag = Math.max(0, Math.floor(((debt - DUE) * 1000) / rate / every));
      if (firstRun) keepLast(lags, lag, 3);
      firstRun = false;
      // 晚了才跑的，往回推到本來該跑的那一次更新。一直都晚一樣多就不算：
      // 螢幕和主機速度一樣時，落後不到一個 VI 永遠補不回來，但間隔一樣長，看不出來。
      planned = refreshAt - Math.max(0, lag - Math.min(...lags)) * every;
      drew = false;
      return TURN.run;
    },
    turnEnded() {
      const now = clock.now();
      if (drew && !stalled) adjustDelay(now);
      // 剛畫好一張、又要晚一次交的，先讓瀏覽器把它收走。
      goesOn = !(drew && delay > 0) && (debtAt(refreshAt) >= MORE_DUE || debtAt(now) >= BEHIND);
      return goesOn;
    },
    patience() {
      const now = clock.now();
      const due = ((BEHIND - debtAt(now)) * 1000) / rate;
      return Math.ceil(Math.max(1, due, stalled ? 0 : refreshAt + PATIENCE * refreshMs() - now));
    },
    leaveOutPicture() {
      leftOutLast = stalled ? ready : !leftOutLast && debtAt(clock.now()) >= LATE;
      if (leftOutLast) leftOut++;
      return leftOutLast;
    },
    holdPicture() {
      drew = true;
      if (stalled) {
        ready = true;
        return false;
      }
      // 晚一次的，現在交出去就剛好：瀏覽器要到下一次更新才會收。
      if (delay < 2) return false;
      const every = refreshMs();
      showAt = planned + (delay - 1) * every;
      return clock.now() < showAt + every;
    },
    restart() {
      start = null;
      goesOn = false;
      leftOutLast = false;
      showAt = 0;
    },
    get leftOut() {
      return leftOut;
    },
    get delay() {
      return delay;
    },
  };
}

function keepLast(list: number[], value: number, count: number): void {
  list.push(value);
  if (list.length > count) list.shift();
}

function quantile(list: readonly number[], share: number): number | undefined {
  return [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))];
}
