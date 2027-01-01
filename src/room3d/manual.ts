/**
 * 說明書和盒子背面寫什麼：純計算，不碰畫面。
 * 只寫查得到的：清單裡的簡介、玩家自己設定的按鍵、這台主機真的有的功能，以及自己玩過的紀錄。
 */
import type { SystemKey } from '../app/types';
import { padLook } from '../online/pad-keys';
import { describeKey, type LayoutBindings } from '../ui/input-bindings';
import { playedText } from './coins';
import { sinceText } from './recent-carts';

export interface GameFacts {
  file: string;
  title: string;
  system: SystemKey;
  systemTitle: string;
  year: string;
  genre: string;
  players: string;
  description: string;
  /** 玩了幾秒、最後一次是什麼時候；沒玩過都是 0。 */
  seconds: number;
  at: number;
  favorite: boolean;
  /** 有沒有上次玩到的畫面。 */
  pictured: boolean;
  /** 用手指玩：寫螢幕上的按鍵，不寫鍵盤。 */
  touch: boolean;
  /** 玩家目前的鍵盤設定。 */
  keys: LayoutBindings;
}

export interface ManualPage {
  kind: 'cover' | 'text' | 'record' | 'back';
  heading: string;
  text: string[];
  rows: Array<[label: string, value: string]>;
}

const UNKNOWN = /^[\s—–-]*$|不詳|未知|未收錄|^ARCHIVE$/;
/** 有查到資料；沒有的那一項就不寫。 */
export const known = (value: string): boolean => !UNKNOWN.test(value);

/** 玩過多久、上次什麼時候：rows 印在盒子背面和說明書上，line 寫在下方的說明。 */
export function playRecord({ seconds, at }: Pick<GameFacts, 'seconds' | 'at'>, now = Date.now()): { rows: Array<[string, string]>; line: string } {
  const played = playedText(seconds), last = sinceText(at, now);
  const rows: Array<[string, string]> = at ? [...(seconds > 0 ? [['玩了', played] as [string, string]] : []), ['上次', last]] : [['紀錄', '還沒玩過']];
  return { rows, line: !at ? '還沒玩過' : seconds > 0 ? `玩了 ${played}　${last}玩過` : `${last}玩過` };
}

/** 兩個地方都可能有紀錄：時間取比較長的，日期取比較新的。 */
export function joinPlayed(...list: Array<{ seconds: number; at: number } | null | undefined>): { seconds: number; at: number } {
  return list.reduce<{ seconds: number; at: number }>((sum, one) => (one ? { seconds: Math.max(sum.seconds, one.seconds), at: Math.max(sum.at, one.at) } : sum), { seconds: 0, at: 0 });
}

/** 這台主機每一顆按鍵：[印在手把上的名字, 鍵盤上是哪一顆]。四個方向合成一列。 */
export function controlRows(system: SystemKey, keys: LayoutBindings): Array<[string, string]> {
  const look = padLook(system), n64 = system === 'n64';
  const key = (action: string) => (keys[action]?.keys ?? []).map(describeKey).join(' 或 ') || '沒有設定';
  const cross = (prefix: string) => ['up', 'down', 'left', 'right'].map((way) => describeKey(keys[`${prefix}${way}`]?.keys[0] ?? '') || '？').join(' ');
  const face = [...look.faces].sort((a, b) => a.label.localeCompare(b.label)).filter(({ action }) => !action.startsWith('c-')).map(({ label, action }): [string, string] => [label, key(action)]);
  const row = (label: string, value: string): [string, string] => [label, value];
  return [
    ...(n64 ? [row('搖桿', cross('analog-')), row('十字鍵', cross('dpad-')), row('C 鍵', cross('c-'))] : [row('方向', cross(''))]),
    ...face,
    row(look.select, key(look.layout === 'arcade' ? 'coin' : n64 ? 'l' : 'select')),
    row('START', key('start')),
  ];
}

