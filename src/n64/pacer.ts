/**
 * N64 核心的步調。核心一圈只跑一個 VI（主機的一次畫面更新），跑完就交還給瀏覽器；
 * 什麼時候跑下一個、來不及的時候哪一張畫面不畫，都由這裡決定，核心自己從不等時間。
 */

/** 螢幕每次更新時，欠到這麼多個 VI 就跑一個。比 1 小，更新的時間有些早晚也還是剛好每次一個。 */
const DUE = 0.3;
/** 同一次更新裡要不要再跑一個，看更新開始時還欠多少，不看這次跑了多久。 */
const MORE_DUE = 0.75;
/** 跑完時已經落後這麼多，就不等下一次更新了。 */
const BEHIND = 1.2;
/** 落後這麼多才少畫一張。 */
const LATE = 2.5;
/** 最多欠這麼多；再多就不追了，遊戲慢下來。要比 LATE 多出一張畫面的時間（最慢的遊戲 3 個 VI 畫一張）。 */
const MAX_DEBT = 6;

export interface Pacer {
  /** 該不該跑下一個 VI。`more`：這次螢幕更新已經跑過，問的是要不要馬上再跑一個。 */
  viDue(rate: number, more: boolean): boolean;
  /** 這張畫面要不要乾脆不畫。絕不會連續兩張都不畫。 */
  leaveOutPicture(): boolean;
  /** 暫停過：從現在重新算起。 */
  restart(): void;
  /** 總共有幾張畫面沒畫。 */
  readonly leftOut: number;
}

/** @param vis 核心到目前為止跑了幾個 VI。 */
export function createPacer(vis: () => number, now: () => number = () => performance.now()): Pacer {
  let start: { time: number; vi: number } | null = null;
  let rate = 60;
  let refreshAt = 0;
  let leftOutLast = false;
  let leftOut = 0;

  const debtAt = (time: number): number => {
    const vi = vis();
    start ??= { time, vi };
    const debt = ((time - start.time) * rate) / 1000 - (vi - start.vi);
    if (debt <= MAX_DEBT) return debt;
    start = { time: time - (MAX_DEBT * 1000) / rate, vi };
    return MAX_DEBT;
  };

  return {
    viDue(newRate, more) {
      if (newRate !== rate) {
        rate = newRate;
        start = null;
      }
      const time = now();
      if (more) return debtAt(time) >= BEHIND || debtAt(refreshAt) >= MORE_DUE;
      refreshAt = time;
      return debtAt(time) >= DUE;
    },
    leaveOutPicture() {
      leftOutLast = !leftOutLast && debtAt(now()) >= LATE;
      if (leftOutLast) leftOut++;
      return leftOutLast;
    },
    restart() {
      start = null;
      leftOutLast = false;
    },
    get leftOut() {
      return leftOut;
    },
  };
}
