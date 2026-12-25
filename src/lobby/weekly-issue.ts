/**
 * 「本期特集」這一週是哪一期：星期一換期，所有人看到的都一樣，不用連線也不用更新網站。
 */
import { lunar } from '../app/lunar';
import { type FeatureSeason, ROTATION, SEASONAL, type WeeklyFeature } from './weekly-features';

export interface Issue {
  /** 第幾期，從 1 開始。 */
  number: number;
  /** 這一期的日期，寫成 12.21–12.27。 */
  dates: string;
  feature: WeeklyFeature;
}

const DAY = 86_400_000;
/** 第一期的星期一。日期只看年月日，所以一律用 UTC 算，不受時區和日光節約影響。 */
const FIRST = Date.UTC(2026, 11, 21);
/** 月日固定的節日；過年要看農曆，另外判斷。 */
const FIXED: Readonly<Record<string, FeatureSeason>> = { '1.1': 'newyear', '7.1': 'summer', '8.8': 'father', '9.1': 'school', '10.31': 'halloween', '12.25': 'xmas' };

const daysOf = (issue: number) => Array.from({ length: 7 }, (_, day) => new Date(FIRST + ((issue - 1) * 7 + day) * DAY));
const label = (day: Date) => `${day.getUTCMonth() + 1}.${day.getUTCDate()}`;

function seasonOf(issue: number): FeatureSeason | null {
  for (const day of daysOf(issue)) {
    const fixed = FIXED[label(day)];
    if (fixed) return fixed;
    // 春節一定落在國曆一月下旬到二月，其他月份不用查農曆。
    if (day.getUTCMonth() > 1) continue;
    const moon = lunar(new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 12));
    if (moon?.month === 1 && moon.day === 1) return 'lny';
  }
  return null;
}

export function issueAt(now: Date): Issue {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const number = Math.max(1, Math.floor((today - FIRST) / (7 * DAY)) + 1);
  const days = daysOf(number), season = seasonOf(number);
  // 節日那幾週不佔輪流的順序，後面的主題往後順延，不會有哪一期被跳過。
  let turn = 0;
  for (let issue = 1; issue < number; issue++) if (!seasonOf(issue)) turn++;
  return { number, dates: `${label(days[0])}–${label(days[6])}`, feature: season ? SEASONAL[season] : ROTATION[turn % ROTATION.length] };
}
