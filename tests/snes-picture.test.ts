import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/wasm/nes_wasm.js', () => ({ default: async () => {}, EmuWasm: class {} }));

import { runtime } from '../src/app/runtime';
import { enlarge, renderNativeFrame } from '../src/backends/native/native-render';

const RED = 0xff0000ff, BLUE = 0xffff0000;
let canvas: { width: number; height: number };
let shown: ImageData;

/** 核心畫好一張 width×height 的圖，左半紅、右半藍。 */
function play(width: number, height: number): void {
  const frame = new Uint32Array(width * height).map((_, i) => (i % width < width / 2 ? RED : BLUE));
  runtime.nes = {
    getWasmMemory: () => ({ buffer: frame.buffer }), getFrameBufferPtr: () => 0, getFrameBufferLen: () => frame.byteLength,
    getCoreType: () => 'snes', getScreenWidth: () => width, getScreenHeight: () => height,
  } as unknown as typeof runtime.nes;
  renderNativeFrame();
}

const dot = (x: number, y: number) => new Uint32Array(shown.data.buffer)[y * canvas.width + x];

beforeEach(() => {
  const createImageData = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData;
  canvas = { width: 256, height: 224 };
  runtime.canvas = canvas as HTMLCanvasElement;
  runtime.ctx = { createImageData, putImageData: (picture: ImageData) => { shown = picture; } } as unknown as CanvasRenderingContext2D;
  runtime.imageData = createImageData(256, 224);
  runtime.textOverlay = null;
});

describe('超任的畫面大小', () => {
  it('平常照原本的 256×224 畫', () => {
    play(256, 224);
    expect(canvas).toEqual({ width: 256, height: 224 });
    expect([dot(0, 0), dot(127, 223), dot(128, 0), dot(255, 223)]).toEqual([RED, RED, BLUE, BLUE]);
  });

  it.each([[512, 224], [256, 448], [512, 448]])('遇到 %i×%i 的細畫面就換成 512×448，之後不再換回來', (width, height) => {
    play(width, height);
    for (const [w, h] of [[width, height], [256, 224]]) {
      play(w, h);
      expect(canvas).toEqual({ width: 512, height: 448 });
      expect([dot(0, 0), dot(255, 447), dot(256, 0), dot(511, 447)]).toEqual([RED, RED, BLUE, BLUE]);
    }
  });

  it('放大時每個點變成一樣大的一塊', () => {
    const to = new Uint32Array(4 * 4);
    enlarge(new Uint32Array([1, 2, 3, 4]), 2, 2, to, 4, 4);
    expect([...to]).toEqual([1, 1, 2, 2, 1, 1, 2, 2, 3, 3, 4, 4, 3, 3, 4, 4]);
  });
});
