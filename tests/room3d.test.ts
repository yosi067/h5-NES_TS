import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { RomInfo, SystemKey } from '../src/app/types';
import { parseAtmosphere, seasonAt, weatherAt, withWeather } from '../src/room3d/atmosphere';
import { BLOW, blowPose } from '../src/room3d/cart-blow';
import { PERCHES } from '../src/room3d/cat';
import { COIN_SECONDS, drawToy, earn, GIFT, MOST, parsePurse, playedText, PlayTimer, TOYS } from '../src/room3d/coins';
import contactSheet from '../src/room3d/contact-patches.json';
import { collected, drawGame, noteDraw, parseLog } from '../src/room3d/gacha-draw';
import { moodAt, MOODS, withSwitches } from '../src/room3d/lighting';
import { TRACKS } from '../src/room3d/lofi';
import { PHOTO_LIMIT, placePhoto } from '../src/room3d/photo-store';
import { packSheet } from '../src/room3d/print-sheet';
import { chooseQuality, gentler, ResolutionGovernor } from '../src/room3d/quality';
import { findFreeSpot } from '../src/room3d/quick-toggle';
import { recentGames, sinceText } from '../src/room3d/recent-carts';
import { refine } from '../src/room3d/refine';
import { type PadState, pressedButtons, RoomPad } from '../src/room3d/room-pad';
import { layoutShelf, neighbour, SHELF, slotAt } from '../src/room3d/shelf-layout';
import { firstOf, rearrange, shelfOrder, SORTS } from '../src/room3d/shelf-sort';
import { STATIONS, Stations } from '../src/room3d/stations';
import { SURFACE_METERS } from '../src/room3d/surfaces';
import { handTurns } from '../src/room3d/wall-clock';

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

  it('3D 畫面一再中斷時降一級，最低就不再降', () => {
    expect([gentler('high'), gentler('medium'), gentler('low')]).toEqual(['medium', 'low', 'low']);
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

describe('茶几上最近玩過的卡帶', () => {
  const now = new Date(2026, 11, 24, 21, 0).getTime(), minute = 60_000;

  it('用平常說話的方式說多久以前', () => {
    expect(sinceText(now - 30_000, now)).toBe('剛剛');
    expect(sinceText(now - 45 * minute, now)).toBe('45 分鐘前');
    expect(sinceText(now - 5 * 60 * minute, now)).toBe('5 小時前');
    expect(sinceText(now - 30 * 60 * minute, now)).toBe('昨天');
    expect(sinceText(now - 12 * 1440 * minute, now)).toBe('12 天前');
    expect(sinceText(new Date(2026, 5, 3).getTime(), now)).toBe('6 月 3 日');
    expect(sinceText(new Date(2025, 5, 3).getTime(), now)).toBe('2025 年 6 月 3 日');
  });

  it('依紀錄的順序對應到架上的卡帶，最多三片，已經移除的略過', () => {
    const rom = (file: string) => ({ file }) as RomInfo;
    const shelves = new Map<SystemKey, RomInfo[]>([['nes', [rom('a.nes'), rom('b.nes')]], ['snes', [rom('c.sfc'), rom('d.sfc')]]]);
    const list = recentGames(['d.sfc', '不見了.nes', 'b.nes', 'a.nes', 'c.sfc'].map((file, i) => ({ file, at: now - i })), shelves);
    expect(list.map((game) => `${game.system}#${game.index}`)).toEqual(['snes#1', 'nes#1', 'nes#0']);
    expect(recentGames([], shelves)).toEqual([]);
  });
});

describe('扭蛋機抽遊戲', () => {
  const files = Array.from({ length: 40 }, (_, i) => `g${i}.nes`);

  it('不會抽到剛轉過或剛玩過的，也不會抽到清單外的', () => {
    const log = parseLog(null);
    let last = '';
    for (let i = 0; i < 300; i++) {
      const file = drawGame(files, log, ['g0.nes', 'g1.nes'])!;
      expect(files).toContain(file);
      expect(file).not.toBe(last);
      expect(['g0.nes', 'g1.nes']).not.toContain(file);
      noteDraw(log, last = file);
    }
    expect(collected(log, files)).toBe(38);
  });

  it('遊戲很少或沒有時也能轉，紀錄壞掉就重新開始', () => {
    const log = parseLog('{"drawn":["only.nes"]}');
    expect(drawGame(['only.nes'], log, ['only.nes'])).toBe('only.nes');
    expect(drawGame([], log, [])).toBeNull();
    expect(parseLog('壞掉的資料')).toEqual({ drawn: [] });
    expect(parseLog('{"drawn":[1,"a.nes",null]}')).toEqual({ drawn: ['a.nes'] });
    expect(noteDraw(log, 'only.nes')).toBe(false);
    expect(noteDraw(log, 'new.nes')).toBe(true);
    expect(collected(log, ['new.nes'])).toBe(1);
  });
});

describe('牆上的鐘與跟著時間的燈光', () => {
  it('時針、分針、秒針指到正確的位置', () => {
    const at = handTurns(new Date(2026, 11, 24, 15, 30, 15));
    expect(at.second).toBeCloseTo(15 / 60, 5);
    expect(at.minute).toBeCloseTo((30 + 15 / 60) / 60, 5);
    expect(at.hour).toBeCloseTo((3 + (30 + 15 / 60) / 60) / 12, 5);
  });

  it('白天、黃昏、夜晚各有自己的燈光', () => {
    const at = (hour: number, minute = 0) => moodAt(new Date(2026, 11, 24, hour, minute));
    expect([at(3), at(6), at(12), at(17, 30), at(21)]).toEqual(['neon', 'dusk', 'day', 'dusk', 'neon']);
  });
});

describe('用手把逛房間', () => {
  const pad = (...down: number[]): PadState => ({ buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: down.includes(i) })), axes: [0, 0, 0, 0] });
  const walk = () => {
    const log: string[] = [];
    return { log, room: new RoomPad({ press: (button) => log.push(button), look: () => log.push('look'), leave: () => log.push('離開') }) };
  };

  it('左類比等於方向鍵', () => {
    expect([...pressedButtons({ ...pad(), axes: [-0.9, 0, 0, 0] })]).toEqual(['left']);
    expect([...pressedButtons({ ...pad(), axes: [0.1, 0.05, 0, 0] })]).toEqual([]);
  });

  it('按一下只算一次；方向鍵按住才會連續移動；進房間前就按著的不算', () => {
    const { log, room } = walk();
    room.update(pad(0), 0, false);
    expect(log).toEqual([]);
    room.update(pad(), 16, false);
    for (let t = 32; t < 1000; t += 16) room.update(pad(0), t, false);
    expect(log).toEqual(['accept']);
    room.update(pad(), 1000, false);
    for (let t = 1016; t < 2016; t += 16) room.update(pad(13), t, false);
    expect(log.filter((item) => item === 'down').length).toBeGreaterThan(3);
  });

  it('玩遊戲時 SELECT＋START 要一起按住一秒多才會退出，而且只問一次', () => {
    const { log, room } = walk();
    room.update(pad(), 0, true);
    room.update(pad(8, 9), 16, true);
    room.update(pad(8, 9), 900, true);
    expect(log).not.toContain('離開');
    room.update(pad(), 916, true);
    for (let t = 1000; t < 4000; t += 16) room.update(pad(8, 9), t, true);
    expect(log.filter((item) => item === '離開')).toHaveLength(1);
  });
});

