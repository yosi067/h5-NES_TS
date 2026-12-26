/**
 * 手機手把和遊戲之間說好的按鍵順序。手把頁和遊戲頁都用這一份。
 */
export const DIRECTIONS = ['up', 'down', 'left', 'right'] as const;
/** 一般按鍵最多六顆，從這個位元開始。 */
export const FACE = 4, START = 10, SELECT = 11;

export interface PadFace { label: string; action: string }
export interface PadLook {
  /** 遊戲頁的按鍵配置（src/ui/input-bindings.ts）。 */
  layout: 'nes' | 'snes' | 'arcade' | 'n64';
  faces: PadFace[];
  select: string;
}

const faces = (...list: string[]): PadFace[] => list.map((item) => { const [label, action] = item.split(':'); return { label, action: action ?? label.toLowerCase() }; });

/** 每一台主機的手把長什麼樣子。 */
export function padLook(system: string, buttons = 6): PadLook {
  switch (system) {
    case 'snes': return { layout: 'snes', faces: faces('B', 'A', 'Y', 'X', 'L', 'R'), select: 'SELECT' };
    // MD 的 A、B、C 在這個專案接到超任手把的 Y、B、A（src/ui/controller-layout.ts）。
    case 'genesis': return { layout: 'snes', faces: faces('A:y', 'B:b', 'C:a', 'X:l', 'Y:x', 'Z:r'), select: 'MODE' };
    case 'arcade': return { layout: 'arcade', faces: faces('A', 'B', 'C', 'D', 'E', 'F').slice(0, buttons), select: '投幣' };
    case 'n64': return { layout: 'n64', faces: faces('B', 'A', 'Z', 'R', '◀:c-left', '▶:c-right'), select: 'L' };
    default: return { layout: 'nes', faces: faces('B', 'A'), select: 'SELECT' };
  }
}

/** 第幾個位元是哪個動作。 */
export function padActions({ layout, faces: list }: PadLook): Array<string | null> {
  const actions: Array<string | null> = Array.from({ length: 12 }, () => null);
  DIRECTIONS.forEach((direction, bit) => { actions[bit] = layout === 'n64' ? `analog-${direction}` : direction; });
  list.forEach(({ action }, i) => { actions[FACE + i] = action; });
  actions[START] = 'start';
  actions[SELECT] = layout === 'arcade' ? 'coin' : layout === 'n64' ? 'l' : 'select';
  return actions;
}
