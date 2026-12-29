import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

type WorkletProcessor = {
  port: { onmessage?: (event: { data: unknown }) => void; postMessage: (data: unknown) => void };
  process(inputs: unknown[], outputs: Float32Array[][]): boolean;
};

function createProcessor(reports: any[] = [], rate = 48000): WorkletProcessor {
  let ProcessorClass: new () => WorkletProcessor;
  class AudioWorkletProcessorMock {
    port: WorkletProcessor['port'] = { postMessage: data => reports.push(data) };
  }
  const source = readFileSync(resolve(process.cwd(), 'public/n64-audio-worklet.js'), 'utf8');
  vm.runInNewContext(source, {
    AudioWorkletProcessor: AudioWorkletProcessorMock,
    Float32Array,
    sampleRate: rate,
    registerProcessor: (_name: string, implementation: new () => WorkletProcessor) => {
      ProcessorClass = implementation;
    },
  });
  return new ProcessorClass!();
}

function output(processor: WorkletProcessor, frames: number): Float32Array[][] {
  const outputs = [[new Float32Array(frames), new Float32Array(frames)]];
  processor.process([], outputs);
  return outputs;
}

function postSamples(processor: WorkletProcessor, frames: number, value: number): void {
  const samples = new Float32Array(frames * 2);
  samples.fill(value);
  processor.port.onmessage?.({ data: { type: 'samples', samples } });
}

/** 第一塊樣本，外加開始播放前多等的那 512 格。 */
function startPlaying(processor: WorkletProcessor, frames: number, value: number): void {
  postSamples(processor, frames, value);
  output(processor, 512);
}