describe('吹卡帶', () => {
  it('先湊到嘴邊再吹，吹完金手指是乾淨的，最後回到原本的姿勢', () => {
    expect(blowPose(0)).toMatchObject({ turned: 0, near: 0, force: 0 });
    expect(blowPose(BLOW.inhale - 0.01).force).toBe(0);
    expect(blowPose(BLOW.inhale).near).toBeGreaterThan(0.9);
    expect(blowPose((BLOW.first[0] + BLOW.first[1]) / 2).force).toBeGreaterThan(0.7);
    const after = blowPose(BLOW.second[1]);
    expect([after.look.first, after.look.second]).toEqual([1, 1]);
    const end = blowPose(BLOW.end);
    expect([end.turned, end.near, end.force]).toEqual([0, 0, 0]);
    for (const value of [end.slide, end.yaw, end.tip, end.look.fog]) expect(Math.abs(value)).toBeLessThan(1e-6);
  });

  it('動作連續，沒有突然跳一下的地方（敲兩下除外）', () => {
    for (let s = 0; s < BLOW.end; s += 1 / 120) {
      const a = blowPose(s), b = blowPose(s + 1 / 120);
      for (const key of ['turned', 'near', 'slide', 'yaw', 'tip', 'pushed'] as const) expect(Math.abs(a[key] - b[key]), `${key} @ ${s.toFixed(2)}`).toBeLessThan(0.15);
    }
  });
});

