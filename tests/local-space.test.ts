import { beforeEach, describe, expect, it, vi } from 'vitest';

const binaryStore = vi.hoisted(() => ({
  entries: new Map<string, Uint8Array>(),
  failWrites: false,
  /** 模擬「交易回報成功，但實際沒有寫進去」。 */
  dropWrites: false,
  onRead: null as ((key: string) => void) | null,
}));

vi.mock('../src/storage/binary-state-store', () => ({
  readBinaryState: async (key: string) => {
    binaryStore.onRead?.(key);
    const value = binaryStore.entries.get(key);
    return value ? new Uint8Array(value) : null;
  },
  writeBinaryState: async (key: string, data: Uint8Array) => {
    if (binaryStore.failWrites) throw new Error('IndexedDB unavailable');
    if (!binaryStore.dropWrites) binaryStore.entries.set(key, new Uint8Array(data));
  },
}));

import { CROWDED_CHARS, makeLocalRoom, ROOMY_CHARS, usedChars } from '../src/saves/local-space';
import { BASE64_SLOT_FORMAT, readPersistentSlot } from '../src/saves/persistent-slot';
import { NES_SLOT_FORMAT, TEXT_SLOT_FORMAT } from '../src/saves/slot-formats';

const K = 1024;
const nesState = (slot: number, size = 540 * K) => `NES-SAVE-1:${slot}`.padEnd(size, 'A');
const fillWithNes = (count: number) => {
  for (let slot = 0; slot < count; slot++) localStorage.setItem(`emu_savestate_nes_game${slot}_nes_0`, nesState(slot));
};
const nesLeft = () => Object.keys(localStorage).filter((key) => key.startsWith('emu_savestate_nes_')).length;

beforeEach(() => {
  localStorage.clear();
  binaryStore.entries.clear();
  binaryStore.failWrites = false;
  binaryStore.dropWrites = false;
  binaryStore.onRead = null;
  vi.restoreAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('平常不動舊存檔', () => {
  it('空間還夠時什麼都不搬', async () => {
    fillWithNes(7);
    expect(usedChars(localStorage)).toBeLessThan(CROWDED_CHARS);
    expect(await makeLocalRoom()).toBe(0);
    expect(nesLeft()).toBe(7);
    expect(binaryStore.entries.size).toBe(0);
  });
});

describe('快滿時把舊存檔搬去大空間', () => {
  it('搬到夠用就停，搬走的每一格都還讀得到', async () => {
    fillWithNes(8);
    const freed = await makeLocalRoom();
    expect(freed).toBeGreaterThan(0);
    expect(usedChars(localStorage)).toBeLessThanOrEqual(ROOMY_CHARS);
    expect(nesLeft()).toBeGreaterThan(0);
    for (let slot = 0; slot < 8; slot++) {
      expect(await readPersistentSlot(`emu_savestate_nes_game${slot}_nes_0`, NES_SLOT_FORMAT)).toBe(nesState(slot));
    }
  });

  it('先搬 FC，其他主機的存檔能不動就不動', async () => {
    localStorage.setItem('emu_savestate_snes_rpg_smc_0', 'B'.repeat(700 * K));
    localStorage.setItem('emu_savestate_gb_tetris_gb_0', 'Q0Q=');
    fillWithNes(7);
    await makeLocalRoom();
    expect(localStorage.getItem('emu_savestate_snes_rpg_smc_0')).toHaveLength(700 * K);
    expect(localStorage.getItem('emu_savestate_gb_tetris_gb_0')).toBe('Q0Q=');
    expect(nesLeft()).toBeLessThan(7);
  });

  it('只有其他主機的存檔時也會搬，搬完用各自的讀法讀得到同樣的內容', async () => {
    const snes = 'C'.repeat(2_400 * K);
    const arcade = btoa(String.fromCharCode(...new Uint8Array(3000).map((_, index) => index % 256)));
    localStorage.setItem('emu_savestate_snes_rpg_smc_1', snes);
    localStorage.setItem('emu_savestate_gb_zelda_gb_2', 'D'.repeat(1_700 * K));
    localStorage.setItem('emu_savestate_fbneo_kof98_zip_0', arcade);
    await makeLocalRoom(true);
    expect(localStorage.getItem('emu_savestate_snes_rpg_smc_1')).toBeNull();
    expect(await readPersistentSlot('emu_savestate_snes_rpg_smc_1', TEXT_SLOT_FORMAT)).toBe(snes);
    expect(await readPersistentSlot('emu_savestate_gb_zelda_gb_2', TEXT_SLOT_FORMAT)).toHaveLength(1_700 * K);
    expect(BASE64_SLOT_FORMAT.toLocal((await readPersistentSlot('emu_savestate_fbneo_kof98_zip_0', BASE64_SLOT_FORMAT))!)).toBe(arcade);
  });

  it('IndexedDB 裡有比較舊的同一格時，搬過去的是比較新的這一份', async () => {
    fillWithNes(8);
    const key = 'emu_savestate_nes_game0_nes_0';
    binaryStore.entries.set(key, new TextEncoder().encode('NES-SAVE-1:older'));
    await makeLocalRoom();
    expect(await readPersistentSlot(key, NES_SLOT_FORMAT)).toBe(nesState(0));
  });

  it('剛剛寫不進去時，就算用量看起來不高也會騰', async () => {
    fillWithNes(3);
    expect(await makeLocalRoom(true)).toBeGreaterThan(0);
    expect(nesLeft()).toBeLessThan(3);
  });
});

describe('搬不成就留著原件', () => {
  it('IndexedDB 不能用', async () => {
    fillWithNes(8);
    binaryStore.failWrites = true;
    expect(await makeLocalRoom()).toBe(0);
    expect(nesLeft()).toBe(8);
  });

  it('IndexedDB 回報成功但讀回來沒有東西', async () => {
    fillWithNes(8);
    binaryStore.dropWrites = true;
    expect(await makeLocalRoom()).toBe(0);
    expect(nesLeft()).toBe(8);
  });

  it('搬到一半原件被改過（例如另一個分頁剛存檔），不刪新的那一份', async () => {
    fillWithNes(8);
    const key = 'emu_savestate_nes_game0_nes_0';
    binaryStore.onRead = (read) => { if (read === key) localStorage.setItem(key, 'NES-SAVE-1:newest'); };
    await makeLocalRoom();
    binaryStore.onRead = null;
    expect(await readPersistentSlot(key, NES_SLOT_FORMAT)).toBe('NES-SAVE-1:newest');
  });

  it('認不得的舊格式、電池存檔、設定和 EmulatorJS 的存檔都不碰', async () => {
    const untouched: Record<string, string> = {
      'emu_savestate_nes_old_nes_0': '{"cpu":{}}'.padEnd(300 * K, ' '),
      'emu_savestate_nes_old_nes_1': '4e455357#NES-TEMP-2:x',
      'emu_savestate_snes9x_doom_sfc_0': 'AAEC'.repeat(1000),
      'emu_sram_zelda.nes': 'c3JhbQ=='.repeat(1000),
      'h5emu.save-meta.v1': '{"a":1}',
    };
    for (const [key, value] of Object.entries(untouched)) localStorage.setItem(key, value);
    fillWithNes(7);
    await makeLocalRoom(true);
    for (const [key, value] of Object.entries(untouched)) expect(localStorage.getItem(key)).toBe(value);
    expect(nesLeft()).toBeLessThan(9);
  });
});
