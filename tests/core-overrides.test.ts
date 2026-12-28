import { readFileSync } from 'fs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { crc32 } from '../src/app/crc32';
import { CORE_OVERRIDES, findCoreOverride } from '../src/backends/core-overrides';
import { shouldUseSnes9x } from '../src/snes/snes9x-backend';

const catalog = JSON.parse(readFileSync('public/roms.json', 'utf8').replace(/^\uFEFF/, '')) as {
  roms: Array<{ name: string; file: string; system: string }>;
};

async function romBytes(file: string): Promise<Uint8Array> {
  const data = readFileSync(`roms/${file}`);
  if (!/\.zip$/i.test(file)) return new Uint8Array(data);
  const archive = await JSZip.loadAsync(data);
  const rom = Object.values(archive.files).find((entry) => !entry.dir && /\.(nes|smc|sfc|fig)$/i.test(entry.name));
  return rom!.async('uint8array');
}

describe('備用核心對照表', () => {
  it('CRC-32 的算法和各家資料庫一致', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xCBF43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it('大小相同但內容不同的遊戲不會被認錯', () => {
    for (const item of CORE_OVERRIDES) expect(findCoreOverride(new Uint8Array(item.size))).toBeNull();
  });

  it('遊戲庫裡剛好是這幾款改用備用核心；其他 FC 和所有超任遊戲都用自製核心', async () => {
    const routed: Record<string, string> = {};
    for (const rom of catalog.roms.filter((item) => item.system === 'nes' || item.system === 'snes')) {
      const bytes = await romBytes(rom.file), core = findCoreOverride(bytes) ?? (rom.system === 'snes' && shouldUseSnes9x(bytes) ? 'snes' : null);
      if (core) routed[rom.file] = core;
    }
    expect(routed).toEqual({
      '勇者鬥惡龍3.zip': 'nes',
      '勇者鬥惡龍4.zip': 'nes',
      '半熟英雄.zip': 'nes',
      '瘋狂賽車.zip': 'nes',
      '幽游白書-爆斗暗黑武術會.zip': 'nes',
    });
  }, 60_000);
});