describe('N64 audio worklet', () => {
  it('acknowledges lifecycle only on render and heartbeats independently of diagnostics at current rate', () => {
    const reports: any[] = [];
    const p = createProcessor(reports, 44100);
    p.port.onmessage?.({ data: { type: 'lifecycle', generation: 7 } });
    expect(reports).toEqual([]);
    output(p, 128);
    expect(reports).toEqual([{ type: 'n64-audio-heartbeat', generation: 7, sampleRate: 44100 }]);
    p.port.onmessage?.({ data: { type: 'diagnostics', enabled: true } });
    output(p, 44100);
    expect(reports[1]).toMatchObject({ type: 'n64-audio-heartbeat', generation: 7 });
    expect(reports[2]).toMatchObject({ type: 'n64-audio-output', sequence: 1, renderedFrames: 44100, sampleRate: 44100 });
  });
  it('excludes app pause intent without muting or changing PCM', () => {
    const reports: any[] = [];
    const p = createProcessor(reports);
    p.port.onmessage?.({ data: { type: 'diagnostics', enabled: true } });
    p.port.onmessage?.({ data: { type: 'diagnostics-state', running: false, muted: false } });
    startPlaying(p, 1024, 0.5);
    expect(output(p, 1024)[0][0][500]).toBe(0.5);
    output(p, 48000 - 1536);
    expect(reports[0]).toMatchObject({ pausedFrames: 48000, underflowFrames: 0 });
    p.port.onmessage?.({ data: { type: 'diagnostics-state', running: true, muted: false } });
    output(p, 48000);
    expect(reports[1]).toMatchObject({ underflowFrames: 48000, underflowEvents: 1 });
  });
  it('is silent diagnostically by default and preserves identical PCM when enabled', () => {
    const reports: any[] = [];
    const normal = createProcessor(reports);
    const diagnosed = createProcessor();
    diagnosed.port.onmessage?.({ data: { type: 'diagnostics', enabled: true } });
    for (const p of [normal, diagnosed]) postSamples(p, 1024, 0.5);
    expect(output(diagnosed, 50000)).toEqual(output(normal, 50000));
    expect(reports).toEqual([]);
  });

  it('counts missing source frames despite decay and preserves gaps across report boundaries', () => {
    const reports: any[] = [];
    const p = createProcessor(reports);
    p.port.onmessage?.({ data: { type: 'diagnostics', enabled: true } });
    startPlaying(p, 1024, 0.5);
    for (let i = 0; i < 746; i++) output(p, 128);
    expect(reports).toHaveLength(2);
    expect(reports[1]).toMatchObject({ sampleRate: 48000, mode: 'audio-worklet',
      renderedFrames: 96000, primingFrames: 512, underflowFrames: 94464, underflowEvents: 1,
      longestGapFrames: 94464, queueMinFrames: 0, queueMaxFrames: 1024 });
    postSamples(p, 64, 1);
    output(p, 128);
    output(p, 47872);
    expect(reports[2].underflowEvents).toBe(2);
    expect(reports[2].longestGapFrames).toBe(94464 + 128); // 再開始前多等的時間也算斷音
  });

  it('excludes initial priming, pause, mute, clear and subsequent re-priming', () => {
    const reports: any[] = [];
    const p = createProcessor(reports, 44100);
    p.port.onmessage?.({ data: { type: 'diagnostics', enabled: true } });
    output(p, 44100 - 512);
    startPlaying(p, 1024, 1);
    output(p, 1024);
    for (const message of [
      { type: 'state', running: false, muted: false },
      { type: 'state', running: true, muted: true },
      { type: 'state', running: true, muted: false },
      { type: 'clear' },
    ]) {
      p.port.onmessage?.({ data: message });
      output(p, 44100);
    }
    expect(reports.at(-1)).toMatchObject({ sampleRate: 44100, underflowFrames: 0,
      underflowEvents: 0, steadyFrames: 1024, excludedFrames: 220500,
      pausedFrames: 44100, mutedFrames: 44100, primingFrames: 132300, clearEvents: 3 });
  });

  it('counts only high-water steady drops, including partially consumed chunks', () => {
    const reports: any[] = [];
    const p = createProcessor(reports);
    p.port.onmessage?.({ data: { type: 'diagnostics', enabled: true } });
    postSamples(p, 4096, 1);
    postSamples(p, 4096, 1); // pre-prime drop excluded
    output(p, 128); // enough at once: starts without waiting
    postSamples(p, 4096, 1); // drops remaining 3968
    output(p, 47872);
    expect(reports[0]).toMatchObject({ droppedFrames: 3968, dropEvents: 1 });
    p.port.onmessage?.({ data: { type: 'diagnostics', enabled: false } });
    output(p, 96000);
    expect(reports).toHaveLength(1);
  });

  it('never posts per quantum or in response to state/sample messages', () => {
    const reports: any[] = [];
    const p = createProcessor(reports);
    p.port.onmessage?.({ data: { type: 'diagnostics', enabled: true } });
    for (let i = 0; i < 374; i++) output(p, 128);
    expect(reports).toHaveLength(0);
    output(p, 128);
    expect(reports).toHaveLength(1);
    p.port.onmessage?.({ data: { type: 'diagnostics', enabled: true } });
    postSamples(p, 1024, 1);
    expect(reports).toHaveLength(1);
  });
  it('第一塊到了以後多等 512 格才開始放，下一塊晚一點到也不會斷', () => {
    const processor = createProcessor();
    postSamples(processor, 1024, 0.5);
    expect(output(processor, 512)[0][0].every((sample) => sample === 0)).toBe(true);
    expect(output(processor, 512)[0][0].every((sample) => sample === 0.5)).toBe(true);
    // 第二塊這時才到：離第一塊已經 1024 格，要是沒有多等就斷了。
    postSamples(processor, 1024, 0.5);
    expect(output(processor, 1536)[0][0].every((sample) => sample === 0.5)).toBe(true);
  });
  it('斷了一塊以上，再開始時也先多等 512 格', () => {
    const processor = createProcessor();
    startPlaying(processor, 1024, 0.5);
    output(processor, 1024 + 2048);
    postSamples(processor, 1024, 1);
    const [[left]] = output(processor, 1024);
    expect(left.slice(0, 512).every((sample) => sample < 0.01)).toBe(true);
    expect(left[700]).toBe(1);
  });
  it('網頁卡住 100 毫秒後，晚到的聲音只留最近的，聲音不會從此比畫面慢', () => {
    const reports: any[] = [];
    const processor = createProcessor(reports);
    processor.port.onmessage?.({ data: { type: 'diagnostics', enabled: true } });
    startPlaying(processor, 1024, 0.1);
    output(processor, 1024 + 4800);
    for (const value of [0.2, 0.3, 0.4, 0.5, 0.6]) postSamples(processor, 1024, value);
    // 前兩塊丟掉，從第三塊馬上接著放（開頭 64 格淡入）。
    const [[left]] = output(processor, 3072);
    expect([left[64], left[1023], left[1024], left[2048], left[3071]].map((sample) => +sample.toFixed(3))).toEqual([0.4, 0.4, 0.5, 0.6, 0.6]);
    output(processor, 48000);
    expect(reports.at(-1)).toMatchObject({ droppedFrames: 2048, dropEvents: 2 });
  });
  it('resumes a drained queue without waiting for another priming window', () => {
    const processor = createProcessor();
    processor.port.onmessage?.({ data: { type: 'state', running: true, muted: false } });
    startPlaying(processor, 1024, 0.5);
    output(processor, 1024);

    output(processor, 64);
    postSamples(processor, 128, 1);
    const resumed = output(processor, 128);

    expect(resumed[0][0][0]).toBeGreaterThan(0.2);
    expect(resumed[0][0][80]).toBeGreaterThan(0.9);
    expect(resumed[0][1][80]).toBeGreaterThan(0.9);
  });

  it('smoothly recovers after a valid prefix is followed by a source gap', () => {
    const processor = createProcessor();
    processor.port.onmessage?.({ data: { type: 'state', running: true, muted: false } });
    startPlaying(processor, 1024, 0.5);
    output(processor, 1024);

    postSamples(processor, 128, 0.25);
    const gapStart = output(processor, 192);
    postSamples(processor, 128, 1);
    const resumed = output(processor, 128);

    expect(gapStart[0][0][127]).toBeCloseTo(0.25, 2);
    expect(gapStart[0][0][191]).toBeGreaterThan(0.1);
    expect(resumed[0][0][0]).toBeGreaterThan(0.1);
    expect(resumed[0][0][80]).toBeGreaterThan(0.9);
  });
});