describe('會動的小模型', () => {
  const { figures, anchors } = JSON.parse(readFileSync('public/assets/room3d/models.json', 'utf8')) as {
    figures: Record<string, unknown>;
    anchors: Record<string, { box?: { min: number[]; max: number[] } }>;
  };

  it('扭蛋殼和貓都在模型檔裡', () => {
    expect(Object.keys(figures).some((id) => id.startsWith('capsule'))).toBe(true);
    expect(Object.keys(figures).some((id) => id.startsWith('cat'))).toBe(true);
    expect(anchors.gacha?.box).toBeDefined();
  });

  it('貓睡覺的地方不重複，而且都在房間裡', () => {
    expect(new Set(PERCHES.map((perch) => perch.id)).size).toBe(PERCHES.length);
    // 手機橫放時不能睡低的地方，剩下的還要夠牠換位置。
    expect(PERCHES.filter((perch) => !perch.low).length).toBeGreaterThan(1);
    for (const { at: [x, y, z] } of PERCHES) {
      expect(Math.abs(x)).toBeLessThan(6);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(2.2);
      expect(Math.abs(z)).toBeLessThan(4);
    }
  });
});

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

describe('遊戲幣與收藏玩具', () => {
  it('第一次來先送幾枚；紀錄壞掉或被改過也不會出錯', () => {
    expect(parsePurse(null)).toEqual({ coins: GIFT, seconds: 0, toys: [] });
    expect(parsePurse('不是 JSON')).toEqual({ coins: GIFT, seconds: 0, toys: [] });
    const odd = parsePurse(JSON.stringify({ coins: 1e9, seconds: -5, toys: ['toy_duck', 'toy_duck', 'toy_nothing', 3] }));
    expect(odd).toEqual({ coins: MOST, seconds: 0, toys: ['toy_duck'] });
  });

  it('不足一枚的時間會留到下次；掛著不玩最多算四小時，錢包有上限', () => {
    const purse = parsePurse(null);
    expect(earn(purse, COIN_SECONDS - 1)).toBe(0);
    expect(earn(purse, 1)).toBe(1);
    expect(purse).toEqual({ coins: GIFT + 1, seconds: 0, toys: [] });
    expect(earn(purse, 30 * 24 * 3600)).toBe(4 * 3600 / COIN_SECONDS);
    purse.coins = MOST;
    expect(earn(purse, 3600)).toBe(0);
    expect(purse.coins).toBe(MOST);
  });

  it('轉出來的玩具不重複，神祕的那件要收集過半才出現，十八件都轉得到', () => {
    const purse = parsePurse(null), secret = TOYS.find((toy) => toy.secret)!.id, dice = random(7);
    for (let i = 0; i < TOYS.length; i++) {
      const toy = drawToy(purse, dice)!;
      expect(purse.toys).not.toContain(toy.id);
      if (i < TOYS.length / 2) expect(toy.id).not.toBe(secret);
      purse.toys.push(toy.id);
    }
    expect(new Set(purse.toys).size).toBe(TOYS.length);
    expect(drawToy(purse)).toBeNull();
  });

  it('切到別的分頁時不計時', () => {
    const timer = new PlayTimer();
    timer.start(1000);
    timer.pause(61_000);
    timer.resume(500_000);
    timer.resume(510_000);
    expect(timer.running).toBe(true);
    expect(timer.stop(530_000)).toBe(90);
    expect(timer.running).toBe(false);
    expect([playedText(20), playedText(90), playedText(3600), playedText(5400)]).toEqual(['不到 1 分鐘', '2 分鐘', '1 小時', '1 小時 30 分']);
  });

  it('每一件玩具都有 3D Builds 的模型', () => {
    expect(Object.keys(json('public/assets/room3d/toys.json').figures).sort()).toEqual(TOYS.map((toy) => toy.id).sort());
  });
});

