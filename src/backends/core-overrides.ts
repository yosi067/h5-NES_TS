/**
 * 自製核心目前跑不對、改交給備用核心的遊戲。
 *
 * 認的是檔案內容（大小加 CRC-32），不是檔名：玩家自己開同一份檔案也會走對的核心，
 * 名稱相近的其他版本（例如超任的勇者鬥惡龍 3）不受影響。
 * 自製核心修好某一款之後，把那一行刪掉就會換回來。兩種核心的存檔 key 不同（見 saves/save-keys.ts），不會互相覆蓋。
 */
import { crc32 } from '../app/crc32';
import type { EmulatorJsCore } from '../snes/snes9x-backend';

interface CoreOverride {
  game: string;
  size: number;
  crc: number;
  core: EmulatorJsCore;
  /** 在自製核心上的狀況，給之後要修核心的人看。 */
  symptom: string;
}

export const CORE_OVERRIDES: readonly CoreOverride[] = [
  { game: '勇者鬥惡龍 3', size: 786_464, crc: 0xF8723F10, core: 'nes', symptom: '一開始就是灰畫面' },
  { game: '勇者鬥惡龍 4', size: 1_048_608, crc: 0x2656DF9F, core: 'nes', symptom: '一開始就是灰畫面' },
  { game: '半熟英雄', size: 655_392, crc: 0x216FE6AF, core: 'nes', symptom: '選完劇本後全黑' },
  { game: '瘋狂賽車', size: 24_592, crc: 0x868F5B95, core: 'nes', symptom: '標題畫面按開始沒有反應' },
  { game: '幽遊白書 爆鬥暗黑武術會', size: 262_160, crc: 0x44070CFA, core: 'nes', symptom: '畫面圖案錯亂' },
  { game: '皇家騎士團 2（繁體中文 Beta 2）', size: 4_194_304, crc: 0x5FDC2849, core: 'snes', symptom: '全黑' },
];


/** 這份遊戲要改用哪一顆備用核心；照常使用自製核心時回傳 null。 */
export function findCoreOverride(rom: Uint8Array): EmulatorJsCore | null {
  // 先比大小：絕大多數遊戲在這裡就排除了，不必算整份檔案。
  const candidates = CORE_OVERRIDES.filter((item) => item.size === rom.length);
  if (candidates.length === 0) return null;
  const crc = crc32(rom);
  return candidates.find((item) => item.crc === crc)?.core ?? null;
}
