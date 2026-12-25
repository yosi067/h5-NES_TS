/**
 * N64 的穩定模式。
 *
 * 平常用動態重新編譯（emuMode 2）執行，最快。少數遊戲會讓它編出壞掉的程式，整個核心就停在那裡不動。
 * 穩定模式（emuMode 1，快取式直譯）不走那條路：慢一些，但不會這樣停住。
 * - 已知一定會停住的遊戲，一開始就用穩定模式。
 * - 其他遊戲萬一停住，後端會用穩定模式重開一次，並記住這款遊戲，下次直接用。
 */
import { getSafeStorage } from '../app/storage';

const REMEMBERED_KEY = 'h5emu.n64.stable-mode.v1';

/** 卡帶代碼（檔頭 0x3B 起四個字）。每一款都實測過：動態重新編譯必定停住，穩定模式能玩。 */
const KNOWN_GAMES = new Set([
  'NM8E', // 瑪利歐網球（美版）：開頭商標就停住
]);


/** 讀卡帶代碼；三種位元組排列（.z64／.v64／.n64）都認得，讀不出來時回傳空字串。 */
export function readN64GameCode(rom: ArrayBuffer): string {
  if (rom.byteLength < 0x40) return '';
  const header = new Uint8Array(rom, 0, 0x40);
  // 第一個位元組在三種排列下分別是 80、37、40；換算成每個位元組實際放在哪裡。
  const swap = header[0] === 0x37 ? 1 : header[0] === 0x40 ? 3 : 0;
  const code = String.fromCharCode(...[0x3B, 0x3C, 0x3D, 0x3E].map((offset) => header[offset ^ swap]));
  return /^[A-Z0-9]{4}$/.test(code) ? code : '';
}


function rememberedGames(): string[] {
  try {
    const list = JSON.parse(getSafeStorage()?.getItem(REMEMBERED_KEY) ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}


export function needsStableMode(code: string): boolean {
  return code !== '' && (KNOWN_GAMES.has(code) || rememberedGames().includes(code));
}


export function rememberStableMode(code: string): void {
  if (code === '' || needsStableMode(code)) return;
  try {
    getSafeStorage()?.setItem(REMEMBERED_KEY, JSON.stringify([...rememberedGames(), code]));
  } catch {
    // 記不住時，下次遇到同樣狀況再重開一次就好。
  }
}


/** 核心的程式本身出錯；一般的網路或播放限制錯誤不算。 */
export function isCoreCrash(reason: unknown): boolean {
  return reason instanceof WebAssembly.RuntimeError || reason instanceof WebAssembly.CompileError;
}
