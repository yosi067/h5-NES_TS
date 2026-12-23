import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SystemKey } from '../src/app/types';
import { MOODS, withSwitches } from '../src/room3d/lighting';
import { TRACKS } from '../src/room3d/lofi';
import { chooseQuality, ResolutionGovernor } from '../src/room3d/quality';
import { findFreeSpot } from '../src/room3d/quick-toggle';
import { layoutShelf, neighbour, SHELF, slotAt } from '../src/room3d/shelf-layout';

const groups = (counts: Partial<Record<SystemKey, number>>) =>
  (Object.entries(counts) as Array<[SystemKey, number]>).map(([system, count]) => ({ system, count }));
const catalogue = groups({ nes: 143, gb: 5, snes: 38, arcade: 31, gg: 4, genesis: 8, n64: 6 });

describe('卡帶牆排列', () => {
  it('每一款遊戲都有自己的位置，不重疊也不超出櫃子', () => {
    const zones = layoutShelf(catalogue);
    const slots = zones.flatMap((zone) => zone.slots);
    expect(slots).toHaveLength(235);
    expect(new Set(slots.map((slot) => `${slot.x.toFixed(4)},${slot.y.toFixed(4)}`)).size).toBe(235);
    for (const slot of slots) {
      expect(slot.x - slot.width / 2).toBeGreaterThanOrEqual(SHELF.x0 - 1e-6);
      expect(slot.x + slot.width / 2).toBeLessThanOrEqual(SHELF.x0 + SHELF.bays * SHELF.bayPitch + 1e-6);
      expect(slot.y).toBeGreaterThanOrEqual(SHELF.y0 - 1e-6);
      expect(slot.y).toBeLessThanOrEqual(SHELF.y0 + (SHELF.rows - 1) * SHELF.rowPitch + 1e-6);
    }
  });

  it('遊戲變多、只有一台主機或沒有遊戲時仍排得下', () => {
    expect(layoutShelf([])).toEqual([]);
    expect(layoutShelf(groups({ nes: 1 }))[0].slots).toHaveLength(1);
    const many = layoutShelf(groups({ nes: 900, snes: 300, arcade: 200, genesis: 90, n64: 60, gb: 50, sms: 40 }));
    expect(many.map((zone) => zone.slots.length).reduce((a, b) => a + b)).toBe(1640);
    for (const slot of many.flatMap((zone) => zone.slots)) expect(slot.y).toBeGreaterThanOrEqual(SHELF.y0 - 1e-6);
  });

  it('點卡帶會選到那一片，點空白處不會', () => {
    const zone = layoutShelf(catalogue)[0];
    zone.slots.forEach((slot, index) => expect(slotAt(zone, slot.x, slot.y + 0.05)).toBe(index));
    expect(slotAt(zone, zone.min[0] - 1, zone.min[1])).toBe(-1);
  });

  it('方向鍵往相鄰的卡帶移動，到邊界就停住', () => {
    const zone = layoutShelf(catalogue)[0];
    expect(neighbour(zone, 0, 1, 0)).toBe(1);
    expect(neighbour(zone, 1, -1, 0)).toBe(0);
    expect(neighbour(zone, 0, -1, 0)).toBe(0);
    expect(neighbour(zone, 0, 0, 1)).toBe(0);
    const below = neighbour(zone, 0, 0, -1);
    expect(zone.slots[below].y).toBeLessThan(zone.slots[0].y);
    expect(neighbour(zone, below, 0, 1)).toBe(0);
  });
});

const models = JSON.parse(readFileSync('public/assets/room3d/models.json', 'utf8'));

describe('編譯後的模型', () => {
  it('電視、街機與兩台掌機都有自己的螢幕，並量出開口深度', () => {
    for (const id of ['tv', 'arcade', 'gb', 'gg']) {
      expect(models.anchors[id].screen.w, id).toBeGreaterThan(0);
      expect(models.anchors[id].screen.depthBehind, id).toBeGreaterThanOrEqual(0);
    }
    // 映像管要留空間給弧面玻璃。
    expect(models.anchors.tv.screen.depthBehind).toBeGreaterThan(0.02);
  });

  it('掌機的液晶比例與原機相同（10:9），且獨立成組以保留細節', () => {
    for (const id of ['gb', 'gg']) {
      expect(models.anchors[id].screen.w / models.anchors[id].screen.h).toBeCloseTo(160 / 144, 1);
      expect(models.meshes.some((mesh: { name: string }) => mesh.name.startsWith(`static:${id}:`))).toBe(true);
    }
  });

  it('販賣機陳列的每種飲料都有模型', () => {
    const { drinks, sign, rails } = models.anchors.vending;
    expect(drinks.length).toBeGreaterThanOrEqual(30);
    for (const drink of drinks) expect(models.props[drink.kind], drink.kind).toBeDefined();
    expect(sign.width).toBeGreaterThan(sign.height);
    expect(rails.length).toBeGreaterThan(0);
  });
});

