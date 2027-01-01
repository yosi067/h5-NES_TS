import { describe, expect, it } from 'vitest';
import type { SystemKey } from '../src/app/types';
import { PLAY_TIME_KEY, PlayLog } from '../src/features/play-time';
import { boxAspect, wrapText } from '../src/room3d/box-art';
import { controlRows, type GameFacts, joinPlayed, manualPages, nextPage, pagesAt, playRecord, turned } from '../src/room3d/manual';
import { padLook } from '../src/online/pad-keys';
import { DEFAULT_BINDINGS } from '../src/ui/input-bindings';

const SYSTEMS: SystemKey[] = ['nes', 'gb', 'gg', 'sms', 'snes', 'genesis', 'arcade', 'n64'];
const keysOf = (system: SystemKey) => DEFAULT_BINDINGS[padLook(system).layout];
const facts = (system: SystemKey, more: Partial<GameFacts> = {}): GameFacts => ({
  file: 'a', title: '測試', system, systemTitle: '主機', year: '1990', genre: 'RPG', players: '1', description: '一段簡介。',
  seconds: 0, at: 0, favorite: false, pictured: false, touch: false, keys: keysOf(system), ...more,
});
const NOW = new Date(2027, 0, 2, 12).getTime();

describe('說明書寫什麼', () => {
  it.each(SYSTEMS)('%s：每顆鍵都寫得出是鍵盤上的哪一顆', (system) => {
    const rows = controlRows(system, keysOf(system));
    expect(rows.every(([label, key]) => label && key && !/？|沒有設定/.test(key))).toBe(true);
    expect(new Set(rows.map(([label]) => label)).size).toBe(rows.length);
    expect(rows.at(-1)![0]).toBe('START');
  });

  it('玩家改過按鍵，說明書跟著改', () => {
    const keys = { ...keysOf('nes'), a: { keys: ['KeyP'], pad: [] }, b: { keys: [], pad: [] } };
    expect(Object.fromEntries(controlRows('nes', keys))).toMatchObject({ A: 'P', B: '沒有設定' });
  });

  it('只寫這台主機真的有的功能', () => {
    const helper = (system: SystemKey, touch: boolean) => manualPages(facts(system, { touch }), NOW)[3];
    for (const touch of [false, true]) {
      const names = (system: SystemKey) => helper(system, touch).rows.map(([label]) => label);
      expect(names('nes')).toEqual(['存檔', '接著玩', '快轉', '倒帶', '錄音']);
      expect(names('genesis')).not.toContain('倒帶');
      expect(names('n64')).toEqual(['存檔', '錄音']);
    }
  });

  it('用手指玩就不寫鍵盤', () => {
    for (const system of SYSTEMS) {
      const words = JSON.stringify(manualPages(facts(system, { touch: true }), NOW));
      expect(words).not.toMatch(/F5|F6|Tab|Backspace|Shift|手把可以/);
    }
  });

  it('查不到的資料就不寫；頁數固定是偶數，才裝訂得起來', () => {
    const pages = manualPages(facts('nes', { year: '年代不詳', genre: 'ARCHIVE', players: '未收錄' }), NOW);
    expect(pages).toHaveLength(6);
    expect(pages[1].rows).toEqual([]);
  });

  it('遊玩紀錄：沒玩過、只知道玩過、知道玩多久', () => {
    expect(playRecord({ seconds: 0, at: 0 }, NOW)).toEqual({ rows: [['紀錄', '還沒玩過']], line: '還沒玩過' });
    expect(playRecord({ seconds: 0, at: NOW - 3600e3 * 2 }, NOW)).toEqual({ rows: [['上次', '2 小時前']], line: '2 小時前玩過' });
    expect(playRecord({ seconds: 11100, at: NOW - 3600e3 * 26 }, NOW).rows).toEqual([['玩了', '3 小時 5 分'], ['上次', '昨天']]);
  });
});

describe('翻說明書', () => {
  it('兩頁一起看：封面、2–3、4–5、封底', () => {
    const seen = [pagesAt(0, true, 6)];
    for (let at = 0; ;) { const next = nextPage(at, 1, true, 6); if (next === at) break; at = next; seen.push(pagesAt(at, true, 6)); }
    expect(seen).toEqual([[0], [1, 2], [3, 4], [5]]);
    expect(nextPage(5, -1, true, 6)).toBe(3);
    expect(nextPage(0, -1, true, 6)).toBe(0);
  });

  it('一次看一頁：一頁一頁來，紙只在該翻的時候翻', () => {
    const order = [0, 1, 2, 3, 4, 5];
    expect(order.map((at) => nextPage(at, 1, false, 6))).toEqual([1, 2, 3, 4, 5, 5]);
    expect(order.map(turned)).toEqual([0, 1, 1, 2, 2, 3]);
  });
});

describe('盒子的印刷', () => {
  it('英文單字不拆開，標點不會排到一行的最前面', () => {
    const lines = wrapText('收錄 Mach Rider、坦克大戰，還有黑白棋。', 6, (text) => text.length);
    expect(lines.join('').replace(/\s/g, '')).toBe('收錄MachRider、坦克大戰，還有黑白棋。');
    expect(lines.some((line) => line.includes('Mach')) && lines.some((line) => line.includes('Rider'))).toBe(true);
    expect(lines.some((line) => /^[，。、]/.test(line))).toBe(false);
  });

  it('盒子照封面的長寬比，太極端的收一點', () => { expect([null, 0.54, 1.44, 2.92].map((aspect) => boxAspect(aspect ? { aspect } : null))).toEqual([0.74, 0.62, 1.44, 1.7]); });
});

describe('玩了多久', () => {
  const store = (raw: string | null = null) => { let value = raw; return { getItem: () => value, setItem: (_: string, next: string) => { value = next; } }; };

  it('累加起來，兩個分頁各記各的也不會蓋掉', () => {
    const storage = store(), one = new PlayLog(storage), two = new PlayLog(storage);
    one.add('a', 15, 1);
    two.add('b', 30, 2);
    one.add('a', 5.4, 3);
    expect([one.of('a'), two.of('b'), one.of('c')]).toEqual([{ seconds: 20, at: 3 }, { seconds: 30, at: 2 }, null]);
  });

  it('沒有檔名或沒有在玩就不記；壞掉的紀錄當作沒有', () => {
    const storage = store('{"a":[5,1],"b":"壞掉","c":[-1,2]}'), log = new PlayLog(storage);
    log.add('', 10);
    log.add('a', 0);
    expect([log.of('a'), log.of('b'), log.of('c')]).toEqual([{ seconds: 5, at: 1 }, null, null]);
    expect(new PlayLog(store('不是 JSON')).of('a')).toBeNull();
    expect(new PlayLog(null).of('a')).toBeNull();
    expect(PLAY_TIME_KEY).toBe('h5emu.play-time.v1');
  });

  it('時間取比較長的，日期取比較新的', () => { expect(joinPlayed({ seconds: 5, at: 9 }, null, { seconds: 8, at: 2 }, undefined)).toEqual({ seconds: 8, at: 9 }); });
});
