import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SystemKey } from '../src/app/types';
import { chooseQuality, ResolutionGovernor } from '../src/room3d/quality';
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

describe('編譯後的模型', () => {
  const models = JSON.parse(readFileSync('public/assets/room3d/models.json', 'utf8'));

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