describe('畫質分級', () => {
  it('依裝置選擇等級', () => {
    expect(chooseQuality({ touch: false, renderer: 'NVIDIA GeForce RTX 3080 Ti' })).toBe('high');
    expect(chooseQuality({ touch: false, renderer: 'Intel UHD Graphics 630' })).toBe('medium');
    expect(chooseQuality({ touch: true, deviceMemory: 8, cores: 8, renderer: 'Adreno (TM) 740' })).toBe('medium');
    expect(chooseQuality({ touch: true, deviceMemory: 4, cores: 8, renderer: 'Mali-G52' })).toBe('low');
    expect(chooseQuality({ touch: false, renderer: 'Google SwiftShader' })).toBe('low');
  });

  it('持續掉幀才降解析度，切換分頁的停頓不算，且有下限', () => {
    const governor = new ResolutionGovernor();
    for (let i = 0; i < 100; i++) expect(governor.sample(900)).toBeNull();
    for (let i = 0; i < 23; i++) expect(governor.sample(33)).toBeNull();
    expect(governor.sample(33)).toBeCloseTo(0.85);
    for (let i = 0; i < 2000; i++) governor.sample(33);
    expect(governor.scale).toBe(0.55);
  });
});

describe('房間燈光', () => {
  it('有白天與黃昏，而且夜景只出現在夜晚的情境', () => {
    const skies = Object.fromEntries(MOODS.map((mood) => [mood.key, mood.sky]));
    expect(skies).toEqual({ day: 'day', dusk: 'dusk', neon: 'night', loft: 'night', cinema: 'night' });
  });

  it('單獨開關一盞燈時，其他燈維持原本的亮度', () => {
    const neon = MOODS.find((mood) => mood.key === 'neon')!;
    const off = withSwitches(neon, { neonA: false }, '#35d0ff');
    expect(off.groups.neonA).toBeLessThan(0.1);
    expect(off.groups.neonB).toBe(neon.groups.neonB);
    expect(off.deskTint).toBe('#35d0ff');
    expect(withSwitches(MOODS[0], { lounge: true }).groups.lounge).toBeGreaterThan(MOODS[0].groups.lounge);
    expect(neon.groups.neonA).toBe(1);
  });
});

describe('房間裡的互動', () => {
  it('椅子上半部與販賣機取物蓋各自成組，並有轉動的軸心', () => {
    const moving = models.anchors.moving as unknown as Record<string, { pivot: number[] }>;
    for (const id of ['chair', 'flap']) {
      const parts = models.meshes.filter((mesh: { role?: string }) => mesh.role === `move:${id}`);
      expect(parts.length).toBeGreaterThan(0);
      expect(moving[id].pivot).toHaveLength(3);
    }
    // 椅腳留在原地，會轉的部分都在離地 30 公分以上。
    for (const mesh of models.meshes.filter((item: { role?: string }) => item.role === 'move:chair')) expect(mesh.min[1]).toBeGreaterThan(0.3);
  });

  it('每首音樂的鼓點剛好一小節、和弦四小節一輪', () => {
    expect(TRACKS.length).toBeGreaterThanOrEqual(5);
    for (const track of TRACKS) {
      expect(track.kick).toHaveLength(16);
      expect(track.snare).toHaveLength(16);
      expect(track.chords).toHaveLength(4);
      expect(track.scale.length).toBeGreaterThanOrEqual(5);
    }
  });
});

describe('手機的 3D／掌機切換鈕', () => {
  const menu = { left: 72, top: 29, right: 106, bottom: 63 };

  it('優先放在 ☰ 右邊，被擋住就換到下方', () => {
    expect(findFreeSpot(menu, [], 667, 375)).toEqual({ x: 112, y: 29 });
    expect(findFreeSpot(menu, [{ left: 125, top: 0, right: 542, bottom: 375 }], 667, 375)).toEqual({ x: 72, y: 69 });
  });

  it('四周都沒有空位時不顯示，絕不蓋住按鍵', () => {
    expect(findFreeSpot(menu, [{ left: 0, top: 0, right: 667, bottom: 28 }, { left: 0, top: 64, right: 667, bottom: 375 }, { left: 107, top: 0, right: 667, bottom: 375 }, { left: 0, top: 0, right: 71, bottom: 375 }], 667, 375)).toBeNull();
  });
});
