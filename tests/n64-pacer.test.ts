import { describe, expect, it } from 'vitest';
import { createPacer } from '../src/n64/pacer';

interface Device {
  /** 螢幕一秒更新幾次。 */
  hz: number;
  /** 主機一秒幾個 VI。 */
  rate?: number;
  /** 幾個 VI 畫一張畫面。 */
  every?: number;
  /** 有畫面的那個 VI 要多久；其他的固定 2 毫秒。 */
  pictureMs?: number;
  /** 更新的時間有早有晚，最多差多少毫秒。 */
  jitterMs?: number;
}

/** 照瀏覽器的做法跑 20 秒：每次更新問一次該不該跑，跑完再問要不要馬上接著跑。 */
function play({ hz, rate = 60, every = 2, pictureMs = 4, jitterMs = 0 }: Device) {
  const seconds = 20;
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  let time = 0;
  let vi = 0;
  let pictures = 0;
  let missedInARow = 0;
  let longestMiss = 0;
  const pacer = createPacer(() => vi, () => time);
  const visPerRefresh = new Set<number>();
  const end = seconds * 1000;

  for (let refresh = 0; time < end; refresh++) {
    const start = refresh * 1000 / hz;
    if (time > start + 1000 / hz) continue; // 上一圈還沒跑完，這次更新就錯過了
    time = Math.max(time, start + random() * jitterMs);
    if (time >= end) break;
    let ran = 0;
    for (let more = false; time < end && pacer.viDue(rate, more); more = true) {
      const drawn = vi % every === 0 && !pacer.leaveOutPicture();
      if (vi % every === 0) {
        missedInARow = drawn ? 0 : missedInARow + 1;
        longestMiss = Math.max(longestMiss, missedInARow);
      }
      if (drawn) pictures++;
      time += drawn ? pictureMs : 2;
      vi++;
      ran++;
    }
    if (refresh > 2) visPerRefresh.add(ran);
  }
  return {
    visPerSecond: vi / seconds, picturesPerSecond: pictures / seconds, leftOut: pacer.leftOut, longestMiss,
    visPerRefresh: [...visPerRefresh].sort(),
  };
}

describe('N64 的步調', () => {
  it.each([
    [30, [2]], [60, [1]], [120, [0, 1]],
  ])('每秒更新 %i 次的螢幕：全速、每張都畫，而且步調整齊', (hz, visPerRefresh) => {
    const result = play({ hz, jitterMs: 3 });
    expect(result.visPerSecond).toBeCloseTo(60, 0);
    expect(result.leftOut).toBe(0);
    expect(result.visPerRefresh).toEqual(visPerRefresh);
  });

  it('歐洲版一秒 50 個 VI，不會跑成 60', () => {
    expect(play({ hz: 60, rate: 50 }).visPerSecond).toBeCloseTo(50, 0);
  });

  it('一張畫面要 30 毫秒：還趕得上，不必少畫', () => {
    const result = play({ hz: 60, pictureMs: 30, jitterMs: 1.5 });
    expect(result.visPerSecond).toBeCloseTo(60, 0);
    expect(result.leftOut).toBe(0);
  });

  it('一張畫面要 45 毫秒：少畫幾張來保住速度，但不會連續兩張都不畫', () => {
    const result = play({ hz: 60, pictureMs: 45, jitterMs: 1.5 });
    expect(result.visPerSecond).toBeGreaterThan(59);
    expect(result.leftOut).toBeGreaterThan(0);
    expect(result.longestMiss).toBe(1);
    expect(result.picturesPerSecond).toBeGreaterThan(15);
  });

  it('怎麼樣都跟不上時遊戲變慢，畫面照樣會動', () => {
    const result = play({ hz: 60, pictureMs: 120 });
    expect(result.visPerSecond).toBeLessThan(40);
    expect(result.longestMiss).toBe(1);
    expect(result.picturesPerSecond).toBeGreaterThan(7);
  });

  it('暫停再久，回來也不會快轉補上', () => {
    let time = 0;
    let vi = 0;
    const pacer = createPacer(() => vi, () => time);
    const runRefresh = () => {
      let ran = 0;
      for (let more = false; pacer.viDue(60, more); more = true) { vi++; ran++; }
      return ran;
    };
    runRefresh();
    time += 60_000;
    pacer.restart();
    expect(runRefresh()).toBe(0); // 從這一刻重新算起，下一次更新才輪到
    time += 1000 / 60;
    expect(runRefresh()).toBe(1);
  });

  it('分頁被瀏覽器停住很久時，最多補六個 VI', () => {
    let time = 0;
    let vi = 0;
    const pacer = createPacer(() => vi, () => time);
    pacer.viDue(60, false);
    time += 60_000;
    let ran = 0;
    for (let more = false; pacer.viDue(60, more); more = true) { vi++; ran++; }
    expect(ran).toBeLessThanOrEqual(6);
  });
});
