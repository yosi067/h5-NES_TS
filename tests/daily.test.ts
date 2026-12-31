import { describe, expect, it } from 'vitest';
import { getRomMagazineMeta } from '../src/data/rom-metadata';
import { dailyGame } from '../src/room3d/daily-board';
import type { GenreGroupKey } from '../src/catalog/genre-groups';
import type { SystemKey } from '../src/app/types';
import { blankDay, CARD, CARD_PRIZE, countPlay, type DailyGame, dayOf, finish, goalFor, parseDaily, PRIZE, progressOf, readyDay, type Shelf, stampsOf, swapGoal, waysTo, wouldFinish } from '../src/room3d/daily';

const game = (file: string, system: SystemKey, year = 1990, genre: GenreGroupKey = 'action', duo = false): DailyGame => ({ file, title: file.toUpperCase(), system, year, genre, duo });
const games = [
  game('a.nes', 'nes', 1985), game('b.nes', 'nes', 1988, 'action', true), game('c.nes', 'nes', 1991), game('d.nes', 'nes', 1992, 'shooter'), game('e.nes', 'nes', 1993, 'shooter'), game('f.nes', 'nes', 1990, 'shooter'),
  game('g.sfc', 'snes', 1993, 'rpg'), game('h.zip', 'arcade', 1994, 'fighting', true), game('i.z64', 'n64', 1996, 'sports'), game('j.gb', 'gb', 1991, 'rpg'),
];
const shelf = (known: string[] = [], ways: Array<'gacha' | 'tv' | 'arcade'> = ['gacha', 'tv', 'arcade'], list = games): Shelf => ({ games: list, known: new Set(known), ways: new Set(ways) });
const days = (count: number, from = Date.UTC(2026, 11, 25)) => Array.from({ length: count }, (_, i) => new Date(from + i * 864e5).toISOString().slice(0, 10));
const log = (goal: string, more = {}) => ({ ...blankDay('2026-12-25'), goal, ...more });

