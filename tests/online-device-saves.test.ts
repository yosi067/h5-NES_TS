import { beforeEach, describe, expect, it, vi } from 'vitest';

const n64 = vi.hoisted(() => new Map<string, { bytes: Uint8Array; at: number }>());
vi.mock('../src/features/save-backup', () => ({
  N64_SAVE_PREFIX: '/mupen64plus/saves/',
  listN64Saves: async (times?: Map<string, number>) => [...n64].map(([path, { bytes, at }]) => { times?.set(path, at); return [path, bytes]; }),
  writeN64Saves: async () => {},
}));
vi.mock('../src/storage/binary-state-store', () => ({ listBinaryStateKeys: async () => [], readBinaryState: async () => null, writeBinaryState: async () => {} }));

import { runtime } from '../src/app/runtime';
import { deviceSaves, gameSaveKeys } from '../src/online/device-saves';

const PATH = '/mupen64plus/saves/Zelda.sra', KEY = `n64:${PATH}`;
beforeEach(() => { n64.clear(); localStorage.clear(); });

describe('N64 遊戲自己存的進度', () => {
  it('列得出來也讀得到，內容變了記號就變', async () => {
    n64.set(PATH, { bytes: new Uint8Array([1, 2]), at: 5 });
    const before = (await deviceSaves.list()).get(KEY);
    expect(before).toBeTruthy();
    expect(await deviceSaves.read(KEY)).toEqual(new Uint8Array([1, 2]));
    n64.set(PATH, { bytes: new Uint8Array([1, 3]), at: 6 });
    expect((await deviceSaves.list()).get(KEY)).not.toBe(before);
  });

  it('這次打開網頁以前寫的才知道時間；剛剛才建的多半是空檔，當作不知道', async () => {
    const old = performance.timeOrigin - 60_000;
    n64.set(PATH, { bytes: new Uint8Array([1]), at: old });
    await deviceSaves.list();
    expect(deviceSaves.time(KEY)).toBe(old);
    n64.set(PATH, { bytes: new Uint8Array([1]), at: performance.timeOrigin + 1 });
    await deviceSaves.list();
    expect(deviceSaves.time(KEY)).toBeNull();
    expect(deviceSaves.time('n64:/mupen64plus/saves/沒看過.eep')).toBeNull();
    expect(deviceSaves.time('emu_sram_x.sfc')).toBeNull();
  });

  it('找回以前的進度：照卡帶認出這款遊戲的檔案，別款的不算', async () => {
    const rom = new Uint8Array(0x1000), mario = '/mupen64plus/saves/Super Mario 64 (U) [!].eep';
    rom.set([0x80, 0x37, 0x12, 0x40]);
    rom.set([0x63, 0x5a, 0x2b, 0xff, 0x8b, 0x02, 0x23, 0x26], 0x10);
    n64.set(PATH, { bytes: new Uint8Array([1]), at: 1 });
    n64.set(mario, { bytes: new Uint8Array([1]), at: 1 });
    runtime.currentRomFilename = 'game.sfc';
    runtime.activeBackend = 'wasm';
    expect(await gameSaveKeys()).toEqual(['emu_sram_game.sfc']);
    runtime.activeBackend = 'mupen64';
    runtime.currentN64RomData = rom.buffer;
    expect(await gameSaveKeys()).toEqual([`n64:${mario}`]);
    runtime.currentN64RomData = new ArrayBuffer(0x1000);
    expect(await gameSaveKeys()).toEqual([]);
  });
});
