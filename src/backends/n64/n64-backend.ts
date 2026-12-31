/**
 * N64（Mupen64Plus Web）後端：啟動、停止、效能遙測與診斷。
 */
import { showN64AudioDiagnostics } from '../../n64/audio-diagnostics-panel';
import { audioOutputDiagnosticsEnabled, createAudioOutputDiagnostics, type N64AudioOutputBridge } from '../../n64/audio-output-diagnostics';
import { createN64BenchmarkSession, type N64BenchmarkSession, resolveN64BenchmarkConfig } from '../../n64/benchmark';
import { createCompileAhead } from '../../n64/compile-ahead';
import { createFrameGate } from '../../n64/frame-gate';
import { type GlCallCounter, type GlCallCounts, glCallStatsEnabled, type GlCallSummary, installGlCallCounter, summarizeGlCalls } from '../../n64/gl-call-stats';
import { createPacer, type Pacer } from '../../n64/pacer';
import { createTurns } from '../../n64/turns';
import { type N64PerformanceProfile, selectN64PerformanceProfile } from '../../n64/performance';
import { getN64RuntimeAssetUrl, getN64RuntimeImportUrl, N64_REBUILT_ASSET_VERSION, shouldRetryN64WithNpm } from '../../n64/runtime-assets';
import { isCoreCrash, needsStableMode, readN64GameCode, rememberStableMode } from '../../n64/stable-mode';
import { createN64Telemetry, readN64RuntimeCounters } from '../../n64/telemetry';
import { hasN64RomMagic } from '../../rom-assets';
import { type EmulatorControls } from 'mupen64plus-web';
import { runtime } from '../../app/runtime';
import { configureN64AudioWorklet, resumeAudio } from '../../audio/audio-output';
import { closeAudio, prepareAudio, takeAudio } from '../../audio/early-audio';
import { stopSnes9xBackend } from '../emulatorjs/emulatorjs-backend';
import { stopFbNeoBackend } from '../fbneo/fbneo-backend';
import { prepareN64Folders } from '../../features/save-backup';
import { stopEmulation } from '../lifecycle';
import { activateN64Canvas, drawN64GraphicsError, followStageSize, getN64GraphicsCapability, lockN64RenderSize, restoreWasmCanvas, settleN64CanvasLayout } from './n64-canvas';
import { resetWasmCore } from '../native/native-core';
import { releaseAllN64Inputs } from '../../input/n64-keys';
import { placedMessage, placeN64Records } from '../../saves/preset-records';
import { hideRomSelector, showRomSelector } from '../../session/game-loader';
import { onGameStarted } from '../../session/game-session';
import { updateControllerLayout } from '../../ui/controller-layout';
import { showAppAlert, showToast } from '../../ui/dialogs';

type N64EmulatorControls = EmulatorControls & {
  resumeAudio?: () => Promise<void>;
  configureAudioWorklet?: (workletUrl: string) => Promise<boolean>;
  getAudioOutputDiagnostics?: () => N64AudioOutputBridge;
};

export let n64Controls: N64EmulatorControls | null = null;

/** 暫停中：主迴圈照樣排程，但不進核心。 */
let n64Gate = createFrameGate();

/** 新核心什麼時候跑下一個 VI；備用的舊核心自己等時間，不會來問。 */
let n64Pacer = createN64Pacer();

function createN64Pacer(): Pacer {
  return createPacer(() => readN64RuntimeCounters(globalThis.__n64WebCounters)?.viInterrupts ?? 0);
}

let stopFollowingStage: (() => void) | null = null;

/** 這一局結束的訊號。核心掛在網頁上的監聽都跟著它拿掉；少拿一個，整顆核心的記憶體就放不掉。 */
let session: AbortController | null = null;

let stopWatchingForCrash: (() => void) | null = null;

/** 核心當掉了，記憶體裡的東西不能信。 */
let n64Crashed = false;

let n64PerformanceProfile: N64PerformanceProfile = selectN64PerformanceProfile();

let n64BenchmarkSession: N64BenchmarkSession | null = null;

let removeN64BenchmarkDiagnostics: (() => void) | null = null;

let n64GlCallCounter: GlCallCounter | null = null;

let n64GlCallBaseline: GlCallCounts = {};

let n64LatestGlCalls: GlCallSummary | null = null;

