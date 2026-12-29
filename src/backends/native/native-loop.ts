/**
 * 自製 WASM 核心（FC / GB / GG / SFC）的固定步長幀迴圈。
 */
import { online } from '../../app/online';
import { runtime } from '../../app/runtime';
import { audioContext, drainWasmAudioToWorklet, syncAudioWorkletState } from '../../audio/audio-output';
import { perfNow, recordEmulation, recordRender } from '../../features/perf-monitor';
import { captureNativeRewind, rewindHeld, runFastForwardNativeFrames, stepNativeRewind } from '../../features/speed';
import { applyNativePads, heldNativePads } from '../../input/native-input';
import { renderFrame } from '../lifecycle';
import { tellClock } from './cartridge-clock';
import { createSnesFrameDiagnostics } from './snes-diagnostics';

/** 各主機的實機幀率：FC NTSC 60.0988、GB 59.7275、GG 59.92 (3579545 / 228 / 262)。 */
function targetFpsFor(coreType: string): number {
  return coreType === 'gb' ? 59.7275 : coreType === 'gg' ? 59.92 : 60.0988;
}


/**
 * GB 的這一格實際過了幾毫秒。遊戲換場景時會把螢幕關掉再打開，那一格比較短；
 * 照樣當成完整的一格來等，聲音就會少一小段而斷掉。聲音是照時間做的，看做出多少就知道過了多久。
 */
function gbFrameTime(samples: number): number {
  return Math.max(1, samples / (audioContext?.sampleRate ?? 44100) * 1000);
}


export function startNativeLoop(): void {
  if (runtime.animationId !== null) {
    cancelAnimationFrame(runtime.animationId);
  }

  runtime.isRunning = true;
  syncAudioWorkletState();
  tellClock();

  const coreType = runtime.nes?.getCoreType() || 'nes';
  const TARGET_FRAME_TIME = 1000 / targetFpsFor(coreType);
  const diagnostics = createSnesFrameDiagnostics(coreType);
  let lastFrameTime = performance.now();
  let accumulator = 0;

  const frameLoop = (currentTime: number): void => {
    if (!runtime.nes || !runtime.ctx || !runtime.imageData || !runtime.isRunning) return;

    const deltaTime = currentTime - lastFrameTime;
    lastFrameTime = currentTime;

    // 分頁在背景、手機鎖住的時候，這裡整段時間都不會被叫到。
    if (deltaTime > 1000) tellClock();

    accumulator += deltaTime;

    if (accumulator > TARGET_FRAME_TIME * 3) {
      accumulator = TARGET_FRAME_TIME;
    }

    const emulationStart = perfNow();
    let emulatedFrames = 0;
    while (accumulator >= TARGET_FRAME_TIME) {
      if (rewindHeld && stepNativeRewind()) {
        accumulator -= TARGET_FRAME_TIME;
        continue;
      }
      const gate = online.gate;
      if (gate) {
        const pads = gate.next(heldNativePads());
        // 還在等朋友的按鍵：這一格先不跑，畫面停在原地。
        if (!pads) break;
        applyNativePads(pads);
      }
      runtime.nes.frame();
      gate?.done();
      emulatedFrames++;
      if (coreType === 'nes' && runtime.activeGamePresentation) runtime.activeGamePresentationFrame++;
      diagnostics?.afterFrame();

      const frameTime = coreType === 'gb' ? gbFrameTime(runtime.nes.getAudioBufferLen()) : TARGET_FRAME_TIME;
      drainWasmAudioToWorklet();
      captureNativeRewind();
      emulatedFrames += runFastForwardNativeFrames(coreType);

      accumulator -= frameTime * (gate?.pace ?? 1);
    }

    recordEmulation(emulationStart, emulatedFrames);

    const renderStart = perfNow();
    renderFrame();
    recordRender(renderStart);
    runtime.animationId = requestAnimationFrame(frameLoop);
  };

  runtime.animationId = requestAnimationFrame(frameLoop);
}
