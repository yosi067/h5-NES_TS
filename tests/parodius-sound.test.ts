// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@mantou/fbneo/fbneo-arcade.wasm?url', () => ({ default: resolve('node_modules/@mantou/fbneo/em-out/fbneo-arcade.wasm') }));
import { ArcadeInputBit, extractFbNeoRomSet, FbNeoArcadeCore, type FbNeoRomSet } from '../src/arcade/fbneo-core';

vi.stubGlobal('window', globalThis);

/** 接在存檔後面的晶片狀態有多長。 */
const EXTRA = 380;
let roms: FbNeoRomSet;

async function start(frames: number): Promise<FbNeoArcadeCore> {
  const core = new FbNeoArcadeCore();
  expect(await core.checkRomValidity(roms)).toMatchObject({ ok: true });
  for (let i = 0; i < frames; i++) core.stepFrame(0, 0);
  return core;
}

/** 投幣、開始，跑一段；每格畫面留一個指紋。 */
function play(core: FbNeoArcadeCore): number[] {
  return Array.from({ length: 300 }, (_, i) => {
    core.stepFrame(i % 100 < 6 ? ArcadeInputBit.Coin : i % 100 > 60 && i % 100 < 66 ? ArcadeInputBit.Start : 0, 0);
    return core.getFrameBufferView().reduce((print, byte) => Math.imul(print ^ byte, 0x01000193), 0x811c9dc5);
  });
}

describe('瘋狂大射擊：關掉重開之後讀檔', () => {
  let state: Uint8Array, original: number[];
  beforeAll(async () => {
    roms = await extractFbNeoRomSet('parodius.zip', new Uint8Array(readFileSync('roms/parodius.zip')).buffer);
    const core = await start(700);
    play(core);
    state = core.saveState();
    original = play(core);
    expect(new Set(original).size).toBeGreaterThan(50);
  }, 60_000);

  it('音效晶片一起讀回來，接下去的畫面和沒關掉過一樣', async () => {
    const core = await start(480);
    core.loadState(state);
    expect(core.saveState().slice(-EXTRA)).toEqual(state.slice(-EXTRA));
    expect(play(core)).toEqual(original);
  }, 60_000);

  it('修好之前存的檔也能接著玩', async () => {
    const core = await start(480);
    core.loadState(state.slice(0, -EXTRA));
    expect(play(core)).toEqual(original);
  }, 60_000);
});