describe('回憶牆', () => {
  const now = Date.UTC(2026, 11, 25, 12), hours = 3600_000;

  it('同一天接著玩同一款會換掉原本那張，隔天再玩才是新的一張', () => {
    const list = [{ id: 5, file: 'a.nes', at: now - 2 * hours }, { id: 4, file: 'b.nes', at: now - 3 * hours }, { id: 3, file: 'c.nes', at: now - 40 * hours }];
    expect(placePhoto(list, 'b.nes', now)).toEqual({ replace: 4, drop: [] });
    expect(placePhoto(list, 'c.nes', now)).toEqual({ replace: null, drop: [] });
    expect(placePhoto([], 'a.nes', now)).toEqual({ replace: null, drop: [] });
  });

  it('滿了就拿下最舊的，永遠不超過上限', () => {
    const list = Array.from({ length: PHOTO_LIMIT }, (_, i) => ({ id: 100 - i, file: `${i}.nes`, at: now - i * hours }));
    expect(placePhoto(list, 'new.nes', now)).toEqual({ replace: null, drop: [100 - PHOTO_LIMIT + 1] });
    expect(placePhoto(list, '3.nes', now)).toEqual({ replace: 97, drop: [] });
  });
});

describe('卡帶牆重排', () => {
  const facts = [
    { year: '1990', genre: 'ACTION', favorite: false, played: true }, { year: '1985', genre: 'RPG', favorite: true, played: false },
    { year: '', genre: 'PUZZLE', favorite: false, played: false }, { year: '1985', genre: 'ACTION', favorite: true, played: true },
  ];

  it('每種排法都剛好放滿每一格；一樣的保持原本的先後，沒有年份的排最後', () => {
    for (const { key } of SORTS) expect([...shelfOrder(facts, key)].sort()).toEqual([0, 1, 2, 3]);
    expect(shelfOrder(facts, 'default')).toEqual([0, 1, 2, 3]);
    expect(shelfOrder(facts, 'year')).toEqual([1, 3, 0, 2]);
    expect(shelfOrder(facts, 'favorite')).toEqual([1, 3, 0, 2]);
    expect(shelfOrder(facts, 'unplayed')).toEqual([1, 2, 0, 3]);
    expect(shelfOrder(facts, 'genre').slice(0, 2)).toEqual([3, 0]);
  });

  it('只換卡帶站的位置，格子不動；換回原本順序就完全還原', () => {
    const zone = layoutShelf(groups({ gb: 4 }))[0], base = [...zone.slots];
    expect(rearrange(zone, base, [0, 1, 2, 3])).toBeNull();
    expect(rearrange(zone, base, [1, 3, 0, 2])).toEqual(base);
    expect(zone.slots[1]).toBe(base[0]);
    expect(new Set(zone.slots)).toEqual(new Set(base));
    expect(firstOf(zone)).toBe(1);
    rearrange(zone, base, [0, 1, 2, 3]);
    expect(zone.slots).toEqual(base);
  });
});

