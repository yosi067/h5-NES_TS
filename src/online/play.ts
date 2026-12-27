/** 連線這一邊要用到的遊戲操作：現在玩什麼、載入朋友的那一款。 */
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { detectRomSystem, getRomCatalogEntry, getRomDisplayName } from '../catalog/machines';
import { romCatalog } from '../lobby/lobby-view';
import { isRoomOpen, stepOutOfRoom } from '../room3d/entry';
import { loadRomFromServer, showRomSelector } from '../session/game-loader';
import { currentMachine } from './machine';
import type { GameInfo } from './party';

/** 能不能觀戰、能不能兩個人一起玩；GB 和 GG 只有一個手把。 */
export const canWatch = ({ alone }: GameInfo): boolean => !alone;
export const canPlay = (game: GameInfo): boolean => canWatch(game) && game.system !== 'gb' && game.system !== 'gg';

export const titleOf = (file: string): string => getRomDisplayName(getRomCatalogEntry(file));

export function currentGame(): GameInfo | null {
  const file = runtime.currentCatalogFile;
  const rom = runtime.gameSessionActive && file ? romCatalog.find((item) => item.file === file) : undefined;
  return rom ? { file, title: runtime.currentGameTitle, system: detectRomSystem(rom), alone: currentMachine() === null } : null;
}

async function load(file: string): Promise<boolean> {
  if (isRoomOpen()) await stepOutOfRoom();
  // 自己的那一局先照平常的方式離開，進度才會存起來。
  if (runtime.gameSessionActive && !online.borrowed) await showRomSelector();
  await loadRomFromServer(file);
  return runtime.gameSessionActive && runtime.currentCatalogFile === file;
}

/** 載入朋友的那一局：不讀、也不寫自己的存檔。borrowNext 由呼叫的地方收回，因為可能又換了一款。 */
export async function loadBorrowed(file: string): Promise<boolean> {
  online.borrowNext = true;
  return load(file);
}

/** 載入自己的那一局。 */
export async function loadOwn(file: string): Promise<boolean> {
  online.borrowNext = false;
  return load(file);
}
