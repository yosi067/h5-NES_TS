import { describe, expect, it } from 'vitest';
import { createPacer, TURN } from '../src/n64/pacer';

interface Device {
  /** 螢幕一秒更新幾次。 */
  hz: number;
  /** 主機一秒幾個 VI。 */
  rate?: number;
  /** 幾個 VI 畫一張畫面。 */
  every?: number;
  /** 有畫面的那個 VI 平均要多久、沒有畫面的要多久，上下各差幾成。 */
  pictureMs?: number;
  viMs?: number;
  spread?: number;
  /** 第五秒時忽然卡住這麼多毫秒。 */
  hiccupMs?: number;
  /** 第五秒起，螢幕有這麼多毫秒不更新（顯示晶片在忙，網頁自己是閒的）。 */
  stallMs?: number;
}

/**
 * 照瀏覽器和核心的做法跑 20 秒。畫在畫布上的東西，瀏覽器在螢幕更新的那一輪做完時才收走；
 * 收走之後還要合成（時間和裝置快慢成正比），趕不上就晚一次更新才出現。
 */
function play({ hz, rate = 60, every = 2, pictureMs = 4, viMs = pictureMs / 3, spread = 0.25, hiccupMs = 0, stallMs = 0 }: Device) {
  const seconds = 20, refreshMs = 1000 / hz, end = seconds * 1000;
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const about = (ms: number) => ms * (1 - spread + 2 * spread * random());

  let time = 0;
  let refreshAt = 0;
  let vi = 0;
  let drawn = 0;
  let missedInARow = 0;
  let longestMiss = 0;
  /** 留在核心裡的、已經畫在畫布上還沒被收走的畫面，各是第幾次更新開始畫的。 */
  let held: number | null = null;
  let onCanvas: number | null = null;
  const shown: { from: number; at: number }[] = [];
  /** 每個 VI 比「一直照著時間跑」晚了多少毫秒。聲音也是這時候做的，太晚就會斷。 */
  const late: number[] = [];
  const isStalled = (at: number) => at > 5000 && at < 5000 + stallMs;
  let drawnInStall = 0;
  const pacer = createPacer(() => vi, { now: () => time, refresh: () => refreshAt });

  /** 輪到核心一次；回傳要不要馬上再輪一次。 */
  const turn = (overdue = false): boolean => {
    for (;;) {
      const what = pacer.turn(rate, held !== null, overdue);
      if (what === TURN.wait) return false;
      if (what === TURN.soon) return true;
      if (what === TURN.show) {
        onCanvas = held;
        held = null;
        time += pictureMs * 0.1;
        continue;
      }
      const isPicture = vi % every === 0;
      const draws = isPicture && !pacer.leaveOutPicture();
      if (isPicture) {
        missedInARow = draws ? 0 : missedInARow + 1;
        longestMiss = Math.max(longestMiss, missedInARow);
      }
      const ms = about(draws ? pictureMs : viMs) + (vi === 5 * rate ? hiccupMs : 0);
      time += ms / 2;
      if (draws) {
        drawn++;
        if (isStalled(time)) drawnInStall++;
        if (held !== null) onCanvas = held; // 還留著就要畫下一張：核心會先把它交出去
        const from = Math.round(refreshAt / refreshMs);
        const holds = pacer.holdPicture();
        held = holds ? from : null;
        if (!holds) onCanvas = from;
      }
      time += ms / 2;
      vi++;
      late.push(time - (vi * 1000) / rate);
      return pacer.turnEnded();
    }
  };

  let soon = false;
  for (let refresh = 0; time < end;) {
    if (soon) {
      soon = turn();
      continue;
    }
    let next = Math.max(refresh + 1, Math.floor(time / refreshMs));
    while (isStalled(next * refreshMs)) next++;
    const waitUntil = time + pacer.patience();
    if (waitUntil < next * refreshMs) {
      time = waitUntil;
      soon = turn(true);
      continue;
    }
    refresh = next;
    refreshAt = refresh * refreshMs;
    time = Math.max(time, refreshAt) + random() * 1.5; // 輪到我們時已經晚了一點
    soon = turn();
    if (onCanvas !== null) {
      const ready = time + about(pictureMs * 0.5);
      shown.push({ from: onCanvas, at: Math.ceil(ready / refreshMs) });
      onCanvas = null;
    }
  }

  // 頭兩秒還在摸索，不算。
  const settled = shown.filter(({ at }) => at > hz * 2);
  const ideal = (every * hz) / rate;
  const uneven = settled.slice(1).filter(({ at }, i) => Math.abs(at - settled[i].at - ideal) >= 1).length;
  return {
    visPerSecond: vi / seconds,
    picturesPerSecond: drawn / seconds,
    leftOut: pacer.leftOut,
    longestMiss,
    delay: pacer.delay,
    lost: drawn - shown.length,
    uneven: uneven / settled.length,
    /** 平常最晚、整段最晚的一個 VI。 */
    latest: { usual: Math.max(...late.slice(2 * rate, 4 * rate)), ever: Math.max(...late.slice(2 * rate)) },
    drawnInStall,
    /** 開始畫之後，平均第幾次更新出現在螢幕上。 */
    refreshesLater: settled.reduce((sum, { from, at }) => sum + at - from, 0) / settled.length,
  };
}

