import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

type Processor = {
  port: { onmessage: (event: { data: unknown }) => void };
  process(inputs: unknown[], outputs: Float32Array[][]): boolean;
};

const source = readFileSync(resolve(process.cwd(), 'public/n64-audio-worklet.js'), 'utf8');
const QUANTUM = 128;
const RATE = 32006; // 《時之笛》的取樣率

/** 一個播放端，外加照時間送聲音、拿聲音的假瀏覽器。時間單位是毫秒。 */
function player({ outputRate = 48000, batch = 1, rate = RATE } = {}) {
  const messages: any[] = [];
  let Implementation!: new () => Processor;
  vm.runInNewContext(source, {
    AudioWorkletProcessor: class { port = { postMessage: (data: unknown) => messages.push(structuredClone(data)) }; },
    Float32Array, sampleRate: outputRate,
    registerProcessor: (_name: string, implementation: new () => Processor) => { Implementation = implementation; },
  });
  const processor = new Implementation();
  const send = (data: unknown) => processor.port.onmessage({ data });
  const render = (quanta = 1) => {
    const left = new Float32Array(quanta * QUANTUM), right = new Float32Array(quanta * QUANTUM);
    for (let index = 0; index < quanta; index++) {
      const outputs = [[new Float32Array(QUANTUM), new Float32Array(QUANTUM)]];
      processor.process([], outputs);
      left.set(outputs[0][0], index * QUANTUM);
      right.set(outputs[0][1], index * QUANTUM);
    }
    return { left, right };
  };

  let frame = 0;
  /** 一個 VI 的聲音：左聲道 500 Hz，右聲道同一個音的一半大。核心記憶體裡右聲道在前。 */
  const piece = (frames: number) => {
    const samples = new Int16Array(frames * 2);
    for (let index = 0; index < frames; index++, frame++) {
      const value = 16000 * Math.sin(2 * Math.PI * 500 * frame / rate);
      samples[2 * index] = Math.round(value / 2);
      samples[2 * index + 1] = Math.round(value);
    }
    return samples;
  };
  const push = (frames = Math.round(rate / 60)) => send({ type: 'samples', samples: piece(frames), rate, gain: 0.5, swapped: true });

  let time = 0, due = 0, taken = 0;
  /**
   * 跑一段時間：每 1/60 秒送一段，瀏覽器每次拿 batch 塊。
   * stalled(時間)：網頁卡住，送不出來，之後一次補上。paused：主機停著，沒有聲音，之後也不會補。
   */
  const run = (seconds: number, options: { stalled?: (time: number) => boolean; paused?: boolean; speed?: number } = {}) => {
    const { stalled = () => false, paused = false, speed = 1 } = options;
    const left: Float32Array[] = [], end = time + seconds * 1000;
    for (; time < end; time++) {
      if (paused) due = time + 1;
      while (!stalled(time) && due <= time) { push(); due += 1000 / 60 / speed; }
      while (taken * batch * QUANTUM * 1000 / outputRate <= time) { left.push(render(batch).left); taken++; }
    }
    const all = new Float32Array(left.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of left) { all.set(part, at); at += part.length; }
    return all;
  };
  send({ type: 'lifecycle', generation: 1, batch: batch * QUANTUM / outputRate });
  /** 再正常跑一秒，拿最後一次的回報。 */
  const playback = () => { run(1.1); return messages.filter((m) => m.type === 'n64-audio-heartbeat').at(-1).playback; };
  return { send, render, push, run, messages, playback, rate, outputRate };
}

const loudest = (samples: Float32Array) => samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0);

/** 每 10 毫秒的音量，找最小聲的一段；聲音斷掉就會接近 0。 */
function quietest(samples: Float32Array, outputRate = 48000): number {
  let least = Infinity;
  const size = outputRate / 100;
  for (let at = 0; at + size <= samples.length; at += size) least = Math.min(least, loudest(samples.subarray(at, at + size)));
  return least;
}

/** 相鄰兩點最大的落差。純音很平滑，接壞的地方會突然跳一下。 */
const roughest = (samples: Float32Array) => samples.reduce((most, value, index) => index ? Math.max(most, Math.abs(value - samples[index - 1])) : 0, 0);

