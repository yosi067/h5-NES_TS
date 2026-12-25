import { describe, expect, it } from 'vitest';
import { arrange, type Look, paceOf, printSize } from '../src/room3d/photo-camera';
import { frameAt } from '../src/room3d/photo-film';

/** 一格的樣子：把 value 當成畫面上某個會動的東西。 */
const look = (value: number, flat = false): Look => ({ flat, dots: Uint8Array.from([0, 80, 160, value]) });
const count = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('會動的照片', () => {
  it('照片放大整數倍、比例照遊戲，每一行像素都在', () => {
    expect(printSize(224, 4 / 3)).toEqual({ width: 597, height: 448, crisp: true });
    expect(printSize(144, 160 / 144)).toEqual({ width: 640, height: 576, crisp: true });
    // 直式的街機
    expect(printSize(288, 224 / 288)).toEqual({ width: 448, height: 576, crisp: true });
    // 核心自己放大過的畫面太大，才縮小
    expect(printSize(532, 760 / 532)).toEqual({ width: 640, height: 448, crisp: false });
  });

  it('照時間排，空白的那幾格停在前一格', () => {
    const looks = count(15).map((i) => look(i * 16, i === 0 || i === 5 || i === 6));
    // 大圖是繞著寫的：最舊的一格在第 4 格。
    const order = count(15).map((i) => (i + 4) % 15);
    expect(arrange(looks, order)).toEqual([4, 4, 4, 7, 8, 9, 10, 11, 12, 13, 14, 14, 1, 2, 3]);
    // 最前面就是空白的，先放第一張有內容的。
    expect(arrange(looks, count(15))!.slice(0, 2)).toEqual([1, 1]);
  });

  it('太短、沒有動靜、或幾乎都是空白時，就只是一張照片', () => {
    expect(arrange(count(8).map((i) => look(i * 30)), count(8))).toBeNull();
    expect(arrange(count(30).map((i) => look(100 + i % 3)), count(30))).toBeNull();
    expect(arrange(count(30).map((i) => look(i * 8, i > 8)), count(30))).toBeNull();
    expect(arrange([], [])).toBeNull();
  });

  it('暫停過的空檔不會讓速度算錯', () => {
    expect(paceOf(count(30).map((i) => i * 100))).toBeCloseTo(10);
    expect(paceOf([0, 100, 200, 60_200, 60_300])).toBeCloseTo(4 / 0.55, 1);
    expect(paceOf([5])).toBe(0);
  });

  it('播的時候先倒回去再從頭播，頭尾都停在原本那張', () => {
    expect(frameAt(0, 30, 10)).toBe(29);
    expect(frameAt(0.25, 30, 10)).toBe(15);
    expect(frameAt(0.5, 30, 10)).toBe(0);
    expect(frameAt(2, 30, 10)).toBe(15);
    expect(frameAt(3.45, 30, 10)).toBe(29);
    expect(frameAt(9, 30, 10)).toBe(29);
    expect(frameAt(Infinity, 30, 10)).toBe(29);
    // 往回和往前都不會跳出範圍
    for (let t = 0; t < 6; t += 0.01) { const at = frameAt(t, 24, 7.5); expect(at).toBeGreaterThanOrEqual(0); expect(at).toBeLessThan(24); }
  });
});