function controlPage({ system, keys, touch }: GameFacts): ManualPage {
  const arcade = system === 'arcade', coin = '先投幣，再按 START 開始。';
  if (!touch) return { kind: 'text', heading: '怎麼操作', rows: controlRows(system, keys), text: [...(arcade ? [`${coin}A～F 有的遊戲只用到前幾顆。`] : []), '接上手把可以直接玩。要換按鍵，按 M 打開選單。'] };
  // 街機有幾顆按鈕，開始玩才知道，螢幕上也只會出現那幾顆。
  const names = arcade ? ['方向', '按鈕', '投幣', 'START'] : controlRows(system, keys).map(([label]) => (label === '方向' ? '十字鍵' : label));
  return { kind: 'text', heading: '怎麼操作', rows: [], text: [
    `按鍵都在螢幕上：${names.join('、')}。`,
    arcade ? coin : '手指放在十字鍵上往斜角滑，就是斜著走。',
    '手機直拿、橫拿都能玩，按鍵會自己換位置。',
    '擋到畫面的話，點 ☰ 裡的「按鍵外觀」調整大小和透明度。',
  ] };
}

/** 能不能存檔、倒帶、快轉，每台主機不一樣。 */
function helperPage({ system, touch }: GameFacts): ManualPage {
  const n64 = system === 'n64', rows: Array<[string, string]> = [];
  if (n64) rows.push(['存檔', '用遊戲裡原本的存檔']);
  else rows.push(['存檔', touch ? '☰ 裡選一格按「存」' : 'F5 存，F7 讀'], ['接著玩', '離開會自動存一份']);
  if (!n64) rows.push(['快轉', touch ? '☰ 裡點「快轉」' : '按住 Tab']);
  if (!n64 && system !== 'genesis') rows.push(['倒帶', touch ? '兩根手指按住畫面' : '按住 Backspace']);
  rows.push(['錄音', touch ? '☰ 裡點「錄下遊戲音樂」' : '按 F6，再按一次停']);
  const text = [
    ...(n64 || system === 'genesis' ? [] : ['有些中文化的遊戲不能倒帶，畫面會告訴你。']),
    ...(n64 ? ['這台主機不能快轉和倒帶。'] : []),
    '錄好的音樂，在房間的電腦桌聽。',
  ];
  return { kind: 'text', heading: '小幫手', rows, text };
}

/** 一本六頁：封面、介紹、操作、小幫手、遊玩紀錄、封底。 */
export function manualPages(facts: GameFacts, now = Date.now()): ManualPage[] {
  const { title, systemTitle, year, genre, players, description, favorite, pictured } = facts;
  return [
    { kind: 'cover', heading: title, text: [systemTitle, '使用說明書'], rows: [] },
    { kind: 'text', heading: '這款遊戲', text: [description], rows: ([['年份', year], ['類型', genre], ['人數', players]] as Array<[string, string]>).filter(([, value]) => known(value)) },
    controlPage(facts),
    helperPage(facts),
    { kind: 'record', heading: '遊玩紀錄', rows: [...playRecord(facts, now).rows, ...(favorite ? [['最愛', '已經加入'] as [string, string]] : [])], text: [pictured ? '上次停在這裡' : '玩過之後，這裡會貼上你停下來的畫面。'] },
    { kind: 'back', heading: '', text: [title, systemTitle], rows: [] },
  ];
}

// ===== 翻頁 =====

/** 翻到第 at 頁時，有幾張紙已經翻到左邊。 */
export const turned = (at: number): number => Math.floor((at + 1) / 2);

/** 打開的兩頁一起看時，翻一次跳到哪裡：封面 → 2、3 頁 → 4、5 頁 → 封底。 */
export function nextPage(at: number, way: 1 | -1, spread: boolean, count: number): number {
  if (!spread) return Math.min(count - 1, Math.max(0, at + way));
  const sheets = count / 2, sheet = Math.min(sheets, Math.max(0, turned(at) + way));
  return sheet === 0 ? 0 : sheet * 2 - 1;
}

/** 現在看到的是哪幾頁（從 0 開始）。 */
export function pagesAt(at: number, spread: boolean, count: number): number[] {
  if (!spread || at === 0 || at === count - 1) return [at];
  const left = turned(at) * 2 - 1;
  return [left, left + 1];
}
