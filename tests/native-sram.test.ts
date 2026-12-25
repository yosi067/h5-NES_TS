import { beforeEach, describe, expect, it, vi } from 'vitest';

const room = vi.hoisted(() => ({ make: vi.fn(async (_urgent?: boolean) => 0) }));
vi.mock('../src/saves/local-space', () => ({ makeLocalRoom: room.make }));
vi.mock('../src/wasm/nes_wasm.js', () => ({ default: async () => {}, EmuWasm: class {} }));

import { runtime } from '../src/app/runtime';
import { persistNativeSram, restoreNativeSram } from '../src/backends/native/native-saves';

const KEY = 'emu_sram_dq.nes';
let sram = '';
const importSram = vi.fn((_data: string) => true);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 模擬空間滿了：指定的 key 寫不進去，其他照常。 */
let full = false;
const realSetItem = Storage.prototype.setItem;

beforeEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  localStorage.clear();
  full = false;
  room.make.mockReset().mockResolvedValue(0);
  importSram.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (full && key.startsWith('emu_sram_')) throw new DOMException('quota', 'QuotaExceededError');
    realSetItem.call(this, key, value);
  });
  runtime.nes = { exportSram: () => sram, importSram } as unknown as typeof runtime.nes;
  runtime.currentRomFilename = 'dq.nes';
});

describe('遊戲內建的電池存檔', () => {
  it('平常直接寫進原本的位置，也從原本的位置讀回', () => {
    sram = 'QQ==';
    persistNativeSram();
    expect(localStorage.getItem(KEY)).toBe('QQ==');
    expect(room.make).not.toHaveBeenCalled();
    restoreNativeSram();
    expect(importSram).toHaveBeenCalledWith('QQ==');
  });

  it('沒有電池存檔的遊戲不寫任何東西', () => {
    sram = '';
    persistNativeSram();
    expect(localStorage.length).toBe(0);
  });

  it('空間滿了：騰出位置後自動補寫，不打擾玩家', async () => {
    full = true;
    room.make.mockImplementation(async () => { full = false; return 1000; });
    sram = 'Qg==';
    persistNativeSram();
    await settle();
    expect(room.make).toHaveBeenCalledWith(true);
    expect(localStorage.getItem(KEY)).toBe('Qg==');
    expect(document.querySelector('.toast-message')).toBeNull();
  });

  it('騰位置的時候又存了一次：補寫的是最新的那一份', async () => {
    full = true;
    let release = () => {};
    room.make.mockImplementationOnce(() => new Promise((resolve) => { release = () => { full = false; resolve(1); }; }));
    sram = 'b2xk';
    persistNativeSram();
    sram = 'bmV3';
    persistNativeSram();
    release();
    await settle();
    expect(localStorage.getItem(KEY)).toBe('bmV3');
  });

  it('怎麼騰都不夠：告訴玩家一次；同一次開啟內再玩這款仍讀得到', async () => {
    full = true;
    sram = 'Qw==';
    persistNativeSram();
    await settle();
    expect(document.querySelector('.toast-message')?.textContent).toContain('存');
    document.body.innerHTML = '';
    persistNativeSram();
    await settle();
    expect(document.querySelector('.toast-message')).toBeNull();
    restoreNativeSram();
    expect(importSram).toHaveBeenCalledWith('Qw==');
  });
});
