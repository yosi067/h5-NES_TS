import { describe, expect, it } from 'vitest';
import { isFree, nearestFree, type Box } from '../src/ui/free-spot';

const box = (left: number, top: number, width: number, height: number): Box => ({ left, top, right: left + width, bottom: top + height });
const SIZE = 34;

describe('☰ 不蓋到按鍵', () => {
  it('沒壓到東西就原地不動，連一個像素都不移', () => {
    expect(nearestFree(151, 300, SIZE, [box(10, 340, 120, 120), box(200, 290, 40, 40)], 393, 852)).toEqual({ x: 151, y: 300 });
  });

  it('剛好貼著按鍵邊緣不算壓到', () => {
    expect(nearestFree(72, 64, SIZE, [box(65, 28, 52, 36)], 852, 393)).toEqual({ x: 72, y: 64 });
  });

  it('橫拿的 N64：從 Z 鍵上移到正下方，不碰到搖桿和畫面', () => {
    const taken = [box(8, 28, 54, 36), box(65, 28, 52, 36), box(32, 142, 115, 115), box(176, 4, 515, 386)];
    const spot = nearestFree(72, 37, SIZE, taken, 852, 393);
    expect(spot).toEqual({ x: 72, y: 72 });
    expect(isFree(spot.x, spot.y, SIZE, taken, 8)).toBe(true);
  });

  it('空間很擠時縮小間隔，還是不能壓到', () => {
    const taken = [box(0, 0, 320, 280), box(205, 324, 36, 24), box(241, 321, 57, 30), box(0, 330, 200, 200)];
    const spot = nearestFree(219, 300, SIZE, taken, 320, 568);
    expect(isFree(spot.x, spot.y, SIZE, taken, 2)).toBe(true);
    expect(Math.hypot(spot.x - 219, spot.y - 300)).toBeLessThan(80);
  });

  it('旁邊有剛好放得下的縫，就不會為了多隔幾個像素跑到很遠的地方', () => {
    const taken = [box(65, 28, 52, 36), box(8, 28, 54, 36), box(20, 104, 95, 95), box(150, 0, 418, 320)];
    expect(nearestFree(72, 29, SIZE, taken, 568, 320)).toEqual({ x: 72, y: 66 });
  });

  it('整個畫面都沒有空位時留在原地', () => {
    expect(nearestFree(100, 100, SIZE, [box(0, 0, 400, 400)], 400, 400)).toEqual({ x: 100, y: 100 });
  });
});
