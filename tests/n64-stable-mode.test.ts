import { readFileSync } from 'fs';
import JSZip from 'jszip';
import { beforeEach, describe, expect, it } from 'vitest';
import { isCoreCrash, needsStableMode, readN64GameCode, rememberStableMode } from '../src/n64/stable-mode';

/** 依三種位元組排列重排同一份檔頭。 */
function headerIn(order: 'z64' | 'v64' | 'n64', code: string): ArrayBuffer {
  const native = new Uint8Array(0x40);
  native.set([0x80, 0x37, 0x12, 0x40]);
  native.set([...code].map((letter) => letter.charCodeAt(0)), 0x3B);
  const swap = order === 'z64' ? 0 : order === 'v64' ? 1 : 3;
  return Uint8Array.from(native, (_, index) => native[index ^ swap]).buffer as ArrayBuffer;
}

beforeEach(() => localStorage.clear());

describe('N64 穩定模式', () => {
  it.each(['z64', 'v64', 'n64'] as const)('%s 排列都讀得到卡帶代碼', (order) => {
    expect(readN64GameCode(headerIn(order, 'NSME'))).toBe('NSME');
  });

  it('太短或沒有代碼的檔案回傳空字串，不會誤判', () => {
    expect(readN64GameCode(new ArrayBuffer(16))).toBe('');
    expect(readN64GameCode(new ArrayBuffer(0x40))).toBe('');
    expect(needsStableMode('')).toBe(false);
  });

  it('遊戲庫裡的瑪利歐網球一開始就用穩定模式', async () => {
    const archive = await JSZip.loadAsync(readFileSync('roms/Mario Tennis.zip'));
    const rom = await Object.values(archive.files).find((entry) => entry.name.endsWith('.z64'))!.async('arraybuffer');
    expect(needsStableMode(readN64GameCode(rom))).toBe(true);
  });

  it('停住過的遊戲會記住，其他遊戲不受影響', () => {
    expect(needsStableMode('NSME')).toBe(false);
    rememberStableMode('NSME');
    rememberStableMode('NSME');
    rememberStableMode('');
    expect(needsStableMode('NSME')).toBe(true);
    expect(needsStableMode('NMKE')).toBe(false);
    expect(localStorage.getItem('h5emu.n64.stable-mode.v1')).toBe('["NSME"]');
  });

  it('記錄壞掉時當作沒有記錄', () => {
    localStorage.setItem('h5emu.n64.stable-mode.v1', '{oops');
    expect(needsStableMode('NSME')).toBe(false);
  });

  it('只有核心本身出錯才算停住', () => {
    expect(isCoreCrash(new WebAssembly.RuntimeError('memory access out of bounds'))).toBe(true);
    expect(isCoreCrash(new WebAssembly.CompileError('Compiling function #0 failed'))).toBe(true);
    expect(isCoreCrash(new Error('memory access out of bounds'))).toBe(false);
    expect(isCoreCrash(new DOMException('play() failed', 'NotAllowedError'))).toBe(false);
    expect(isCoreCrash(undefined)).toBe(false);
  });
});
