/**
 * 把玩遊戲時錄下的錄音帶（src/tapes/）接到電腦桌的播放器：標籤怎麼寫、聲音怎麼還原。
 */
import type { RomInfo } from '../app/types';
import { clockText, tapeGain, unwind } from '../tapes/tape-sound';
import { tapes, type TapeInfo } from '../tapes/tape-store';
import { shortTitle } from './cartridges';
import type { LoadTape, Tape } from './lofi';
import { photoDate } from './photo-wall';

const COLORS = ['#ff8a5c', '#62c7f2', '#8fdc7a', '#f58fc0', '#ffd05c', '#b9a2ff'];

/** 標籤：遊戲名稱、哪天錄的、多長；同一款錄了好幾卷就照先後編號。 */
export function tapeLabels(list: readonly TapeInfo[], find: (file: string) => RomInfo | undefined): Tape[] {
  return list.map((info, i) => {
    const same = (other: TapeInfo) => (info.file ? other.file === info.file : !other.file && other.title === info.title);
    const rom = info.file ? find(info.file) : undefined, number = list.filter(same).length > 1 ? list.slice(i).filter(same).length : 0;
    return { id: info.id, seconds: info.seconds, color: COLORS[Math.abs(info.id) % COLORS.length], title: rom ? shortTitle(rom) : info.title, number, day: photoDate(info.at), detail: `${number ? `第 ${number} 卷　` : ''}${clockText(info.seconds)}` };
  });
}

export const loadTape: LoadTape = async (context, id) => {
  const info = tapes.list.find((tape) => tape.id === id), data = await tapes.sound(id);
  if (!info || !data) return null;
  const sides = unwind({ ...info, data }), buffer = context.createBuffer(sides.length, sides[0].length, info.rate);
  sides.forEach((side, channel) => buffer.copyToChannel(side, channel));
  return { buffer, gain: tapeGain(info.peak) };
};