/** 每次開始或停止都加一。還在啟動的那一次發現數字變了，就知道使用者已經離開或換了遊戲，不再往下做。 */
let latestStart = 0;


/**
 * 暫停與繼續都停在兩個畫面之間。
 * 核心自己的 pause() 會停在一個畫面的中間，剛好跑在動態編譯的程式裡時接不回來，會直接當掉。
 */
export function setN64Frozen(frozen: boolean): void {
  n64Gate.setFrozen(frozen);
  if (!frozen) n64Pacer.restart();
}


function describeN64Failure(reason: unknown): { message: string; stack?: string } {
  if (reason instanceof Error) {
    return { message: reason.message, stack: reason.stack };
  }
  if (typeof reason === 'string') return { message: reason };
  try {
    return { message: JSON.stringify(reason) };
  } catch {
    return { message: String(reason) };
  }
}


function postN64Diagnostic(type: string, reason: unknown, label: string): void {
  const diagnostic = {
    event: 'diagnostic',
    type,
    ...describeN64Failure(reason),
    label,
    rom: runtime.currentRomFilename,
    profile: n64PerformanceProfile.name,
    userAgent: navigator.userAgent,
    recordedAt: new Date().toISOString(),
  };
  console.error(`[N64 diagnostic] ${type}:`, reason);
  void fetch(`${import.meta.env.BASE_URL}__n64-benchmark`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(diagnostic),
    keepalive: true,
  }).catch(error => console.warn('[N64 diagnostic] upload failed:', error));
}


function installN64BenchmarkDiagnostics(canvas: HTMLCanvasElement, label: string): () => void {
  const onError = (event: ErrorEvent) => {
    postN64Diagnostic('window-error', event.error ?? event.message, label);
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    postN64Diagnostic('unhandled-rejection', event.reason, label);
  };
  const onContextLost = (event: Event) => {
    event.preventDefault();
    postN64Diagnostic('webgl-context-lost', 'WebGL context lost', label);
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);
  canvas.addEventListener('webglcontextlost', onContextLost);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
    canvas.removeEventListener('webglcontextlost', onContextLost);
  };
}


export let n64AudioOutputDiagnostics = createAudioOutputDiagnostics(audioOutputDiagnosticsEnabled(window.location.search));

