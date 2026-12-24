/**
 * 卡帶牆排列：純計算、不碰 3D，方便測試。
 * 尺寸對應 3D Builds「Loft 電玩收藏室」裡的 shelf：六格櫃、十層。
 */
import type { SystemKey } from '../app/types';

export const SHELF = {
  bays: 6,
  rows: 10,
  /** 第一格左緣、每格間距與淨寬（公尺）。 */
  x0: -0.15,
  bayPitch: 0.95,
  bayWidth: 0.92,
  /** 最下層板面高度與層距。 */
  y0: 0.35,
  rowPitch: 0.25,
  /** 卡帶站立的深度。 */
  z: -3.79,
  /** 層板前緣。 */
  front: -3.7,
} as const;

export interface ShelfSlot { x: number; y: number; z: number; width: number }
export interface ShelfZone { system: SystemKey; slots: ShelfSlot[]; min: [number, number]; max: [number, number] }

/** 數量不多的主機共用最後一格櫃子。 */
const SMALL_LIMIT = 15;

export function layoutShelf(groups: Array<{ system: SystemKey; count: number }>): ShelfZone[] {
  const present = groups.filter((group) => group.count > 0);
  if (present.length === 0) return [];
  let large = present.filter((group) => group.count > SMALL_LIMIT);
  let small = present.filter((group) => group.count <= SMALL_LIMIT);
  if (large.length > SHELF.bays - (small.length ? 1 : 0)) {
    // 主機比櫃子多時，數量最少的幾台也一起放進共用櫃。
    const sorted = [...large].sort((a, b) => b.count - a.count);
    const keep = new Set(sorted.slice(0, SHELF.bays - 1));
    small = [...small, ...large.filter((group) => !keep.has(group))];
    large = large.filter((group) => keep.has(group));
  }

  // 大宗主機先各分一格，剩下的格子一一補給目前最擠的主機。
  const bays = new Map(large.map((group) => [group, 1]));
  let free = SHELF.bays - large.length - (small.length ? 1 : 0);
  while (free > 0 && large.length > 0) {
    const crowded = large.reduce((a, b) => (a.count / bays.get(a)! >= b.count / bays.get(b)! ? a : b));
    bays.set(crowded, bays.get(crowded)! + 1);
    free--;
  }

  const zones: ShelfZone[] = [];
  let bay = 0;
  for (const group of large) {
    const span = bays.get(group)!;
    const columns = Math.max(4, Math.ceil(group.count / (span * SHELF.rows)));
    zones.push(buildZone(group.system, group.count, bay, span, columns, SHELF.rows - 1, SHELF.rows));
    bay += span;
  }
  if (small.length) {
    let columns = 3;
    const rowsNeeded = (c: number) => small.reduce((sum, group) => sum + Math.ceil(group.count / c), 0);
    while (rowsNeeded(columns) > SHELF.rows) columns++;
    let top = SHELF.rows - 1;
    for (const group of small) {
      const rows = Math.ceil(group.count / columns);
      zones.push(buildZone(group.system, group.count, bay, SHELF.bays - bay, columns, top, rows));
      top -= rows;
    }
  }
  return zones;
}

function buildZone(system: SystemKey, count: number, bay: number, span: number, columns: number, topRow: number, rows: number): ShelfZone {
  const slots: ShelfSlot[] = [];
  const width = SHELF.bayWidth / columns;
  for (let index = 0; index < count; index++) {
    const across = index % (columns * span);
    const row = topRow - Math.floor(index / (columns * span));
    const bayIndex = bay + Math.floor(across / columns);
    slots.push({
      x: SHELF.x0 + bayIndex * SHELF.bayPitch + (across % columns + 0.5) * width,
      y: SHELF.y0 + row * SHELF.rowPitch,
      z: SHELF.z,
      width,
    });
  }
  const left = SHELF.x0 + bay * SHELF.bayPitch;
  return {
    system,
    slots,
    min: [left, SHELF.y0 + (topRow - rows + 1) * SHELF.rowPitch],
    max: [left + span * SHELF.bayPitch - (SHELF.bayPitch - SHELF.bayWidth), SHELF.y0 + (topRow + 1) * SHELF.rowPitch],
  };
}

/** 牆面上的一點落在哪一格；不在任何卡帶上時回傳 -1。 */
export function slotAt(zone: ShelfZone, x: number, y: number): number {
  let best = -1;
  let distance = Infinity;
  zone.slots.forEach((slot, index) => {
    const dx = Math.abs(slot.x - x);
    const dy = y - slot.y;
    if (dx > slot.width / 2 || dy < -0.02 || dy > SHELF.rowPitch - 0.02) return;
    if (dx < distance) { distance = dx; best = index; }
  });
  return best;
}

/** 方向鍵在架上移動：往指定方向找最近的一格。 */
export function neighbour(zone: ShelfZone, from: number, dx: number, dy: number): number {
  const current = zone.slots[from];
  if (!current) return 0;
  let best = from;
  let score = Infinity;
  zone.slots.forEach((slot, index) => {
    if (index === from) return;
    const x = slot.x - current.x;
    const y = slot.y - current.y;
    if (dx !== 0 && (Math.sign(x) !== dx || Math.abs(y) > 0.01)) return;
    if (dy !== 0 && (Math.abs(y) < 0.01 || Math.sign(y) !== dy)) return;
    const value = dx !== 0 ? Math.abs(x) : Math.abs(y) * 4 + Math.abs(x);
    if (value < score) { score = value; best = index; }
  });
  return best;
}
