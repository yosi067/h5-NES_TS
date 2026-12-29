import type { N64PerformanceProfile } from './performance';
import type { N64TelemetryReport } from './telemetry';

/** 1：只解譯。2：常跑的程式另外編譯成 WebAssembly（快很多）。 */
export type N64EmuMode = 1 | 2;

export interface N64BenchmarkConfig {
  enabled: boolean;
  /** `npm` 是備用的舊核心（mupen64plus-web 1.5.7）。 */
  runtime: 'npm' | 'fork';
  emuMode: N64EmuMode;
  label: string;
  warmupMs: number;
  sampleMs: number;
  /** 完全不畫，只量主機本身要多久。 */
  nullVideo: boolean;
}

/** 測速期間的平均；時間都是每一圈平均幾毫秒。 */
export interface N64BenchmarkSummary {
  label: string;
  elapsedMs: number;
  loopsPerSecond: number;
  averageLoopMs: number;
  longestLoopMs: number;
  longLoops: number;
  recompiles: number;
  averageCoreMs: number;
  averageRspMs: number;
  averageDlistMs: number;
  averageRdpMs: number;
  averagePresentMs: number;
  averageAudioMs: number;
  picturesPerSecond: number;
  leftOutPictures: number;
  glCommandsPerPicture: number;
  audioCallbacks: number;
  audioShortCallbacks: number;
  audioGaps: number;
  audioMaxCallbackGapMs: number;
  /** null：有一段時間核心沒有給數字。 */
  emulatedViPerSecond: number | null;
  emulationSpeed: number | null;
}

export type N64BenchmarkEvent =
  | { type: 'warmup-complete' }
  | { type: 'complete'; summary: N64BenchmarkSummary };

export interface N64BenchmarkSession {
  record(report: N64TelemetryReport): N64BenchmarkEvent | null;
}

/**
 * 網址參數：`n64Runtime=npm` 退回舊核心，平常也有效；其餘只在 `n64Benchmark=1` 時有效
 * （`n64EmuMode=1|2`、`n64NullVideo=1`）。
 */
export function resolveN64BenchmarkConfig(
  profile: N64PerformanceProfile,
  search = window.location.search,
): N64BenchmarkConfig {
  const params = new URLSearchParams(search);
  const enabled = params.get('n64Benchmark') === '1';
  const runtime = params.get('n64Runtime') === 'npm' ? 'npm' : 'fork';
  const emuMode = enabled && params.get('n64EmuMode') === '1' ? 1 : 2;
  const nullVideo = enabled && runtime === 'fork' && params.get('n64NullVideo') === '1';
  return {
    enabled,
    runtime,
    emuMode,
    label: enabled ? [profile.name, `emu${emuMode}`, ...(nullVideo ? ['null-video'] : [])].join('/') : 'normal',
    warmupMs: 30_000,
    sampleMs: 60_000,
    nullVideo,
  };
}

const SUMMED = [
  'loops', 'elapsedMs', 'longLoops', 'recompiles', 'coreResidualMs', 'rspMs', 'dlistMs', 'rdpMs', 'presentMs', 'audioMs',
  'pictures', 'leftOutPictures', 'glCommands', 'audioCallbacks', 'audioShortCallbacks', 'audioGaps',
] as const;

export function createN64BenchmarkSession(
  label: string,
  warmupMs = 30_000,
  sampleMs = 60_000,
): N64BenchmarkSession {
  const sum = Object.fromEntries(SUMMED.map((key) => [key, 0])) as Record<typeof SUMMED[number], number>;
  let warmupElapsedMs = 0;
  let totalLoopMs = 0;
  let longestLoopMs = 0;
  let audioMaxCallbackGapMs = 0;
  let countersComplete = true;
  let emulatedViCount = 0;
  let viRefreshRate: number | null = null;
  let complete = false;

  return {
    record(report) {
      if (complete) return null;

      if (warmupElapsedMs < warmupMs) {
        warmupElapsedMs += report.elapsedMs;
        return warmupElapsedMs >= warmupMs ? { type: 'warmup-complete' } : null;
      }

      for (const key of SUMMED) sum[key] += report[key];
      totalLoopMs += report.averageLoopMs * report.loops;
      longestLoopMs = Math.max(longestLoopMs, report.longestLoopMs);
      audioMaxCallbackGapMs = Math.max(audioMaxCallbackGapMs, report.audioMaxCallbackGapMs);
      if (report.emulatedViCount === null) {
        countersComplete = false;
      } else {
        emulatedViCount += report.emulatedViCount;
        viRefreshRate = report.viRefreshRate ?? viRefreshRate;
      }

      if (sum.elapsedMs < sampleMs) return null;
      complete = true;
      const perLoop = (total: number): number => (sum.loops === 0 ? 0 : total / sum.loops);
      const emulatedViPerSecond = countersComplete ? emulatedViCount * 1000 / sum.elapsedMs : null;
      return {
        type: 'complete',
        summary: {
          label,
          elapsedMs: sum.elapsedMs,
          loopsPerSecond: sum.loops * 1000 / sum.elapsedMs,
          averageLoopMs: perLoop(totalLoopMs),
          longestLoopMs,
          longLoops: sum.longLoops,
          recompiles: sum.recompiles,
          averageCoreMs: perLoop(sum.coreResidualMs),
          averageRspMs: perLoop(sum.rspMs),
          averageDlistMs: perLoop(sum.dlistMs),
          averageRdpMs: perLoop(sum.rdpMs),
          averagePresentMs: perLoop(sum.presentMs),
          averageAudioMs: perLoop(sum.audioMs),
          picturesPerSecond: sum.pictures * 1000 / sum.elapsedMs,
          leftOutPictures: sum.leftOutPictures,
          glCommandsPerPicture: sum.pictures === 0 ? 0 : sum.glCommands / sum.pictures,
          audioCallbacks: sum.audioCallbacks,
          audioShortCallbacks: sum.audioShortCallbacks,
          audioGaps: sum.audioGaps,
          audioMaxCallbackGapMs,
          emulatedViPerSecond,
          emulationSpeed: emulatedViPerSecond === null || viRefreshRate === null
            ? null
            : emulatedViPerSecond / viRefreshRate,
        },
      };
    },
  };
}
