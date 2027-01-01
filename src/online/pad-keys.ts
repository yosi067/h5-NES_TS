/**
 * 手機手把和遊戲之間說好的按鍵順序。手把頁和遊戲頁都用這一份。
 */
import { type PadLook } from '../input/pad-look';

export { padLook, type PadFace, type PadLook } from '../input/pad-look';

export const DIRECTIONS = ['up', 'down', 'left', 'right'] as const;
/** 一般按鍵最多六顆，從這個位元開始。 */
export const FACE = 4, START = 10, SELECT = 11;

/** 第幾個位元是哪個動作。 */
export function padActions({ layout, faces: list }: PadLook): Array<string | null> {
  const actions: Array<string | null> = Array.from({ length: 12 }, () => null);
  DIRECTIONS.forEach((direction, bit) => { actions[bit] = layout === 'n64' ? `analog-${direction}` : direction; });
  list.forEach(({ action }, i) => { actions[FACE + i] = action; });
  actions[START] = 'start';
  actions[SELECT] = layout === 'arcade' ? 'coin' : layout === 'n64' ? 'l' : 'select';
  return actions;
}
