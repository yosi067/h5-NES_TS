/**
 * 一般版與快速版核心：同一款遊戲跑同樣的格數，畫面、聲音、存檔都要一模一樣。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

type Core = InstanceType<typeof import('../src/wasm/nes_wasm.js').EmuWasm>;

const file = (path: string) => readFileSync(resolve(process.cwd(), path));

const copy = (memory: WebAssembly.Memory, at: number, length: number) => Buffer.from(new Uint8Array(memory.buffer, at, length));

async function openCore(wasm: string): Promise<Core> {
  // 橋接檔一次只能接一份核心，所以各載入一次。
  vi.resetModules();
  const { initSync, EmuWasm } = await import('../src/wasm/nes_wasm.js');
  initSync({ module: file(`src/wasm/${wasm}`) });
  return new EmuWasm();
}

function play(core: Core, rom: string, frames: number) {
  core.setAudioSampleRate(44_100);
  const data = new Uint8Array(file(`roms/${rom}`));
  expect(rom.endsWith('.sfc') ? core.loadSnesRom(data) : rom.endsWith('.gg') ? core.loadGgRom(data) : core.loadRom(data)).toBe(true);
  const memory = core.getWasmMemory() as WebAssembly.Memory;
  const sound: Buffer[] = [];
  for (let frame = 0; frame < frames; frame++) {
    core.setButton(0, 3, frame % 90 > 80);
    core.setButton(0, 7, frame % 40 > 12);
    core.frame();
    sound.push(copy(memory, core.getAudioBufferPtr(), core.getAudioBufferLen() * 4));
    core.consumeAudioSamples();
  }
  return {
    sound: Buffer.concat(sound),
    picture: copy(memory, core.getFrameBufferPtr(), core.getFrameBufferLen()),
    state: core.exportPersistentSaveState() || core.exportSaveState(),
  };
}

describe('兩份核心', () => {
  let normal: Core;
  let fast: Core;

  beforeAll(async () => {
    normal = await openCore('nes_wasm_bg.wasm');
    fast = await openCore('nes_wasm_simd_bg.wasm');
  });

  it.each([
    'SuperMarioBros3.nes',
    'Super Mario World (USA).sfc',
    'Sonic Drift 2 (World).gg',
    'Super Mario Land 2 - 6 Golden Coins (USA, Europe) (Rev 2).gb',
  ])('%s 的結果完全相同', (rom) => {
    const a = play(normal, rom, 420);
    const b = play(fast, rom, 420);
    expect(a.sound.length).toBeGreaterThan(300_000 * 4);
    expect(a.sound.some((byte) => byte !== 0)).toBe(true);
    expect(b.sound.equals(a.sound), '聲音').toBe(true);
    expect(b.picture.equals(a.picture), '畫面').toBe(true);
    expect(b.state === a.state, '存檔').toBe(true);
  });

  it('一般版不含向量指令，舊瀏覽器才載得起來', () => {
    expect(hasVectorTypes(file('src/wasm/nes_wasm_bg.wasm'))).toBe(false);
    expect(hasVectorTypes(file('src/wasm/nes_wasm_simd_bg.wasm'))).toBe(true);
  });
});

/** 區域變數裡有沒有 v128 型別（0x7b）；用到向量指令的函式一定會宣告。 */
function hasVectorTypes(wasm: Buffer): boolean {
  let at = 8;
  const number = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = wasm[at++];
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < wasm.length) {
    const section = wasm[at++];
    const end = number() + at;
    if (section === 10) {
      for (let count = number(); count > 0; count--) {
        const next = number() + at;
        for (let groups = number(); groups > 0; groups--) {
          number();
          if (wasm[at++] === 0x7b) return true;
        }
        at = next;
      }
      return false;
    }
    at = end;
  }
  return false;
}
