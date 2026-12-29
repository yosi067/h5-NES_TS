import { describe, expect, it, vi } from 'vitest';
import { createN64Telemetry, readN64RuntimeCounters, type N64AudioPlayback, type N64LoopStats, type N64RuntimeCounters } from '../src/n64/telemetry';

/** 核心交出來的一圈；沒寫的都是 0。 */
function loop(stats: Partial<N64LoopStats>): number[] {
  const order: (keyof N64LoopStats)[] = [
    'recompiles', 'rspMs', 'dlistMs', 'rdpMs', 'presentMs', 'audioMs', 'pictures', 'glCommands',
    'audioCallbacks', 'audioShortCallbacks', 'audioGaps', 'audioMaxCallbackGapMs', 'audioBufferedMs',
  ];
  return order.map((key) => stats[key] ?? 0);
}

describe('N64 runtime telemetry', () => {
  it('reports loop times, pictures and the audio counters since the last report', () => {
    let time = 0;
    let leftOut = 7;
    const onReport = vi.fn();
    const telemetry = createN64Telemetry({ now: () => time, reportIntervalMs: 100, readLeftOut: () => leftOut, onReport });
    telemetry.reset();

    for (let index = 0; index < 5; index++) {
      telemetry.beginStats();
      time += index === 4 ? 30 : 20;
      telemetry.endStats(...loop({
        recompiles: index === 2 ? 3 : 0, rspMs: 4, dlistMs: 2, rdpMs: 1, presentMs: 3, audioMs: 1,
        pictures: index % 2, glCommands: 100,
        audioCallbacks: (index + 1) * 10, audioShortCallbacks: (index + 1) * 2, audioGaps: index, audioMaxCallbackGapMs: 10 + index * 5,
        audioBufferedMs: 40 + index,
      }));
    }

    expect(onReport).toHaveBeenCalledOnce();
    expect(onReport.mock.calls[0][0]).toMatchObject({
      loops: 5, loopsPerSecond: 5000 / 110, averageLoopMs: 22, longestLoopMs: 30, longLoops: 1,
      recompiles: 3, rspMs: 20, dlistMs: 10, rdpMs: 5, presentMs: 15, audioMs: 5, coreResidualMs: 70,
      pictures: 2, glCommands: 500, leftOutPictures: 7,
      audioCallbacks: 50, audioShortCallbacks: 10, audioGaps: 4, audioMaxCallbackGapMs: 30,
      audioBufferedMs: 44,
    });

    leftOut = 9;
    telemetry.beginStats();
    time += 100;
    telemetry.endStats(...loop({ audioCallbacks: 60, audioShortCallbacks: 11, audioGaps: 4 }));
    expect(onReport.mock.calls[1][0]).toMatchObject({ leftOutPictures: 2, pictures: 0, audioCallbacks: 10, audioShortCallbacks: 1, audioGaps: 0 });
  });

  it('keeps counting when the audio device was reset and starts from zero', () => {
    let time = 0;
    const onReport = vi.fn();
    const telemetry = createN64Telemetry({ now: () => time, reportIntervalMs: 60, onReport });

    for (const [audioGaps, audioCallbacks] of [[3, 8], [5, 16], [1, 2]]) {
      telemetry.beginStats();
      time += 20;
      telemetry.endStats(...loop({ audioGaps, audioCallbacks }));
    }

    expect(onReport.mock.calls[0][0]).toMatchObject({ audioGaps: 6, audioCallbacks: 18 });
  });

  it('takes what was really heard from the player when there is one', () => {
    let time = 0;
    let playback: N64AudioPlayback | null = { breaks: 2, silentMs: 50, stretches: 5, skips: 1, leastMs: 20 };
    const onReport = vi.fn();
    const telemetry = createN64Telemetry({ now: () => time, reportIntervalMs: 20, readPlayback: () => playback, onReport });
    const report = () => {
      telemetry.beginStats();
      time += 20;
      telemetry.endStats(...loop({ audioGaps: 9 }));
      return onReport.mock.lastCall![0];
    };
    expect(report()).toMatchObject({ audioGaps: 2, playback: { breaks: 2, stretches: 5 } });
    playback = { breaks: 3, silentMs: 80, stretches: 9, skips: 1, leastMs: 11 };
    expect(report()).toMatchObject({ audioGaps: 1, playback: { breaks: 1, silentMs: 30, stretches: 4, skips: 0, leastMs: 11 } });
    playback = { breaks: 1, silentMs: 5, stretches: 0, skips: 0, leastMs: 30 }; // 換了一個播放端
    expect(report()).toMatchObject({ audioGaps: 1, playback: { breaks: 1, silentMs: 5 } });
    playback = null;
    expect(report()).toMatchObject({ audioGaps: 0, playback: null });
  });

  it('accepts the old core, which only reports the first numbers', () => {
    let time = 0;
    const onReport = vi.fn();
    const telemetry = createN64Telemetry({ now: () => time, reportIntervalMs: 20, onReport });
    telemetry.beginStats();
    time += 20;
    telemetry.endStats(2);
    expect(onReport.mock.calls[0][0]).toMatchObject({ recompiles: 2, pictures: 0, audioGaps: 0, leftOutPictures: 0 });
  });

  it('measures the VIs the console really ran, not the main-loop iterations', () => {
    let time = 0;
    let counters: N64RuntimeCounters | null = { viInterrupts: 100, viRefreshRate: 60 };
    const onReport = vi.fn();
    const telemetry = createN64Telemetry({
      now: () => time,
      reportIntervalMs: 1000,
      readCounters: () => counters,
      onReport,
    });

    // 25 loops in one second while the core emulated 45 VIs (75% speed).
    for (let index = 0; index < 25; index++) {
      telemetry.beginStats();
      time += 40;
      if (index === 24) counters = { viInterrupts: 145, viRefreshRate: 60 };
      telemetry.endStats(0);
    }

    expect(onReport.mock.calls[0][0]).toMatchObject({
      loopsPerSecond: 25,
      emulatedViCount: 45,
      emulatedViPerSecond: 45,
      viRefreshRate: 60,
      emulationSpeed: 0.75,
    });
  });

  it('reports unknown counters as null for npm runtimes and runtime replacements', () => {
    let time = 0;
    let counters: N64RuntimeCounters | null = null;
    const onReport = vi.fn();
    const telemetry = createN64Telemetry({
      now: () => time,
      reportIntervalMs: 20,
      readCounters: () => counters,
      onReport,
    });
    const runLoop = () => {
      telemetry.beginStats();
      time += 20;
      telemetry.endStats(0);
    };

    runLoop();
    expect(onReport.mock.calls[0][0]).toMatchObject({ emulatedViPerSecond: null, emulationSpeed: null });

    counters = { viInterrupts: 500, viRefreshRate: 60 };
    runLoop();
    expect(onReport.mock.calls[1][0].emulatedViCount).toBeNull();

    counters = { viInterrupts: 3, viRefreshRate: 60 };
    runLoop();
    expect(onReport.mock.calls[2][0].emulatedViCount).toBeNull();

    counters = { viInterrupts: 4, viRefreshRate: 60 };
    runLoop();
    expect(onReport.mock.calls[3][0].emulatedViCount).toBe(1);
  });

  it('re-samples the counter baseline after reset', () => {
    let time = 0;
    let counters: N64RuntimeCounters = { viInterrupts: 1000, viRefreshRate: 60 };
    const onReport = vi.fn();
    const telemetry = createN64Telemetry({
      now: () => time,
      reportIntervalMs: 1000,
      readCounters: () => counters,
      onReport,
    });

    telemetry.beginStats();
    telemetry.reset();
    counters = { ...counters, viInterrupts: 10 };
    telemetry.beginStats();
    time += 1000;
    counters = { ...counters, viInterrupts: 70 };
    telemetry.endStats(0);

    expect(onReport.mock.calls[0][0].emulatedViPerSecond).toBe(60);
  });
});

describe('N64 runtime counter parsing', () => {
  it('accepts only complete counters of this core version', () => {
    expect(readN64RuntimeCounters(undefined)).toBeNull();
    expect(readN64RuntimeCounters({ version: 1, viInterrupts: 1, viRefreshRate: 60 })).toBeNull();
    expect(readN64RuntimeCounters({ version: 2, viInterrupts: '1', viRefreshRate: 60 })).toBeNull();
    expect(readN64RuntimeCounters({ version: 2, viInterrupts: 7, viRefreshRate: 50 })).toEqual({ viInterrupts: 7, viRefreshRate: 50 });
  });
});
