import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/wasm/nes_wasm.js', () => ({ default: async () => {}, EmuWasm: class {} }));
vi.mock('../src/backends/lifecycle', async (original) => ({ ...await original<object>(), renderFrame: () => {} }));

import { runtime } from '../src/app/runtime';
import { startNativeLoop } from '../src/backends/native/native-loop';

const RATE = 44100;
/** 每一格做出多少聲音 */
let lengths: (frame: number) => number;
let frames = 0, made = 0, buffered = 0;
let next: FrameRequestCallback | null = null;

/** 螢幕每秒更新 60 次，跑 seconds 秒；回傳遊戲裡過了幾秒。 */
function play(coreType: string, seconds: number): number {
  frames = made = buffered = 0;
  runtime.nes = {
    getCoreType: () => coreType,
    setClock: () => {},
    frame: () => { buffered = lengths(frames++); made += buffered; },
    getAudioBufferLen: () => buffered,
    getAudioBufferPtr: () => 0,
    getWasmMemory: () => ({ buffer: new ArrayBuffer(4096 * 4) }),
    consumeAudioSamples: () => { buffered = 0; },
    exportRewindState: () => new Uint8Array(1),
  } as unknown as typeof runtime.nes;
  runtime.ctx = {} as CanvasRenderingContext2D;
  runtime.imageData = {} as ImageData;
  const start = performance.now();
  startNativeLoop();
  for (let i = 1; i <= seconds * 60; i++) next!(start + i * 1000 / 60);
  runtime.isRunning = false;
  return made / RATE;
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { next = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

describe('自製核心跑多快', () => {
  const whole = (frame: number) => Math.floor((frame + 1) * 738.35) - Math.floor(frame * 738.35);

  it('GB 平常每秒 59.73 格', () => {
    lengths = whole;
    expect(play('gb', 60)).toBeCloseTo(60, 1);
    expect(frames / 60).toBeCloseTo(59.73, 1);
  });

  it('GB 關掉螢幕再打開的短格不會讓聲音不夠用', () => {
    // 平均每 20 格有一格只有一小段
    lengths = (frame) => frame % 20 === 7 ? frame * 37 % 700 : whole(frame);
    const seconds = play('gb', 60);
    expect(Math.abs(seconds - 60)).toBeLessThan(0.034);
    expect(frames).toBeGreaterThan(60 * 60);
  });

  it('GB 就算一直沒有聲音也不會卡在迴圈裡', () => {
    lengths = () => 0;
    play('gb', 1);
    expect(frames).toBeGreaterThan(0);
    expect(frames).toBeLessThanOrEqual(1100);
  });

  it('其他主機照固定的格數跑', () => {
    lengths = () => 100;
    for (const [core, fps] of [['nes', 60.0988], ['gg', 59.92]] as const) {
      play(core, 60);
      expect(frames / 60, core).toBeCloseTo(fps, 1);
    }
  });
});