describe('N64 的步調', () => {
  it.each([30, 60, 90, 120])('每秒更新 %i 次的螢幕：全速，每一張都畫、都整齊地出現', (hz) => {
    const result = play({ hz });
    expect(result.visPerSecond).toBeCloseTo(60, 0);
    expect(result.leftOut).toBe(0);
    expect(result.lost).toBeLessThanOrEqual(1);
    expect(result.uneven).toBeLessThan(0.02);
  });

  it('歐洲版一秒 50 個 VI，不會跑成 60', () => {
    expect(play({ hz: 60, rate: 50 }).visPerSecond).toBeCloseTo(50, 0);
  });

  it('畫得快的裝置，畫好就交出去，一點都不多等', () => {
    const result = play({ hz: 60, pictureMs: 3 });
    expect(result.delay).toBe(0);
    expect(result.refreshesLater).toBeCloseTo(1, 1);
  });

  // 螢幕和主機的速度幾乎一樣時，落後的那一點永遠補不回來；那不是裝置太慢。
  it.each([[59.94, 0], [60.06, 0], [60, 20], [60, 40], [60, 90]])('%d Hz、中途卡住 %i 毫秒：之後還是一畫好就交出去', (hz, hiccupMs) => {
    const result = play({ hz, pictureMs: 3, hiccupMs });
    expect(result.delay).toBe(0);
    expect(result.refreshesLater).toBeCloseTo(1, 1);
    expect(result.uneven).toBeLessThan(0.02);
  });

  // 時間各不相同的畫面，有的趕得上這次更新、有的趕不上：統一晚一次，看起來才不會抖。
  it.each([
    [60, 2, 11], [60, 3, 12], [60, 2, 16], [90, 3, 7], [90, 3, 11], [90, 2, 10], [120, 2, 7],
  ])('%i Hz、%i 個 VI 一張、一張約 %i 毫秒：間隔還是一樣長', (hz, every, pictureMs) => {
    const result = play({ hz, every, pictureMs });
    expect(result.visPerSecond).toBeCloseTo(60, 0);
    expect(result.leftOut).toBe(0);
    expect(result.delay).toBeGreaterThan(0);
    expect(result.uneven).toBeLessThan(0.08);
  });

  it('一張要 21 毫秒，比一次更新還久：晚兩次，照樣整齊，也不必少畫', () => {
    const result = play({ hz: 60, every: 3, pictureMs: 21, viMs: 5 });
    expect(result.visPerSecond).toBeCloseTo(60, 0);
    expect(result.leftOut).toBe(0);
    expect(result.lost).toBeLessThanOrEqual(1);
    expect(result.delay).toBe(2);
    expect(result.uneven).toBeLessThan(0.08);
  });

  it('一張畫面要 45 毫秒：少畫幾張來保住速度，但不會連續兩張都不畫', () => {
    const result = play({ hz: 60, pictureMs: 45, viMs: 2 });
    expect(result.visPerSecond).toBeGreaterThan(59);
    expect(result.leftOut).toBeGreaterThan(0);
    expect(result.longestMiss).toBe(1);
    expect(result.picturesPerSecond).toBeGreaterThan(15);
  });

  it('怎麼樣都跟不上時遊戲變慢，畫面照樣會動', () => {
    const result = play({ hz: 60, pictureMs: 120, viMs: 2 });
    expect(result.visPerSecond).toBeLessThan(40);
    expect(result.longestMiss).toBe(1);
    expect(result.picturesPerSecond).toBeGreaterThan(7);
  });

  // 顯示晶片忙的時候，瀏覽器不更新螢幕：聲音不能跟著停，看不到的畫面也不必畫。
  it.each([[60, 2, 4], [60, 3, 12], [90, 3, 4], [90, 3, 11], [120, 2, 4]])('%i Hz、%i 個 VI 一張、一張約 %i 毫秒：螢幕停住 120 毫秒，聲音照樣做出來', (hz, every, pictureMs) => {
    const usual = play({ hz, every, pictureMs }), result = play({ hz, every, pictureMs, stallMs: 120 });
    expect(result.latest.ever - result.latest.usual).toBeLessThan(15);
    expect(result.drawnInStall).toBeLessThanOrEqual(2);
    expect(result.visPerSecond).toBeCloseTo(60, 0);
    expect(result.uneven).toBeLessThan(usual.uneven + 0.02);
  });

  /** 一次螢幕更新裡跑了幾個 VI。 */
  const onScreen = (pacer: ReturnType<typeof createPacer>, run: () => void): number => {
    let ran = 0;
    do {
      if (pacer.turn(60, false) !== TURN.run) break;
      run();
      ran++;
    } while (pacer.turnEnded());
    return ran;
  };

  it('輪到核心時已經晚了幾毫秒，也不影響該在哪一次更新跑', () => {
    const ranAt = (lateMs: (refresh: number) => number): number[] => {
      let time = 0;
      let refreshAt = 0;
      let vi = 0;
      const pacer = createPacer(() => vi, { now: () => time, refresh: () => refreshAt });
      const list: number[] = [];
      for (let refresh = 0; refresh < 300; refresh++) {
        refreshAt = (refresh * 1000) / 90;
        time = refreshAt + lateMs(refresh);
        onScreen(pacer, () => { vi++; list.push(refresh); });
      }
      return list;
    };
    expect(ranAt((refresh) => (refresh * 3.7) % 9)).toEqual(ranAt(() => 0));
  });

  it('暫停再久，回來也不會快轉補上', () => {
    let time = 0;
    let vi = 0;
    const pacer = createPacer(() => vi, { now: () => time, refresh: () => time });
    const refresh = () => onScreen(pacer, () => { vi++; });
    refresh();
    time += 60_000;
    pacer.restart();
    expect(refresh()).toBe(0); // 從這一刻重新算起，下一次更新才輪到
    time += 1000 / 60;
    expect(refresh()).toBe(1);
  });

  it('分頁被瀏覽器停住很久時，最多補六個 VI', () => {
    let time = 0;
    let vi = 0;
    const pacer = createPacer(() => vi, { now: () => time, refresh: () => time });
    pacer.turn(60, false);
    time += 60_000;
    expect(onScreen(pacer, () => { vi++; })).toBeLessThanOrEqual(6);
  });
});
