/**
 * 幫浮在畫面上的小按鈕找位置：不能蓋到遊戲畫面或手把上的任何按鍵。純計算。
 */
export interface Box { left: number; top: number; right: number; bottom: number }

/** 手把上所有可以按的東西，以及會回大廳的品牌字。 */
export const CONTROLS = '#virtual-controller button, #virtual-controller .dpad, #virtual-controller .n64-stick, #virtual-controller .n64-dpad-mini, #virtual-controller .arcade-stick, #game-home-link';

/** 一個正方形的按鈕放在這裡，和每樣東西都至少隔著 gap。 */
export function isFree(x: number, y: number, size: number, taken: readonly Box[], gap: number): boolean {
  return taken.every((box) => x >= box.right + gap || x + size <= box.left - gap || y >= box.bottom + gap || y + size <= box.top - gap);
}

/** 離按鍵多遠：遠一點不容易誤觸；為了這個，最多願意多移這麼多像素。 */
const GAPS: ReadonlyArray<[gap: number, worth: number]> = [[8, 0], [5, 20], [2, 45]];

/** 想放的位置沒壓到東西就原地不動；壓到了才移到附近的空位。真的沒有空位也不動。 */
export function nearestFree(x: number, y: number, size: number, taken: readonly Box[], width: number, height: number): { x: number; y: number } {
  if (isFree(x, y, size, taken, 0)) return { x, y };
  let best = { x, y }, least = Infinity;
  for (const [gap, worth] of GAPS) {
    // 最近的空位一定貼著某樣東西的邊，所以只要試這些位置。
    const xs = [x, ...taken.flatMap((box) => [Math.ceil(box.right + gap), Math.floor(box.left - gap - size)])].filter((left) => left >= 4 && left + size <= width - 4);
    const ys = [y, ...taken.flatMap((box) => [Math.ceil(box.bottom + gap), Math.floor(box.top - gap - size)])].filter((top) => top >= 4 && top + size <= height - 4);
    for (const left of xs) for (const top of ys) {
      const cost = Math.hypot(left - x, top - y) + worth;
      if (cost < least && isFree(left, top, size, taken, gap)) { best = { x: left, y: top }; least = cost; }
    }
  }
  return best;
}