let n64Telemetry = createN64Telemetry({
  readLeftOut: () => n64Pacer.leftOut,
  readPlayback: () => n64Controls?.getAudioOutputDiagnostics?.().playback ?? null,
  onReport: report => {
    if (n64GlCallCounter) {
      const glCalls = n64GlCallCounter.snapshot();
      n64LatestGlCalls = summarizeGlCalls(n64GlCallBaseline, glCalls, report.loops);
      n64GlCallBaseline = glCalls;
      console.info(
        `[N64 GL calls] ${n64LatestGlCalls.callsPerLoop.toFixed(1)} calls/loop, ` +
        `sync-like ${n64LatestGlCalls.syncLikeCallsPerLoop.toFixed(1)}/loop; top: ` +
        n64LatestGlCalls.top
          .map(entry => `${entry.name}${entry.syncLike ? '*' : ''} ${entry.perLoop.toFixed(1)}`)
          .join(', '),
      );
    }
    if (audioOutputDiagnosticsEnabled(window.location.search)) {
      // SDL 可能自己換掉音效裝置，所以每次報告都重新接上，不留用舊的計數。
      n64AudioOutputDiagnostics.attach(n64Controls?.getAudioOutputDiagnostics?.());
      const audioOutput = n64AudioOutputDiagnostics.snapshot();
      const deviceReport = {
        recordedAt: new Date().toISOString(), userAgent: navigator.userAgent,
        secureContext: window.isSecureContext, rom: runtime.currentRomFilename,
        config: resolveN64BenchmarkConfig(n64PerformanceProfile),
        rebuiltAssetVersion: N64_REBUILT_ASSET_VERSION,
        audioOutput, sourceAndRenderer: report,
        glCalls: n64LatestGlCalls,
      };
      showN64AudioDiagnostics(audioOutput, deviceReport);
      // 和測速結果一樣可以匯出；不必開測速。
      try {
        localStorage.setItem('n64AudioOutputDiagnostics', JSON.stringify(deviceReport));
      } catch { /* 無痕模式可能存不了。 */ }
      console.info('[N64 audio output]', audioOutput);
    }
    const perLoop = (total: number): string => (total / report.loops).toFixed(1);
    const speed = report.emulationSpeed === null
      ? 'speed unknown'
      : `${report.emulatedViPerSecond?.toFixed(1)} VI/s = ${(report.emulationSpeed * 100).toFixed(1)}% speed`;
    const { playback } = report;
    const sound = playback
      ? `sound broke off ${report.audioGaps} times (${playback.silentMs.toFixed(0)} ms), ` +
        `stretched ${playback.stretches}, skipped ${playback.skips}, at least ${playback.leastMs?.toFixed(0) ?? '?'} ms left`
      : `sound broke off ${report.audioGaps} times, short ${report.audioShortCallbacks}/${report.audioCallbacks} callbacks, ` +
        `buffered ${report.audioBufferedMs.toFixed(0)} ms, max callback gap ${report.audioMaxCallbackGapMs.toFixed(0)} ms`;
    console.info(
      `[N64 perf] ${speed}, ${report.loopsPerSecond.toFixed(1)} loops/s, ` +
      `loop avg/max ${report.averageLoopMs.toFixed(1)}/${report.longestLoopMs.toFixed(1)} ms, over 25 ms ${report.longLoops}, ` +
      `core/RSP/present/audio ${perLoop(report.coreResidualMs)}/${perLoop(report.rspMs)}/${perLoop(report.presentMs)}/${perLoop(report.audioMs)} ms, ` +
      `pictures ${(report.pictures * 1000 / report.elapsedMs).toFixed(1)}/s, left out ${report.leftOutPictures}, handed over ${n64Pacer.delay} refreshes later, ` +
      `WebGL commands ${(report.glCommands / Math.max(1, report.pictures)).toFixed(0)}/picture, recompiles ${report.recompiles}, ${sound}`,
    );

    const benchmarkEvent = n64BenchmarkSession?.record(report);
    if (benchmarkEvent?.type === 'warmup-complete') {
      console.info('[N64 benchmark] warmup complete; collecting steady-state data');
    } else if (benchmarkEvent?.type === 'complete') {
      const summary = benchmarkEvent.summary;
      const result = {
        ...summary,
        rom: runtime.currentRomFilename,
        profile: n64PerformanceProfile.name,
        userAgent: navigator.userAgent,
        recordedAt: new Date().toISOString(),
        audioOutput: n64AudioOutputDiagnostics.snapshot(),
        config: resolveN64BenchmarkConfig(n64PerformanceProfile),
        rebuiltAssetVersion: N64_REBUILT_ASSET_VERSION,
        glCalls: n64LatestGlCalls,
      };
      const emulatedSpeed = summary.emulationSpeed === null
        ? 'N/A'
        : `${summary.emulatedViPerSecond?.toFixed(1)} VI/s (${(summary.emulationSpeed * 100).toFixed(1)}%)`;
      console.info('[N64 benchmark result]', JSON.stringify(summary));
      localStorage.setItem('n64BenchmarkResult', JSON.stringify(result));
      void fetch(`${import.meta.env.BASE_URL}__n64-benchmark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(result),
      }).catch(error => console.warn('[N64 benchmark] result upload failed:', error));
      void showAppAlert(
        `N64 Benchmark 完成\n\n${summary.label}\n` +
        `Emulated: ${emulatedSpeed}\n` +
        `Loop avg/max: ${summary.averageLoopMs.toFixed(1)}/${summary.longestLoopMs.toFixed(1)} ms\n` +
        `Pictures: ${summary.picturesPerSecond.toFixed(1)}/s, left out ${summary.leftOutPictures}\n` +
        `Sound broke off: ${summary.audioGaps} times\n` +
        `Output diagnostics: ${result.audioOutput.status}\n` +
        `Output gap total/max (since attach): ${result.audioOutput.underflowMs ?? 'N/A'}/${result.audioOutput.longestGapMs ?? 'N/A'} ms\n` +
        `Loops over 25 ms: ${summary.longLoops}\nRecompiles: ${summary.recompiles}`,
        'N64 測試結果',
      );
    }
  },
});


/**
 * 核心當掉時整個畫面會停住不動：用穩定模式重開一次；穩定模式也當掉就回到選單並說明。
 * 遊戲內存檔不會不見：核心在每次存檔後半秒內就自己寫進瀏覽器，重開後讀的是那一份。
 */
function watchForCrash(romData: ArrayBuffer, forceNpmRuntime: boolean, stable: boolean): () => void {
  const onFailure = (reason: unknown) => {
    if (runtime.activeBackend !== 'mupen64' || !isCoreCrash(reason)) return;
    stop();
    n64Crashed = true;
    void (async () => {
      if (stable) {
        await showRomSelector();
        await showAppAlert('這款遊戲在這台裝置上會停住，沒辦法繼續。', 'N64 停住了');
        return;
      }
      console.warn('[N64] 核心停住了，改用穩定模式重開:', reason);
      rememberStableMode(readN64GameCode(romData));
      await startN64Game(romData, forceNpmRuntime, true);
      showToast('遊戲剛剛停住了，已改用穩定模式重新開始', true);
    })();
  };
  const onError = (event: ErrorEvent) => onFailure(event.error);
  const onUnhandledRejection = (event: PromiseRejectionEvent) => onFailure(event.reason);
  const stop = () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);
  return stop;
}


/** 開始之後這麼快又被收走，再重開也沒有用。 */
const LOST_TOO_SOON_MS = 15_000;


/**
 * 3D 畫面被瀏覽器收走（離開太久、記憶體不夠），核心就再也畫不出東西：重開一次。
 * 遊戲內存檔不會不見，理由同上。
 */
function watchForLostPicture(canvas: HTMLCanvasElement, romData: ArrayBuffer, forceNpmRuntime: boolean, signal: AbortSignal): void {
  const startedAt = performance.now();
  canvas.addEventListener('webglcontextlost', () => {
    console.warn('[N64] 瀏覽器收走了 3D 畫面');
    void (async () => {
      if (performance.now() - startedAt < LOST_TOO_SOON_MS) {
        await showRomSelector();
        await showAppAlert('這台裝置的記憶體不夠，請關掉一些分頁或重新整理網頁再試。', 'N64 停住了');
        return;
      }
      await startN64Game(romData, forceNpmRuntime);
      showToast('畫面被系統收走了，遊戲已重新開始', true);
    })();
  }, { signal });
}


export async function startN64Game(
  romData: ArrayBuffer,
  forceNpmRuntime = false,
  stable = needsStableMode(readN64GameCode(romData)),
): Promise<void> {
  if (!hasN64RomMagic(romData)) {
    throw new Error(`無效的 N64 ROM 資料: ${runtime.currentRomFilename}`);
  }

  if (!runtime.canvas) return;

  const start = ++latestStart, cancelled = () => start !== latestStart;
  prepareAudio(); // 重新開機也是從點擊來的；從大廳來的已經準備好了。
  stopEmulation();
  await shutDown();
  if (cancelled()) return;
  await stopSnes9xBackend();
  if (cancelled()) return;
  stopFbNeoBackend();
  resetWasmCore();
  let startupDiagnosticLabel: string | null = null;

  const graphicsCapability = getN64GraphicsCapability();
  if (!graphicsCapability.supported) {
    hideRomSelector();
    runtime.powerLed?.classList.remove('on');
    runtime.isRunning = false;
    runtime.currentN64RomData = null;
    drawN64GraphicsError(graphicsCapability.message);
    showToast('N64 圖形初始化失敗');
    console.warn(`[N64] ${graphicsCapability.message}`);
    return;
  }

  console.log(`[N64] WebGL2 renderer: ${graphicsCapability.renderer ?? 'unknown'}`);

  try {
    runtime.activeBackend = 'mupen64';
    n64AudioOutputDiagnostics.dispose();
    n64AudioOutputDiagnostics = createAudioOutputDiagnostics(audioOutputDiagnosticsEnabled(window.location.search));
    runtime.currentN64RomData = romData;
    n64PerformanceProfile = selectN64PerformanceProfile();
    const benchmarkConfig = resolveN64BenchmarkConfig(n64PerformanceProfile);
    const useRebuiltRuntime = benchmarkConfig.runtime === 'fork' && !forceNpmRuntime;
    if (benchmarkConfig.enabled) {
      benchmarkConfig.label += useRebuiltRuntime ? '/fork' : '/npm';
      startupDiagnosticLabel = benchmarkConfig.label;
    }
    n64BenchmarkSession = benchmarkConfig.enabled
      ? createN64BenchmarkSession(
        benchmarkConfig.label,
        benchmarkConfig.warmupMs,
        benchmarkConfig.sampleMs,
      )
      : null;
    console.log(
      `[N64] performance profile: ${n64PerformanceProfile.name} ` +
      `(${n64PerformanceProfile.width}x${n64PerformanceProfile.height})`,
    );
    if (benchmarkConfig.enabled) {
      console.info(
        `[N64 benchmark] ${benchmarkConfig.label}; ` +
        `${benchmarkConfig.warmupMs / 1000} seconds warmup + ` +
        `${benchmarkConfig.sampleMs / 1000} seconds sample`,
      );
    }

    // Mupen64Plus-web 內部 SDL/Emscripten 程式碼會尋找 id="canvas"。
    // 原本的 #screen 已建立 2D context，瀏覽器不允許同一張 canvas 再切成 WebGL，
    // 因此 N64 模式必須替換成全新的 WebGL canvas，否則會在 EGL 層得到 BAD_MATCH。
    const n64Canvas = activateN64Canvas(n64PerformanceProfile);
    const { signal } = session = new AbortController();
    if (glCallStatsEnabled(window.location.search) && typeof WebGL2RenderingContext !== 'undefined') {
      // Diagnostic only: wraps the shared prototype until stopN64Backend uninstalls it.
      n64GlCallCounter = installGlCallCounter(WebGL2RenderingContext.prototype);
      n64GlCallBaseline = n64GlCallCounter.snapshot();
    }
    if (benchmarkConfig.enabled) {
      removeN64BenchmarkDiagnostics = installN64BenchmarkDiagnostics(
        n64Canvas,
        benchmarkConfig.label,
      );
    }

    hideRomSelector();
    updateControllerLayout();
    await settleN64CanvasLayout(n64Canvas);
    if (cancelled()) return;
    runtime.powerLed?.classList.add('on');
    runtime.isRunning = true;

    const baseUrl = import.meta.env.BASE_URL;
    await prepareN64Folders();
    // 核心一開始就會讀存檔，所以要先放好；和下載核心同時做，不多花時間。
    const placing = placeN64Records(romData).catch(() => []);
    const runtimeModule: typeof import('mupen64plus-web') = useRebuiltRuntime
      ? await import(/* @vite-ignore */ getN64RuntimeImportUrl(document.baseURI, baseUrl))
      : await import('mupen64plus-web');
    const placed = await placing;
    if (cancelled()) return;
    const createMupen64PlusWeb = runtimeModule.default;
    const audioContext = takeAudio();
    // 平常由核心關；還沒用到就離開的時候，靠這裡。
    signal.addEventListener('abort', () => closeAudio(audioContext), { once: true });
    console.info(`[N64] runtime: ${useRebuiltRuntime ? 'rebuilt fork' : 'npm 1.5.7'}`);
    let n64CanvasReady = false;
    const windowSize = () => `${window.innerWidth}x${window.innerHeight}`, sizeAtStart = windowSize();
    const finalizeN64Canvas = () => {
      if (n64CanvasReady) return;
      n64CanvasReady = true;
      lockN64RenderSize(n64Canvas, n64PerformanceProfile);
      stopFollowingStage?.();
      stopFollowingStage = followStageSize(n64Canvas, windowSize() !== sizeAtStart);
      document.body.classList.remove('n64-initializing');
      resumeAudio();
    };
    const gate = n64Gate = createFrameGate(), pacer = n64Pacer = createN64Pacer(), turns = createTurns(signal, pacer.patience);
    const controls: N64EmulatorControls = await createMupen64PlusWeb({
      canvas: n64Canvas,
      romData,
      SDL2: { audioContext },
      preMainLoop: gate.mayRun,
      turn: (rate: number, held: boolean) => pacer.turn(rate, held, turns.overdue),
      turnEnded: pacer.turnEnded,
      nextTurn: turns.next,
      compileAhead: createCompileAhead(signal),
      leaveOutPicture: pacer.leaveOutPicture,
      holdPicture: pacer.holdPicture,
      beginStats: () => {
        finalizeN64Canvas();
        n64Telemetry.beginStats();
      },
      endStats: n64Telemetry.endStats,
      // 不畫畫面只供測速，看主機本身要多久。
      arguments: [
        '--gfx',
        benchmarkConfig.nullVideo
          ? 'dummy'
          : '/plugins/mupen64plus-video-rice-web-netplay-web.so',
      ],
      coreConfig: {
        // 2：常跑的程式另外編譯成 WebAssembly；在某台裝置上停住過的遊戲改用 1（見 n64/stable-mode.ts）。
        emuMode: stable && !benchmarkConfig.enabled ? 1 : benchmarkConfig.emuMode,
        mainLoopTimingMode: n64PerformanceProfile.mainLoopTimingMode,
      },
      netplayConfig: { player: 0 },
      stopped: signal,
      locateFile: (path: string, prefix: string) => {
        if (path.endsWith('.wasm') || path.endsWith('.data')) {
          return getN64RuntimeAssetUrl(baseUrl, path, useRebuiltRuntime);
        }
        return prefix + path;
      },
      setErrorStatus: (message: string) => {
        console.error('[N64/Mupen64Plus]', message);
        if (benchmarkConfig.enabled) {
          postN64Diagnostic('mupen-error-status', message, benchmarkConfig.label);
        }
      },
    });

    await settleN64CanvasLayout(n64Canvas);
    if (cancelled()) return;
    n64Controls = controls;
    if (!benchmarkConfig.enabled) {
      stopWatchingForCrash = watchForCrash(romData, forceNpmRuntime, stable || benchmarkConfig.emuMode === 1);
      watchForLostPicture(n64Canvas, romData, forceNpmRuntime, signal);
    }
    configureN64AudioWorklet();
    console.log(`[N64] Mupen64Plus-web backend ready for ${runtime.currentRomFilename}`);
    resumeAudio();
    lockN64RenderSize(n64Canvas, n64PerformanceProfile);
    void controls.start().catch((error) => {
      console.error('[N64] Mupen64Plus start failed:', error);
      if (benchmarkConfig.enabled) {
        postN64Diagnostic('mupen-start-failure', error, benchmarkConfig.label);
      }
      showToast('N64 啟動失敗');
    });
    onGameStarted();
    if (placed.length) showToast(placedMessage(placed), true);
  } catch (error) {
    if (cancelled()) return;
    console.error('[N64] Mupen64Plus backend failed:', error);
    if (startupDiagnosticLabel) {
      postN64Diagnostic('backend-startup-failure', error, startupDiagnosticLabel);
    }
    await shutDown();
    if (cancelled()) return;
    if (shouldRetryN64WithNpm(navigator.userAgent, forceNpmRuntime)) {
      console.warn('[N64] rebuilt runtime failed; retrying npm 1.5.7 runtime');
      showToast('N64 相容模式重試中');
      await startN64Game(romData, true);
      return;
    }
    await showRomSelector();
    await showAppAlert('N64 模擬器啟動失敗，請查看主控台錯誤');
  }
}


export async function stopN64Backend(): Promise<void> {
  latestStart++;
  await shutDown();
}


async function shutDown(): Promise<void> {
  releaseAllN64Inputs();
  document.getElementById('n64-audio-diagnostics')?.remove();
  n64Telemetry.reset();
  n64AudioOutputDiagnostics.dispose();
  n64BenchmarkSession = null;
  removeN64BenchmarkDiagnostics?.();
  removeN64BenchmarkDiagnostics = null;
  if (n64Controls) {
    if (!n64Crashed) await n64Gate.park();
    try {
      // 當掉的核心可能停在存檔寫到一半的地方，再倒一次會蓋掉瀏覽器裡完整的那一份。
      if (!n64Crashed) await n64Controls.forceDumpSaveFiles?.();
    } catch (error) {
      console.warn('[N64] 儲存 Mupen64Plus 存檔時發生問題:', error);
    }

    try {
      n64Controls.stop();
    } catch (error) {
      console.warn('[N64] 停止 Mupen64Plus 時發生問題:', error);
    }
    n64Controls = null;
  }
  n64Crashed = false;
  session?.abort();
  session = null;
  stopWatchingForCrash?.();
  stopWatchingForCrash = null;
  stopFollowingStage?.();
  stopFollowingStage = null;
  globalThis.__n64WebCounters = undefined;
  n64GlCallCounter?.uninstall();
  n64GlCallCounter = null;
  n64GlCallBaseline = {};
  n64LatestGlCalls = null;
  runtime.currentN64RomData = null;

  restoreWasmCanvas();
  if (runtime.activeBackend === 'mupen64') {
    runtime.activeBackend = 'wasm';
  }
}