describe('天氣與節日', () => {
  const day = (text: string) => seasonAt(new Date(`${text}T12:00:00`));

  it('照日期換布置，過年用農曆算', () => {
    expect([day('2026-12-01'), day('2026-12-25'), day('2027-01-01'), day('2027-01-02')]).toEqual(['xmas', 'xmas', 'xmas', null]);
    expect([day('2026-09-30'), day('2026-10-31'), day('2026-11-01'), day('2026-11-02')]).toEqual([null, 'halloween', 'halloween', null]);
    // 2026 年 2 月 17 日是初一；從臘月二十到元宵。
    expect([day('2026-02-17'), day('2026-03-03'), day('2026-03-04')]).toEqual(['lny', 'lny', null]);
    // 2027 年的初一是 2 月 6 日，新月在半夜 23:56，瀏覽器的農曆會晚一天；初一到十五都掛著就對了。
    expect([day('2027-01-24'), day('2027-02-06'), day('2027-02-20'), day('2027-02-23')]).toEqual([null, 'lny', 'lny', null]);
    expect(day('2026-06-15')).toBeNull();
  });

  it('同一個時段的天氣固定；十二月下雪，其他時候大多是晴天', () => {
    expect(weatherAt(new Date('2026-12-20T09:00:00'))).toBe('snow');
    expect(weatherAt(new Date('2026-07-03T12:01:00'))).toBe(weatherAt(new Date('2026-07-03T17:59:00')));
    const year = Array.from({ length: 300 * 4 }, (_, i) => weatherAt(new Date(2026, 1, 1, i * 6)));
    const wet = year.filter((weather) => weather === 'rain').length / year.length;
    expect(wet).toBeGreaterThan(0.12);
    expect(wet).toBeLessThan(0.4);
    expect(year).not.toContain('snow');
  });

  it('下雨下雪會收掉直射的陽光，晴天完全不變；不改到原本的燈光', () => {
    const [noon] = MOODS, copy = JSON.stringify(noon);
    expect(withWeather(noon, 'clear')).toBe(noon);
    expect(withWeather(noon, 'rain').sun.power).toBeLessThan(noon.sun.power * 0.3);
    expect(withWeather(noon, 'snow').sun.power).toBeLessThan(noon.sun.power * 0.5);
    expect(JSON.stringify(noon)).toBe(copy);
  });

  it('設定壞掉就用預設值', () => {
    const usual = { weather: 'auto', festive: true, ambience: 0.5 };
    for (const raw of [null, '{', '{"weather":"hail","ambience":"loud"}']) expect(parseAtmosphere(raw)).toEqual(usual);
    expect(parseAtmosphere('{"weather":"rain","festive":false,"ambience":0}')).toEqual({ weather: 'rain', festive: false, ambience: 0 });
  });

  it('三個節日的布置都有模型', () => {
    for (const season of ['xmas', 'lny', 'halloween']) {
      expect(json(`public/assets/room3d/season-${season}.json`).meshes.length, season).toBeGreaterThan(3);
      expect(existsSync(`public/assets/room3d/season-${season}.bin`), season).toBe(true);
    }
  });
});

describe('直立手機的站位', () => {
  const settle = (stations: Stations) => { for (let i = 0; i < 400 && !stations.resting; i++) stations.update(1 / 60); };

  it('一開始站在電視牆；甩一下走一站，再用力也不會跳過頭', () => {
    const stations = new Stations();
    expect(STATIONS[stations.current].id).toBe('tv');
    for (let i = 0; i < 5; i++) stations.drag(-0.09, 1 / 60);
    stations.release();
    settle(stations);
    expect(STATIONS[stations.current].id).toBe('shelf');
  });

  it('輕輕碰一下會回到原位；兩端拉不出去', () => {
    const stations = new Stations();
    stations.drag(-0.05, 0.5);
    stations.release(0.2);
    settle(stations);
    expect(STATIONS[stations.current].id).toBe('tv');
    for (let n = 0; n < STATIONS.length + 2; n++) { for (let i = 0; i < 5; i++) stations.drag(-0.09, 1 / 60); stations.release(); settle(stations); }
    expect(stations.at).toBe(STATIONS.length - 1);
    for (let n = 0; n < STATIONS.length + 2; n++) { for (let i = 0; i < 5; i++) stations.drag(0.09, 1 / 60); stations.release(); settle(stations); }
    expect(stations.at).toBe(0);
  });

  it('每一站的鏡頭都在房間裡', () => {
    for (const { pose: { position }, id } of STATIONS) {
      expect(Math.abs(position.x), id).toBeLessThan(5.75);
      expect(position.z, id).toBeGreaterThan(-4);
      expect(position.z, id).toBeLessThan(4.2);
    }
  });
});

describe('電視頻道、街機示範與大張封面', () => {
  const roms = new Set(readdirSync('roms', { recursive: true }).map((name) => String(name).replace(/\\/g, '/')));

  it('每一台都有圖、有快照，也找得到那一款遊戲', () => {
    const { channels } = json('public/assets/room3d/tv/channels.json') as { channels: Array<{ id: string; file: string }> };
    expect(channels.length).toBeGreaterThan(30);
    expect(new Set(channels.map(({ id }) => id)).size).toBe(channels.length);
    for (const { id, file } of channels) {
      for (const kind of ['webp', 'zip']) expect(existsSync(`public/assets/room3d/tv/${id}.${kind}`), `${file} ${kind}`).toBe(true);
      expect(roms.has(file), file).toBe(true);
    }
  });

  it('清單上的圖片都在，也沒有多出來的檔案', () => {
    const lists: Array<[string, string[]]> = [
      ['public/assets/room3d/arcade', (json('public/assets/room3d/arcade/clips.json').clips as Array<{ image: string }>).map(({ image }) => image)],
      ['public/assets/covers-large', Object.values(json('public/assets/covers-large/list.json').covers as Record<string, { file: string }>).map(({ file }) => file)],
    ];
    for (const [folder, files] of lists) expect(readdirSync(folder).filter((name) => !name.endsWith('.json')).sort()).toEqual([...new Set(files)].sort());
  });
});

