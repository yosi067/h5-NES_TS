/**
 * N64 的穩定模式。
 *
 * 平常把常跑的程式編譯成 WebAssembly 來執行（emuMode 2），最快。穩定模式（emuMode 1）全部逐條解譯：慢很多，但不靠編譯。
 * 遊戲庫的每一款都能用快的方式玩。萬一有遊戲讓核心停住，後端會用穩定模式重開一次，並記住這款遊戲，下次直接用。
 */
import { getSafeStorage } from '../app/storage';

/** v1 記的是被舊編譯器弄停的遊戲，新的編譯器沒有那個問題，所以不沿用。 */
const REMEMBERED_KEY = 'h5emu.n64.stable-mode.v2';


/** 讀卡帶代碼（檔頭 0x3B 起四個字）；三種位元組排列（.z64／.v64／.n64）都認得，讀不出來時回傳空字串。 */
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
  return code !== '' && rememberedGames().includes(code);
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
