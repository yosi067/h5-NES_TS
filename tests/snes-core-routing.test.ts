import { describe, expect, it } from 'vitest';
import {
  getSnes9xUnsupportedReason,
  hasSnes9xSaveMarker,
  isTengaiMakyoZero,
  isUninitializedSnes9xSave,
  shouldForceLegacySnesCore,
  shouldUseDigitalArcadeDpad,
  shouldUseSnes9x,
} from '../src/snes/snes9x-backend';

function makeRom(mapMode: number, cartridgeType: number, { title = 'SOME GAME', region = 0, copierHeader = false, at = 0x7FC0 } = {}): Uint8Array {
  const prefix = copierHeader ? 512 : 0;
  const rom = new Uint8Array(prefix + 0x10000);
  rom.set(new TextEncoder().encode(title.padEnd(21)), prefix + at);
  rom.set([mapMode, cartridgeType, 0, 0, region], prefix + at + 21);
  return rom;
}

describe('SFC core routing', () => {
  it('keeps standard games on the native core', () => {
    expect(shouldUseSnes9x(makeRom(0x20, 0x00))).toBe(false);
  });

  it('runs the chip games that were compared with Snes9x on the native core', () => {
    expect(shouldUseSnes9x(makeRom(0x23, 0x35, { title: 'SUPER MARIO RPG' }))).toBe(false);
    expect(shouldUseSnes9x(makeRom(0x32, 0x45, { title: 'Star Ocean' }))).toBe(false);
    expect(shouldUseSnes9x(makeRom(0x3A, 0xF9, { title: 'HU TENGAI MAKYO ZERO', at: 0xFFC0 }))).toBe(false);
    expect(shouldUseSnes9x(makeRom(0x23, 0x35, { title: 'SUPER MARIO RPG', copierHeader: true }))).toBe(false);
  });

  it('routes other SA-1 games to Snes9x', () => {
    expect(shouldUseSnes9x(makeRom(0x23, 0x34))).toBe(true);
  });

  it.each([0x43, 0x45])('routes other S-DD1 games (type %#) to Snes9x', cartridgeType => {
    expect(shouldUseSnes9x(makeRom(0x32, cartridgeType))).toBe(true);
  });

  it.each([0x13, 0x14, 0x15, 0x1A])('routes SuperFX cartridge type %# to Snes9x', cartridgeType => {
    expect(shouldUseSnes9x(makeRom(0x20, cartridgeType))).toBe(true);
  });

  it.each([0xF5, 0xF9])('routes other SPC7110 games (type %#) to Snes9x', cartridgeType => {
    expect(shouldUseSnes9x(makeRom(0x3A, cartridgeType))).toBe(true);
  });

  it.each([0x03, 0x05, 0xF3])('keeps supported enhancement type %# on the native core', cartridgeType => {
    expect(shouldUseSnes9x(makeRom(0x20, cartridgeType))).toBe(false);
  });

  it('accounts for a 512-byte copier header', () => {
    expect(shouldUseSnes9x(makeRom(0x23, 0x34, { copierHeader: true }))).toBe(true);
  });

  it('keeps only the 50 Hz Super Mario Kart on Snes9x', () => {
    const kart = (region: number) => shouldUseSnes9x(makeRom(0x31, 0x05, { title: 'SUPER MARIO KART', region, at: 0xFFC0 }));
    expect([0, 1, 2].map(kart)).toEqual([false, false, true]);
  });
});

describe('Snes9x browser compatibility', () => {
  it('forces the legacy core on Android Chrome 80', () => {
    expect(shouldForceLegacySnesCore(
      'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/80.0.3987.149 Mobile Safari/537.36',
    )).toBe(true);
  });

  it('uses the modern core on Chrome 91 and newer', () => {
    expect(shouldForceLegacySnesCore(
      'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/91.0.4472.120 Mobile Safari/537.36',
    )).toBe(false);
  });

  it('uses a digital arcade pad only on affected Android browsers', () => {
    expect(shouldUseDigitalArcadeDpad(
      'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/80.0.3987.149 Mobile Safari/537.36',
      true,
    )).toBe(true);
    expect(shouldUseDigitalArcadeDpad(
      'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
      true,
    )).toBe(false);
    expect(shouldUseDigitalArcadeDpad('Mozilla/5.0 (iPhone) Safari/605.1.15', false)).toBe(false);
  });

  it('rejects clearly underpowered Android devices before core startup', () => {
    expect(getSnes9xUnsupportedReason('Mozilla/5.0 (Linux; Android 10) Chrome/100.0', 1, true))
      .toContain('1 GB');
    expect(getSnes9xUnsupportedReason('Mozilla/5.0 (Linux; Android 10) Chrome/100.0', undefined, true))
      .toBeNull();
  });

  it('rejects browsers without WebAssembly', () => {
    expect(getSnes9xUnsupportedReason('Mozilla/5.0', 4, false)).toContain('WebAssembly');
  });
});

describe('Tengai Makyo Zero startup detection', () => {
  it('recognizes the catalog ROM name', () => {
    expect(isTengaiMakyoZero('天外魔境_零.smc')).toBe(true);
    expect(isTengaiMakyoZero('Tengai Makyou Zero.smc')).toBe(true);
  });

  it('does not match unrelated SFC games', () => {
    expect(isTengaiMakyoZero('Super Mario World (USA).sfc')).toBe(false);
  });

  it('recognizes the completed SPC7110 SRAM marker', () => {
    const saveData = new Uint8Array(32);
    const marker = new TextEncoder().encode('SPC7110 CHECK OK');
    saveData.set(marker, saveData.length - marker.length);
    expect(hasSnes9xSaveMarker(saveData, 'SPC7110 CHECK OK')).toBe(true);
    saveData[saveData.length - 1] = 0;
    expect(hasSnes9xSaveMarker(saveData, 'SPC7110 CHECK OK')).toBe(false);
  });

  it('recognizes the marker when SRAM has trailing bytes', () => {
    const saveData = new Uint8Array(32);
    saveData.set(new TextEncoder().encode('SPC7110 CHECK OK'), 4);
    expect(hasSnes9xSaveMarker(saveData, 'SPC7110 CHECK OK')).toBe(true);
  });

  it('only treats an empty or untouched SRAM image as uninitialized', () => {
    expect(isUninitializedSnes9xSave(new Uint8Array())).toBe(true);
    expect(isUninitializedSnes9xSave(new Uint8Array(8192).fill(0xAA))).toBe(true);

    const existingSave = new Uint8Array(8192).fill(0xAA);
    existingSave[128] = 0;
    expect(isUninitializedSnes9xSave(existingSave)).toBe(false);
  });
});