describe('接觸陰影圖', () => {
  const { size: [width, height], patches } = contactSheet;

  it('每一塊都在圖裡、彼此不重疊，而且留了邊', () => {
    for (const [i, { name, at: [x, y, w, h], finish }] of patches.entries()) {
      expect(Object.keys(SURFACE_METERS), name).toContain(finish);
      expect(x + w, name).toBeLessThanOrEqual(width);
      expect(y + h, name).toBeLessThanOrEqual(height);
      for (const { name: other, at: [x2, y2, w2, h2] } of patches.slice(i + 1)) expect(x + w + 4 <= x2 || x2 + w2 + 4 <= x || y + h + 4 <= y2 || y2 + h2 + 4 <= y, `${name}／${other}`).toBe(true);
    }
  });

  it('圖片的尺寸和範圍表一致', () => {
    const file = readFileSync('public/assets/room3d/paint/contact.webp');
    expect(file.toString('latin1', 12, 16)).toBe('VP8 ');
    expect([file.readUInt16LE(26) & 0x3fff, file.readUInt16LE(28) & 0x3fff]).toEqual([width, height]);
  });
});

describe('印刷圖案與細緻化的模型', () => {
  it('大圖裡的圖案不重疊，也不超出寬度', () => {
    const dice = random(3), sizes = Array.from({ length: 40 }, (): [number, number] => [20 + Math.floor(dice() * 180), 10 + Math.floor(dice() * 90)]);
    const { spots, height } = packSheet(sizes, 512);
    for (const [i, [x, y]] of spots.entries()) {
      const [w, h] = sizes[i];
      expect(x + w).toBeLessThanOrEqual(512);
      expect(y + h).toBeLessThanOrEqual(height);
      for (let j = i + 1; j < spots.length; j++) { const [x2, y2] = spots[j], [w2, h2] = sizes[j]; expect(x + w <= x2 || x2 + w2 <= x || y + h <= y2 || y2 + h2 <= y).toBe(true); }
    }
  });

  it('圓的變得更圓，平的還是平的，稜線不裂開', () => {
    const ball = new THREE.IcosahedronGeometry(1, 2), index = Array.from({ length: ball.getAttribute('position').count }, (_, i) => i);
    ball.setAttribute('normal', ball.getAttribute('position').clone());
    ball.setIndex(index);
    const smooth = refine(ball), at = new THREE.Vector3(), point = smooth.getAttribute('position');
    expect(smooth.getIndex()!.count).toBe(index.length * 4);
    // 原本每條邊的中點都陷進球面裡；細分後要落在球面上。
    for (let i = 0; i < point.count; i++) expect(Math.abs(at.fromBufferAttribute(point, i).length() - 1)).toBeLessThan(0.004);

    const box = refine(new THREE.BoxGeometry(2, 1, 1)), corner = box.getAttribute('position');
    for (let i = 0; i < corner.count; i++) {
      at.fromBufferAttribute(corner, i);
      expect(Math.abs(at.x) <= 1 + 1e-6 && Math.abs(at.y) <= 0.5 + 1e-6 && Math.abs(at.z) <= 0.5 + 1e-6).toBe(true);
      expect(Math.abs(Math.abs(at.x) - 1) < 1e-6 || Math.abs(Math.abs(at.y) - 0.5) < 1e-6 || Math.abs(Math.abs(at.z) - 0.5) < 1e-6).toBe(true);
    }
  });
});

/** 固定的亂數，每次測試結果都一樣。 */
function random(seed: number): () => number {
  let state = seed;
  return () => { state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((state ^ (state >>> 13)) >>> 0) / 4294967296; };
}
