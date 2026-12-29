import { describe, expect, it } from 'vitest';
import { createN64BenchmarkSession, resolveN64BenchmarkConfig } from '../src/n64/benchmark';
import type { N64PerformanceProfile } from '../src/n64/performance';
import type { N64TelemetryReport } from '../src/n64/telemetry';

const PROFILE: N64PerformanceProfile = { name: 'ios', width: 320, height: 240, mainLoopTimingMode: 0 };

function report(overrides: Partial<N64TelemetryReport> = {}): N64TelemetryReport {
  return {
    loopsPerSecond: 50,
    loops: 50,
    averageLoopMs: 20,
    longestLoopMs: 24,
    longLoops: 0,
    elapsedMs: 1000,
    recompiles: 0,
    rspMs: 100,
    dlistMs: 40,
    rdpMs: 10,
    presentMs: 50,
    audioMs: 20,
    coreResidualMs: 830,
    pictures: 25,
    leftOutPictures: 1,
    glCommands: 5000,
    audioCallbacks: 100,
    audioShortCallbacks: 3,
    audioGaps: 2,
    audioMaxCallbackGapMs: 18,
    audioBufferedMs: 43,
    emulatedViCount: 60,
    emulatedViPerSecond: 60,
    viRefreshRate: 60,
    emulationSpeed: 1,
    ...overrides,
  };
}

function summaryOf(session: ReturnType<typeof createN64BenchmarkSession>, last: N64TelemetryReport) {
  const event = session.record(last);
  if (event?.type !== 'complete') throw new Error('expected complete summary');
  return event.summary;
}

describe('N64 測速的網址參數', () => {
  it('平常玩：每台裝置都用自己建的核心，常跑的程式另外編譯', () => {
    expect(resolveN64BenchmarkConfig(PROFILE, '')).toEqual({
      enabled: false, runtime: 'fork', emuMode: 2, label: 'normal', warmupMs: 30_000, sampleMs: 60_000, nullVideo: false,
    });
  });

  it('不測速也能指定退回舊核心；其他參數只在測速時有效', () => {
    expect(resolveN64BenchmarkConfig(PROFILE, '?n64Runtime=npm').runtime).toBe('npm');
    expect(resolveN64BenchmarkConfig(PROFILE, '?n64EmuMode=1&n64NullVideo=1')).toMatchObject({ emuMode: 2, nullVideo: false });
    expect(resolveN64BenchmarkConfig(PROFILE, '?n64Benchmark=1&n64EmuMode=1')).toMatchObject({ emuMode: 1, label: 'ios/emu1' });
  });

  it('舊核心沒有「不畫畫面」這一招', () => {
    expect(resolveN64BenchmarkConfig(PROFILE, '?n64Benchmark=1&n64NullVideo=1'))
      .toMatchObject({ nullVideo: true, label: 'ios/emu2/null-video' });
    expect(resolveN64BenchmarkConfig(PROFILE, '?n64Benchmark=1&n64Runtime=npm&n64NullVideo=1'))
      .toMatchObject({ nullVideo: false, label: 'ios/emu2' });
  });
});

describe('N64 測速的統計', () => {
  it('暖機不算，之後依圈數加權平均', () => {
    const session = createN64BenchmarkSession('test', 2000, 2000);
    expect(session.record(report({ recompiles: 4 }))).toBeNull();
    expect(session.record(report({ recompiles: 3 }))).toEqual({ type: 'warmup-complete' });
    expect(session.record(report({ averageLoopMs: 20, loops: 50 }))).toBeNull();

    const summary = summaryOf(session, report({ averageLoopMs: 25, longestLoopMs: 40, longLoops: 2, recompiles: 1, loops: 40 }));
    expect(summary.loopsPerSecond).toBe(45);
    expect(summary.averageLoopMs).toBeCloseTo(22.22, 2);
    expect(summary).toMatchObject({
      longestLoopMs: 40, longLoops: 2, recompiles: 1, audioGaps: 4, audioShortCallbacks: 6, audioCallbacks: 200, audioMaxCallbackGapMs: 18,
      picturesPerSecond: 25, leftOutPictures: 2, glCommandsPerPicture: 200,
      emulatedViPerSecond: 60, emulationSpeed: 1,
    });
    expect(summary.averageRspMs).toBeCloseTo(2.22, 2);
    expect(summary.averageDlistMs).toBeCloseTo(0.89, 2);
    expect(summary.averageCoreMs).toBeCloseTo(18.44, 2);
    expect(session.record(report())).toBeNull();
  });

  it('有一段沒拿到核心的數字，就不給速度', () => {
    const session = createN64BenchmarkSession('test', 0, 2000);
    session.record(report({ emulatedViCount: 30 }));
    expect(summaryOf(session, report({
      emulatedViCount: null, emulatedViPerSecond: null, emulationSpeed: null,
    }))).toMatchObject({ emulatedViPerSecond: null, emulationSpeed: null });
  });

  it('歐洲版以每秒 50 個 VI 為全速', () => {
    const session = createN64BenchmarkSession('test', 0, 2000);
    session.record(report({ emulatedViCount: 40, viRefreshRate: 50 }));
    expect(summaryOf(session, report({ emulatedViCount: 50, viRefreshRate: 50 })))
      .toMatchObject({ emulatedViPerSecond: 45, emulationSpeed: 0.9 });
  });

  it('一張畫面都沒畫時不會除以零', () => {
    const session = createN64BenchmarkSession('test', 0, 1000);
    expect(summaryOf(session, report({ pictures: 0, glCommands: 0 })).glCommandsPerPicture).toBe(0);
  });
});
