/** 天氣與節日：照日期決定，純計算。使用者可以自己指定天氣，也可以不掛節日布置。 */
import type { Mood } from './lighting';
import type { Weather } from './skyline';

export type Season = 'xmas' | 'lny' | 'halloween';
export type WeatherChoice = 'auto' | Weather;
/** 和燈光面板上的按鈕同一個順序。 */
export const WEATHER_CHOICES: readonly WeatherChoice[] = ['auto', 'clear', 'rain', 'snow'];
export const ATMOSPHERE_KEY = 'h5emu.room3d-atmosphere.v1';

export interface Atmosphere {
  weather: WeatherChoice;
  /** 當季的節日布置要不要掛出來。 */
  festive: boolean;
  /** 環境音的音量，0 是關掉。 */
  ambience: number;
}

export function parseAtmosphere(raw: string | null): Atmosphere {
  let saved: Partial<Record<keyof Atmosphere, unknown>> = {};
  try { saved = JSON.parse(raw ?? '{}') ?? {}; } catch { /* 用預設值 */ }
  const level = Number(saved.ambience ?? 0.5);
  return {
    weather: WEATHER_CHOICES.includes(saved.weather as WeatherChoice) ? saved.weather as WeatherChoice : 'auto',
    festive: saved.festive !== false,
    ambience: Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0.5,
  };
}

/** 農曆的月與日；瀏覽器沒有農曆就回傳 null。 */
export function lunar(date: Date): { month: number; day: number } | null {
  try {
    const format = new Intl.DateTimeFormat('en-u-ca-chinese', { month: 'numeric', day: 'numeric' });
    if (format.resolvedOptions().calendar !== 'chinese') return null;
    const parts = format.formatToParts(date), read = (type: string) => parseInt(parts.find((part) => part.type === type)?.value ?? '', 10);
    const month = read('month'), day = read('day');
    return month && day ? { month, day } : null;
  } catch { return null; }
}

/** 十二月到元旦是聖誕，十月是萬聖節，臘月二十到元宵是過年。 */
export function seasonAt(date: Date): Season | null {
  const month = date.getMonth() + 1, day = date.getDate();
  if (month === 12 || (month === 1 && day === 1)) return 'xmas';
  if (month === 10 || (month === 11 && day === 1)) return 'halloween';
  const moon = lunar(date);
  return moon && ((moon.month === 12 && moon.day >= 20) || (moon.month === 1 && moon.day <= 15)) ? 'lny' : null;
}

/** 十二月下雪，其他時候偶爾下雨；同一個時段（六小時）重新整理還是同一種天氣。 */
export function weatherAt(date: Date): Weather {
  if (seasonAt(date) === 'xmas') return 'snow';
  const month = date.getMonth(), turn = ((date.getFullYear() * 372 + month * 31 + date.getDate()) * 4 + Math.floor(date.getHours() / 6)) >>> 0;
  let roll = Math.imul(turn ^ (turn >>> 15), 0x2c1b3c6d);
  roll = Math.imul(roll ^ (roll >>> 12), 0x297a2d39);
  return ((roll ^ (roll >>> 15)) >>> 0) / 4294967296 < (month >= 4 && month <= 8 ? 0.32 : 0.2) ? 'rain' : 'clear';
}

const mix = (a: string, b: string, t: number) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')}`;

/** 下雨下雪時沒有直射的陽光，天色灰一點，屋裡的燈就顯得暖。 */
export function withWeather(mood: Mood, weather: Weather): Mood {
  if (weather === 'clear') return mood;
  const rain = weather === 'rain', night = mood.sky === 'night', grey = rain ? '#9aa8b8' : '#dbe4f0', { groups } = mood;
  return {
    ...mood,
    ambient: mood.ambient * (night ? 1 : rain ? 0.82 : 0.96),
    sun: { ...mood.sun, color: mix(mood.sun.color, grey, night ? 0.3 : 0.65), power: mood.sun.power * (night ? rain ? 0.45 : 0.85 : rain ? 0.14 : 0.32) },
    hemisphere: [mix(mood.hemisphere[0], grey, night ? 0.15 : 0.5), mood.hemisphere[1]],
    windowTint: mix(mood.windowTint, grey, 0.35),
    groups: { ...groups, window: groups.window * (rain ? 0.8 : 1.05), sky: groups.sky * (rain ? 0.72 : 0.95), ...(night ? {} : { shelf: Math.max(groups.shelf, rain ? 0.75 : 0.6), lounge: Math.max(groups.lounge, rain ? 1.1 : 0.6), led: Math.max(groups.led, 0.5) }) },
  };
}
