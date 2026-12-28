import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { beforeAll, describe, expect, it } from 'vitest';
import { crc32 } from '../src/app/crc32';
import { shouldUseSnes9x } from '../src/snes/snes9x-backend';
import { EmuWasm, initSync } from '../src/wasm/nes_wasm.js';

const { roms } = JSON.parse(readFileSync('public/roms.json', 'utf8').replace(/^\uFEFF/, '')) as { roms: Array<{ name: string; file: string; system: string }> };

async function romBytes(file: string): Promise<Uint8Array> {
  const data = readFileSync(`roms/${file}`);
  if (!/\.zip$/i.test(file)) return new Uint8Array(data);
  const archive = await JSZip.loadAsync(data);
  const rom = Object.values(archive.files).find((entry) => !entry.dir && /\.(nes|smc|sfc|fig)$/i.test(entry.name));
  return rom!.async('uint8array');
}

describe('遊戲庫用哪一顆核心', () => {
  beforeAll(() => { initSync({ module: readFileSync('src/wasm/nes_wasm_bg.wasm') }); });

  it('FC 和超任全部用自製核心，沒有一款要靠備用核心', async () => {
    const core = new EmuWasm(), spare: string[] = [];
    for (const { name, file, system } of roms.filter(({ system }) => system === 'nes' || system === 'snes')) {
      const rom = await romBytes(file);
      if (!(system === 'nes' ? core.loadRom(rom) : !shouldUseSnes9x(rom) && core.loadSnesRom(rom))) spare.push(name);
    }
    core.free();
    expect(spare).toEqual([]);
  }, 60_000);
});

it('CRC-32 的算法和各家資料庫一致', () => {
  expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xCBF43926);
  expect(crc32(new Uint8Array())).toBe(0);
});