/** 每次拿一塊的電腦，和一次拿 30 塊（80 毫秒）的 Android 手機。 */
const DEVICES = [['每次拿 3 毫秒的裝置', 1], ['每次拿 80 毫秒的裝置', 30]] as const;
const LOUD = 16000 / 32768 * 0.5;
const SMOOTH = LOUD * 2 * Math.PI * 500 / 48000;

describe('N64 播放端', () => {
  it('真的播放之後才回報，每播放一秒報一次', () => {
    const { send, render, messages } = player({ outputRate: 44100 });
    messages.length = 0;
    send({ type: 'lifecycle', generation: 7, batch: 0.01 });
    expect(messages).toEqual([]);
    render();
    expect(messages).toEqual([{
      type: 'n64-audio-heartbeat', generation: 7, sampleRate: 44100,
      playback: { breaks: 0, silentMs: 0, stretches: 0, skips: 0, leastMs: null },
    }]);
    render(344);
    expect(messages).toHaveLength(1);
    render();
    expect(messages).toHaveLength(2);
  });

  it.each(DEVICES)('%s：平常不斷、不重放、不跳過', (_name, batch) => {
    const { run, playback } = player({ batch });
    run(1);
    const sound = run(10);
    expect(quietest(sound)).toBeGreaterThan(LOUD * 0.95);
    expect(loudest(sound)).toBeLessThan(LOUD * 1.01);
    expect(roughest(sound)).toBeLessThan(SMOOTH * 1.05);
    expect(playback()).toMatchObject({ breaks: 0, stretches: 0, skips: 0 });
  });

  it('照取樣率換算，音高正確，左右聲道不顛倒', () => {
    for (const [rate, outputRate] of [[32006, 48000], [22050, 44100], [48000, 44100]]) {
      const { run, render, push } = player({ rate, outputRate });
      const sound = run(4).subarray(outputRate * 2);
      let crossings = 0;
      for (let index = 1; index < sound.length; index++) if (sound[index - 1] < 0 && sound[index] >= 0) crossings++;
      expect(crossings / (sound.length / outputRate) / 500).toBeCloseTo(1, 2);
      push();
      const { left, right } = render(2);
      expect(loudest(left) / loudest(right)).toBeCloseTo(2, 1);
    }
  });

  it.each(DEVICES)('%s：網頁偶爾卡 60 毫秒，聲音不斷', (_name, batch) => {
    const { run, playback } = player({ batch });
    run(1);
    const sound = run(20, { stalled: (time) => time % 3000 > 2940 });
    expect(quietest(sound)).toBeGreaterThan(LOUD * 0.7);
    expect(roughest(sound)).toBeLessThan(SMOOTH * 1.6); // 接起來的地方也沒有爆音
    expect(playback()).toMatchObject({ breaks: 0 });
  });

  // 開場時什麼都是第一次做，最容易慢一下。
  it.each(DEVICES)('%s：剛開始的幾秒多留一點，卡 40 毫秒也不必重放', (_name, batch) => {
    const { run, playback } = player({ batch });
    run(4, { stalled: (time) => time > 1000 && time % 1000 < 40 });
    expect(playback()).toMatchObject({ breaks: 0, stretches: 0 });
  });

  it.each(DEVICES)('%s：卡 300 毫秒會斷一次，之後恢復正常，而且聲音不會從此比畫面慢', (_name, batch) => {
    const { run, send, messages, playback } = player({ batch });
    run(3, { stalled: (time) => time > 2000 && time < 2300 });
    expect(playback().breaks).toBe(1);
    run(6);
    send({ type: 'diagnostics', enabled: true });
    const sound = run(3);
    expect(quietest(sound)).toBeGreaterThan(LOUD * 0.95);
    const { queueMaxFrames } = messages.filter((m) => m.type === 'n64-audio-output').at(-1);
    expect(queueMaxFrames / 48).toBeLessThan(batch * QUANTUM / 48 + 100);
  });

  it('遊戲一直慢 5%，聲音照樣接得上；一直快 5%，也不會越積越多', () => {
    const slow = player();
    slow.run(2);
    expect(quietest(slow.run(10, { speed: 0.95 }))).toBeGreaterThan(LOUD * 0.7);
    expect(slow.playback()).toMatchObject({ breaks: 0, skips: 0 });

    const fast = player();
    fast.run(2);
    fast.send({ type: 'diagnostics', enabled: true });
    expect(quietest(fast.run(10, { speed: 1.05 }))).toBeGreaterThan(LOUD * 0.7);
    expect(fast.messages.filter((m) => m.type === 'n64-audio-output').at(-1).queueMaxFrames / 48).toBeLessThan(250);
    expect(fast.playback()).toMatchObject({ breaks: 0, stretches: 0 });
  });

  it('遊戲暫停後安靜下來；繼續時重新開始，不算斷音', () => {
    const { run, playback } = player();
    run(2);
    const quiet = run(5, { paused: true });
    expect(loudest(quiet.subarray(quiet.length / 2))).toBe(0);
    expect(roughest(quiet)).toBeLessThan(SMOOTH * 1.6); // 淡出，不是一刀切斷
    run(0.5);
    expect(quietest(run(2))).toBeGreaterThan(LOUD * 0.95);
    expect(playback().breaks).toBe(0);
  });

  it('換取樣率時丟掉舊的，從新的開始', () => {
    const { send, run, render } = player();
    run(1);
    send({ type: 'samples', samples: new Int16Array(2 * 2205).fill(8192), rate: 22050, gain: 1, swapped: false });
    const { left } = render(20);
    expect(left[2000]).toBeCloseTo(0.25, 3);
  });

  it('還不能播放時一直送來也沒關係，開始後從最新的接著放', () => {
    const { push, render, send, messages } = player();
    for (let index = 0; index < 600; index++) push(); // 十秒，遠超過存得下的量
    send({ type: 'diagnostics', enabled: true });
    push();
    push();
    push();
    push();
    expect(quietest(render(20).left.subarray(480))).toBeGreaterThan(LOUD * 0.9);
    render(400);
    expect(messages.find((m) => m.type === 'n64-audio-output').queueMaxFrames / 48).toBeLessThan(100);
  });

  it('clear 丟掉還沒放的；暫停或靜音時不收', () => {
    const { push, render, send } = player();
    for (const message of [{ type: 'clear' }, { type: 'state', running: false, muted: false }]) {
      for (let index = 0; index < 6; index++) push();
      send(message);
      expect(loudest(render(20).left)).toBe(0);
    }
    for (let index = 0; index < 6; index++) push();
    expect(loudest(render(20).left)).toBe(0);
    send({ type: 'state', running: true, muted: false });
    for (let index = 0; index < 6; index++) push();
    expect(loudest(render(4).left)).toBeGreaterThan(LOUD * 0.9);
  });

  it('詳細統計：開始前、暫停、靜音不算；斷音、重放、跳過都算，每秒報一次', () => {
    const { send, run, messages } = player();
    const reports = () => messages.filter((m) => m.type === 'n64-audio-output');
    run(1);
    expect(reports()).toHaveLength(0);
    send({ type: 'diagnostics', enabled: true });
    run(3);
    expect(reports()).toHaveLength(3);
    expect(reports()[2]).toMatchObject({ sequence: 3, sampleRate: 48000, underflowEvents: 0, underflowFrames: 0, pausedFrames: 0, stretchEvents: 0, dropEvents: 0 });
    run(2, { stalled: (time) => time > 4500 && time < 5200 });
    const broken = reports().at(-1);
    expect(broken).toMatchObject({ underflowEvents: 1 });
    expect(broken.longestGapFrames / 48).toBeGreaterThan(550);
    expect(broken.longestGapFrames / 48).toBeLessThan(700);
    expect(broken.stretchEvents).toBeGreaterThan(0);
    send({ type: 'diagnostics-state', running: false, muted: false });
    run(3, { stalled: () => true });
    expect(reports().at(-1).underflowEvents).toBe(1);
    expect(reports().at(-1).pausedFrames).toBeGreaterThan(48000);
    send({ type: 'diagnostics', enabled: false });
    messages.length = 0;
    run(2);
    expect(reports()).toHaveLength(0);
  });
});
