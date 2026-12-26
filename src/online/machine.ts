/**
 * 連線時怎麼存讀、比對目前的遊戲。
 *
 * 只有自製核心和街機可以：同樣的狀態、同樣的按鍵，在每台裝置上跑出來都一樣。
 * MD 和 N64 用的核心沒辦法讓外面一格一格控制，不能連線。
 */
import { runtime } from '../app/runtime';
import { clearAudioQueue } from '../audio/audio-output';
import { isFbNeoActive, isNativeCoreActive } from '../backends/active';
import { fbneoCore } from '../backends/fbneo/fbneo-backend';

export interface Machine {
  save(): Uint8Array;
  load(state: Uint8Array): boolean;
  /** 現在這張畫面的指紋。 */
  print(): number;
  /** 有第二個手把。 */
  two: boolean;
}

function fingerprint(pixels: Uint8Array): number {
  let print = 0x811c9dc5;
  for (let i = 0; i < pixels.length; i += 4) print = Math.imul(print ^ (pixels[i] | pixels[i + 1] << 8 | pixels[i + 2] << 16), 0x01000193);
  return print >>> 0;
}

/** 現在這款遊戲；不能連線的話是 null。 */
export function currentMachine(): Machine | null {
  if (!runtime.gameSessionActive) return null;
  if (isFbNeoActive()) {
    const core = fbneoCore;
    return core && {
      two: true,
      save: () => core.saveState(),
      load(state) { core.loadState(state); core.consumeAudioSamples(); clearAudioQueue(); return true; },
      print: () => fingerprint(core.getFrameBufferView()),
    };
  }
  const { nes } = runtime;
  // 有翻譯字幕或數值調整的遊戲，還有不在存檔狀態裡的東西。
  if (!nes || !isNativeCoreActive() || runtime.textOverlay || runtime.gameProfileTuningControls) return null;
  const core = nes.getCoreType();
  return {
    two: core === 'nes' || core === 'snes',
    save: () => nes.exportRewindState(),
    load(state) {
      if (!nes.importRewindState(state)) return false;
      // FC 靜音時會連聲音的中斷一起停掉，遊戲就跑得不一樣了；連線時一律開著，要不要出聲在播放那一端決定。
      if (core === 'nes') nes.setAudioEnabled(true);
      nes.consumeAudioSamples();
      clearAudioQueue();
      return true;
    },
    print: () => fingerprint(new Uint8Array((nes.getWasmMemory() as WebAssembly.Memory).buffer, nes.getFrameBufferPtr(), nes.getFrameBufferLen())),
  };
}