describe('每日小挑戰的題目', () => {
  it('同一天怎麼算都一樣；連續十天每天都不同種', () => {
    const list = days(30).map((day) => goalFor(day, shelf()));
    expect(list).toEqual(days(30).map((day) => goalFor(day, shelf())));
    for (let i = 0; i + 10 <= list.length; i++) expect(new Set(list.slice(i, i + 10).map((id) => id.split(':')[0])).size).toBe(10);
  });

  it('每一題都做得到：不出架上湊不齊的', () => {
    const few = shelf(games.map(({ file }) => file), ['gacha'], games.filter(({ system }) => system === 'nes'));
    for (const day of days(60)) for (const swapped of [false, true]) {
      const id = goalFor(day, few, swapped), today = readyDay({ ...blankDay(day), goal: id }, day, few);
      expect(today.goal).toBe(id);
      expect(['fresh', 'pair', 'tv', 'arcade', 'genre:sports', 'system:n64']).not.toContain(id);
      const way = waysTo(today, few);
      if ('games' in way) expect(way.games.length).toBeGreaterThan(0); else expect(way.way).toBe('gacha');
    }
    expect(goalFor('2026-12-25', shelf([], [], []))).toBe('');
  });

  it('N64 也會出題，指定主機和指定遊戲都有', () => {
    const list = days(400).map((day) => goalFor(day, shelf()));
    expect(list).toContain('system:n64');
    expect(list).toContain('game:i.z64');
    expect(countPlay(log('system:n64'), games, 'i.z64', 300, false)).toBe(PRIZE);
  });

  it('N64 只有一支手把，不算雙人遊戲', () => {
    const rom = { name: '瑪利歐賽車 64', file: 'Mario Kart 64 (USA).z64' };
    expect(getRomMagazineMeta(rom).players).toMatch(/4/);
    expect(dailyGame('n64', rom).duo).toBe(false);
    expect(dailyGame('nes', { ...rom, file: 'x.nes' }).duo).toBe(true);
  });

  it('換題目一天一次，換到的和今天、明天都不同種；完成後就不能換', () => {
    const list = days(12);
    list.slice(0, 10).forEach((day, i) => {
      const today = readyDay(blankDay(day), day, shelf()), before = today.goal;
      expect(swapGoal(today, shelf())).toBe(true);
      const kinds = [before, today.goal, goalFor(list[i + 1], shelf())].map((id) => id.split(':')[0]);
      expect(new Set(kinds).size).toBe(3);
      expect(swapGoal(today, shelf())).toBe(false);
    });
    expect(swapGoal(log('duo', { done: true }), shelf())).toBe(false);
  });

  it('日期用當地時間', () => {
    expect(dayOf(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(dayOf(new Date(2026, 11, 25, 0, 0, 1))).toBe('2026-12-25');
  });
});

describe('每日小挑戰的進度', () => {
  it('同一種遊戲加起來滿五分鐘就完成，只送一次', () => {
    const today = log('system:nes');
    expect(countPlay(today, games, 'a.nes', 200, false)).toBe(0);
    expect(countPlay(today, games, 'g.sfc', 900, false)).toBe(0);
    expect(progressOf(today, games)).toMatchObject({ note: '玩了 3／5 分鐘', reached: false });
    expect(wouldFinish(today, games, 'b.nes', 99, false)).toBe(false);
    expect(wouldFinish(today, games, 'b.nes', 100, false)).toBe(true);
    expect(today.seconds).toEqual({ 'a.nes': 200, 'g.sfc': 900 });
    expect(countPlay(today, games, 'b.nes', 100, false)).toBe(PRIZE);
    expect(countPlay(today, games, 'b.nes', 900, false)).toBe(0);
    expect(wouldFinish(today, games, 'b.nes', 900, false)).toBe(false);
    expect(today).toMatchObject({ done: true, stamps: 1, seen: false });
  });

  it('沒玩過的遊戲：玩到一半切出去再回來也算同一款', () => {
    const today = log('fresh');
    expect(countPlay(today, games, 'a.nes', 900, false)).toBe(0);
    expect(countPlay(today, games, 'b.nes', 160, true)).toBe(0);
    expect(countPlay(today, games, 'b.nes', 150, false)).toBe(PRIZE);
  });

  it('兩台不同的主機各三分鐘；同一台玩再久也只算一台', () => {
    const today = log('pair');
    countPlay(today, games, 'a.nes', 3000, false);
    expect(progressOf(today, games)).toMatchObject({ note: '玩過 1／2 台', ratio: 0.5 });
    countPlay(today, games, 'g.sfc', 100, false);
    expect(progressOf(today, games)!.ratio).toBeCloseTo(0.5 + 100 / 180 / 2);
    expect(countPlay(today, games, 'g.sfc', 80, false)).toBe(PRIZE);
  });

  it('要從扭蛋機、電視或街機區開始玩的，自己從架上拿不算', () => {
    for (const way of ['gacha', 'tv', 'arcade'] as const) {
      const today = log(way);
      expect(countPlay(today, games, 'a.nes', 900, false)).toBe(0);
      today.via[way].push('a.nes');
      expect(finish(today, games)).toBe(PRIZE);
    }
  });

  it('老遊戲、雙人遊戲、類型、指定遊戲各自只算符合的', () => {
    for (const [goal, yes, no] of [['old', 'a.nes', 'b.nes'], ['duo', 'h.zip', 'a.nes'], ['genre:rpg', 'j.gb', 'a.nes'], ['game:c.nes', 'c.nes', 'a.nes']]) {
      const today = log(goal);
      expect(countPlay(today, games, no, 900, false)).toBe(0);
      expect(countPlay(today, games, yes, 300, false)).toBe(PRIZE);
    }
  });

  it('從裝置讀取的 ROM 沒有檔名，不影響紀錄', () => {
    const today = log('pair');
    expect(countPlay(today, games, '', 900, true)).toBe(0);
    expect(countPlay(today, games, 'a.nes', -5, true)).toBe(0);
    expect(today.seconds).toEqual({});
  });

  it('推薦的遊戲都符合題目', () => {
    const files = (goal: string, more = {}, known: string[] = []) => { const way = waysTo(log(goal, more), shelf(known)); return 'games' in way ? way.games.map(({ file }) => file) : way.way; };
    expect(files('genre:rpg')).toEqual(['g.sfc', 'j.gb']);
    expect(files('fresh', {}, games.slice(1).map(({ file }) => file))).toEqual(['a.nes']);
    expect(files('pair', { seconds: { 'a.nes': 400 } })).toEqual(['g.sfc', 'h.zip', 'i.z64', 'j.gb']);
    expect(files('gacha')).toBe('gacha');
  });
});

describe('集點卡', () => {
  it('七天集滿一張再多送；不用連續，隔天換新的一張', () => {
    let today = blankDay('2026-12-25'), sent = 0;
    for (const [i, day] of days(8).entries()) {
      today = readyDay(today, day, shelf());
      today.goal = 'system:nes';
      expect(stampsOf(today)).toBe(i % CARD);
      const prize = countPlay(today, games, 'a.nes', 300, false);
      expect(prize).toBe(i === 6 ? PRIZE + CARD_PRIZE : PRIZE);
      expect(stampsOf(today)).toBe(i === 7 ? 1 : i + 1);
      sent += prize;
    }
    expect(sent).toBe(8 * PRIZE + CARD_PRIZE);
  });

  it('換了一天，進度重來、章留著；壞掉的紀錄不會讓房間打不開', () => {
    const kept = JSON.stringify(log('duo', { stamps: 5, seconds: { 'a.nes': 120 }, done: true, swapped: true }));
    expect(parseDaily(kept, '2026-12-25')).toMatchObject({ goal: 'duo', stamps: 5, done: true, seconds: { 'a.nes': 120 } });
    expect(parseDaily(kept, '2026-12-26')).toEqual(blankDay('2026-12-26', 5));
    for (const raw of [null, '', '不是 JSON', '5', '[]', JSON.stringify({ day: '2026-12-25', seconds: { a: 'x', b: -3, c: 9 }, fresh: 7, via: { tv: [1, 'a.nes'] }, stamps: -4 })]) {
      const day = parseDaily(raw, '2026-12-25');
      expect(day.stamps).toBe(0);
      expect(progressOf(readyDay(day, '2026-12-25', shelf()), games)).not.toBeNull();
    }
    // 指定的遊戲後來拿下架了，換一題。
    expect(readyDay(log('game:gone.nes'), '2026-12-25', shelf()).goal).not.toBe('game:gone.nes');
  });
});
