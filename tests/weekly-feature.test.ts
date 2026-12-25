import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROTATION, SEASONAL } from '../src/lobby/weekly-features';
import { issueAt } from '../src/lobby/weekly-issue';

const read = (path: string) => readFileSync(path, 'utf8');
const listed = new Set((JSON.parse(read('public/roms.json')) as { roms: Array<{ file: string }> }).roms.map((rom) => rom.file));
const games = (JSON.parse(read('public/game-metadata.json')) as { games: Record<string, { cover?: string }> }).games;
/** 公開網站沒有放的遊戲；直接讀打包設定，不另外抄一份。 */
const config = read('vite.config.ts'), start = config.indexOf('pagesExcludedRomFiles = new Set([');
const notPublic = new Set([...config.slice(start, config.indexOf('])', start)).matchAll(/'([^']+)'/g)].map((match) => match[1]));

const on = (text: string) => issueAt(new Date(`${text}T12:00:00`));
const after = (text: string, days: number) => { const day = new Date(`${text}T12:00:00`); day.setDate(day.getDate() + days); return day; };

describe('本期特集的內容', () => {
  const all = [...ROTATION, ...Object.values(SEASONAL)];

  it('找得到打包設定裡的清單', () => expect(notPublic.size).toBeGreaterThan(20));

  it.each(all.map((feature) => [feature.title, feature] as const))('%s：公開網站上都有，也都有封面', (_, { picks }) => {
    expect(picks.length).toBeGreaterThanOrEqual(4);
    expect(new Set(picks.map(([file]) => file)).size).toBe(picks.length);
    for (const [file] of picks) {
      expect(listed.has(file), `清單裡沒有 ${file}`).toBe(true);
      expect(notPublic.has(file), `公開網站沒有 ${file}`).toBe(false);
      expect(games[file]?.cover, `${file} 沒有封面`).toBeTruthy();
    }
  });

  it('標題和短評都放得進版面', () => {
    expect(new Set(all.map((feature) => feature.title)).size).toBe(all.length);
    for (const { title, lead, picks } of all) {
      expect(title.length).toBeLessThanOrEqual(12);
      expect(lead.length).toBeLessThanOrEqual(48);
      for (const [, note] of picks) expect(note.length, note).toBeLessThanOrEqual(34);
    }
  });
});

describe('這一週是哪一期', () => {
  it('星期一換期，同一週七天都一樣', () => {
    expect(on('2026-12-21')).toEqual(on('2026-12-27'));
    expect(on('2026-12-26')).toMatchObject({ number: 1, dates: '12.21–12.27', feature: SEASONAL.xmas });
    expect(on('2026-12-28')).toMatchObject({ number: 2, dates: '12.28–1.3', feature: SEASONAL.newyear });
    expect(issueAt(new Date(2027, 0, 3, 23, 59)).number).toBe(2);
    expect(issueAt(new Date(2027, 0, 4, 0, 0)).number).toBe(3);
  });

  it('節日那一週登應景的主題；過年看農曆', () => {
    expect(on('2027-02-06').feature).toBe(SEASONAL.lny);
    expect(on('2028-01-26').feature).toBe(SEASONAL.lny);
    expect(on('2027-07-01').feature).toBe(SEASONAL.summer);
    expect(on('2027-08-08').feature).toBe(SEASONAL.father);
    expect(on('2027-09-01').feature).toBe(SEASONAL.school);
    expect(on('2027-10-31').feature).toBe(SEASONAL.halloween);
    expect(on('2027-12-25').feature).toBe(SEASONAL.xmas);
  });

  it('平常照順序輪，全部登過一輪才會重複', () => {
    const seen = Array.from({ length: 80 }, (_, week) => issueAt(after('2027-01-04', week * 7)).feature).filter((feature) => ROTATION.includes(feature));
    expect(seen.length).toBeGreaterThan(ROTATION.length * 2);
    seen.forEach((feature, turn) => expect(feature).toBe(ROTATION[turn % ROTATION.length]));
  });

  it('電腦的時間不對，也還是有一期可以看', () => {
    expect(on('1999-05-05').number).toBe(1);
    expect(on('2066-05-05').feature.picks.length).toBeGreaterThan(3);
  });
});
