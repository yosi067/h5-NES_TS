/** 收藏室的小音效：全部即時合成，不需音檔；跟隨模擬器的靜音設定。 */
import { audioMuted } from '../audio/audio-output';

let context: AudioContext | null = null;

/** 收藏室共用的音訊環境；音樂與音效都用這一個。 */
export function roomAudio(): AudioContext | null {
  try {
    context ??= new AudioContext();
    if (context.state !== 'running') void context.resume();
    return context;
  } catch {
    return null;
  }
}

function ready(): AudioContext | null { return audioMuted ? null : roomAudio(); }

function noise(ctx: AudioContext, at: number, seconds: number, frequency: number, q: number, volume: number, type: BiquadFilterType = 'bandpass'): void {
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = frequency;
  filter.Q.value = q;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(volume, at);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
  source.connect(filter).connect(gain).connect(ctx.destination);
  source.start(at);
}

function tone(ctx: AudioContext, at: number, seconds: number, from: number, to: number, volume: number, type: OscillatorType = 'sine'): void {
  const oscillator = ctx.createOscillator();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, at);
  oscillator.frequency.exponentialRampToValueAtTime(to, at + seconds);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(volume, at);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
  oscillator.connect(gain).connect(ctx.destination);
  oscillator.start(at);
  oscillator.stop(at + seconds);
}

/** 氣流聲：同一段雜訊分頻，音量照時間點起伏，並且帶一點不穩定的抖動。 */
function air(ctx: AudioContext, seconds: number, volume: Array<[at: number, level: number]>, bands: Array<[from: number, to: number, q: number, level: number]>): void {
  const rate = ctx.sampleRate, data = new Float32Array(Math.ceil(rate * seconds));
  let slow = 0;
  for (let i = 0; i < data.length; i++) {
    slow += (Math.random() * 2 - 1 - slow) * 0.0016;
    data[i] = (Math.random() * 2 - 1) * (1 + slow * 9);
  }
  const buffer = ctx.createBuffer(1, data.length, rate);
  buffer.copyToChannel(data, 0);
  const source = ctx.createBufferSource(), gain = ctx.createGain(), t = ctx.currentTime;
  source.buffer = buffer;
  gain.gain.setValueAtTime(0, t);
  for (const [at, level] of volume) gain.gain.linearRampToValueAtTime(level, t + at * seconds);
  gain.connect(ctx.destination);
  for (const [from, to, q, level] of bands) {
    const band = ctx.createBiquadFilter(), part = ctx.createGain();
    band.type = 'bandpass';
    band.Q.value = q;
    band.frequency.setValueAtTime(from, t);
    band.frequency.linearRampToValueAtTime(to, t + seconds);
    part.gain.value = level;
    source.connect(band).connect(part).connect(gain);
  }
  source.start(t);
}

export const sfx = {
  hover(): void { const c = ready(); if (c) noise(c, c.currentTime, 0.03, 3200, 3, 0.02); },
  pick(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.07, 1500, 1.6, 0.12); tone(c, c.currentTime, 0.06, 420, 260, 0.05, 'triangle'); } },
  insert(): void {
    const c = ready();
    if (!c) return;
    const t = c.currentTime;
    noise(c, t, 0.09, 900, 1.2, 0.2);
    noise(c, t + 0.09, 0.05, 2400, 2.4, 0.3);
    tone(c, t + 0.09, 0.12, 170, 70, 0.3, 'triangle');
  },
  eject(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.06, 1900, 2, 0.24); tone(c, c.currentTime, 0.09, 110, 210, 0.16, 'triangle'); } },
  power(): void {
    const c = ready();
    if (!c) return;
    const t = c.currentTime;
    noise(c, t, 0.03, 3000, 2, 0.25);
    tone(c, t + 0.03, 0.5, 58, 42, 0.32);
    noise(c, t + 0.04, 0.55, 5200, 0.6, 0.05, 'highpass');
  },
  off(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.03, 2600, 2, 0.2); tone(c, c.currentTime, 0.22, 900, 60, 0.06); } },
  /** 吸一口氣：鼻音似的細風聲，越吸越尖。 */
  inhale(seconds = 0.38): void {
    const c = ready();
    if (c) air(c, seconds, [[0, 0], [0.75, 0.13], [1, 0]], [[1500, 2600, 0.9, 1], [3800, 5200, 0.8, 0.5]]);
  },
  /** 呼——：嘴唇的氣音、悶悶的低頻，加上氣流掠過插卡口的嗡鳴。 */
  blow(seconds = 0.95, force = 1): void {
    const c = ready();
    if (c) air(c, seconds, [[0, 0], [0.07, 0.42 * force], [0.3, 0.3 * force], [0.55, 0.35 * force], [0.8, 0.24 * force], [1, 0]], [[230, 170, 0.7, 1.5], [900, 1250, 0.6, 0.9], [2700, 2300, 0.8, 0.42], [430, 520, 9, 1.1]]);
  },
  /** 把卡帶在手心敲一下。 */
  tap(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.035, 1900, 1.4, 0.2); tone(c, c.currentTime, 0.07, 260, 120, 0.2, 'triangle'); } },
  coin(): void { const c = ready(); if (c) for (const d of [0, 0.16]) { tone(c, c.currentTime + d, 0.12, 2300, 2280, 0.07, 'triangle'); tone(c, c.currentTime + d + 0.05, 0.22, 3400, 3380, 0.05); } },
  /** 販賣機推出飲料的馬達聲。 */
  motor(): void { const c = ready(); if (c) { tone(c, c.currentTime, 0.5, 74, 66, 0.12, 'sawtooth'); noise(c, c.currentTime, 0.45, 420, 1, 0.05); } },
  drop(): void { const c = ready(); if (c) { const t = c.currentTime; noise(c, t, 0.12, 320, 0.8, 0.5); tone(c, t, 0.2, 130, 54, 0.42, 'triangle'); noise(c, t + 0.13, 0.06, 900, 1.4, 0.16); } },
  flap(): void { const c = ready(); if (c) noise(c, c.currentTime, 0.09, 620, 1.2, 0.16); },
  open(): void { const c = ready(); if (c) { const t = c.currentTime; noise(c, t, 0.05, 2800, 1.6, 0.34); noise(c, t + 0.05, 0.5, 6200, 0.5, 0.09, 'highpass'); } },
  drink(): void { const c = ready(); if (c) for (let i = 0; i < 4; i++) tone(c, c.currentTime + i * 0.27, 0.15, 190 + i * 14, 330 + i * 18, 0.13); },
  /** 扭蛋機的旋鈕：棘輪喀啦一聲。 */
  ratchet(): void { const c = ready(); if (c) { const t = c.currentTime; for (const d of [0, 0.045, 0.09]) noise(c, t + d, 0.025, 1700 - d * 6000, 3, 0.2); tone(c, t, 0.12, 150, 95, 0.12, 'triangle'); } },
  /** 蛋掉進取物口，彈兩下。 */
  capsule(): void { const c = ready(); if (c) { const t = c.currentTime; for (const [d, v] of [[0, 0.3], [0.17, 0.16], [0.31, 0.08]]) { noise(c, t + d, 0.05, 1250, 1.2, v); tone(c, t + d, 0.07, 620, 430, v * 0.5, 'triangle'); } } },
  /** 打開扭蛋。 */
  reveal(): void { const c = ready(); if (c) { const t = c.currentTime; noise(c, t, 0.05, 2300, 1.6, 0.3); [784, 988, 1175, 1568].forEach((f, i) => tone(c, t + 0.06 + i * 0.07, 0.34, f, f, 0.07, 'triangle')); } },
  /** 喵一聲：音高先上後下，經過像嘴型張合的濾波。 */
  meow(pitch = 1): void {
    const c = ready();
    if (!c) return;
    const t = c.currentTime, length = 0.52;
    const voice = c.createOscillator(), mouth = c.createBiquadFilter(), gain = c.createGain();
    voice.type = 'sawtooth';
    for (const [at, hz] of [[0, 520], [0.12, 760], [0.3, 690], [length, 430]]) voice.frequency.linearRampToValueAtTime(hz * pitch, t + at);
    voice.frequency.setValueAtTime(520 * pitch, t);
    mouth.type = 'bandpass';
    mouth.Q.value = 2.2;
    mouth.frequency.setValueAtTime(900, t);
    mouth.frequency.linearRampToValueAtTime(2100, t + 0.18);
    mouth.frequency.linearRampToValueAtTime(1000, t + length);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.22, t + 0.08);
    gain.gain.linearRampToValueAtTime(0.17, t + 0.32);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    voice.connect(mouth).connect(gain).connect(c.destination);
    voice.start(t);
    voice.stop(t + length);
  },
  /** 呼嚕聲：一吸一吐的低沉顫音。 */
  purr(): void { const c = ready(); if (c) for (let i = 0; i < 44; i++) { const d = i * 0.042, swell = Math.abs(Math.sin(d / 1.85 * Math.PI * 2)); noise(c, c.currentTime + d, 0.055, 260, 0.9, 0.25 + swell * 0.7, 'lowpass'); } },
  put(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.05, 1300, 1.6, 0.16); tone(c, c.currentTime, 0.09, 240, 150, 0.1, 'triangle'); } },
  chair(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.7, 260, 0.9, 0.12); tone(c, c.currentTime, 0.1, 92, 80, 0.08, 'triangle'); } },
  lamp(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.02, 2700, 3, 0.24); tone(c, c.currentTime + 0.02, 0.07, 1250, 1180, 0.03, 'square'); } },
  switch(): void { const c = ready(); if (c) noise(c, c.currentTime, 0.035, 2100, 3, 0.22); },
  /** 電視的轉台旋鈕：喀一聲，接著一小段沒有訊號的沙沙聲。 */
  channel(): void { const c = ready(); if (c) { const t = c.currentTime; noise(c, t, 0.028, 1500, 2.2, 0.32); tone(c, t, 0.05, 210, 120, 0.14, 'triangle'); noise(c, t + 0.03, 0.26, 4600, 0.5, 0.055, 'highpass'); } },
  /** 拍立得：快門，接著相紙送出來。 */
  photo(): void { const c = ready(); if (c) { const t = c.currentTime; noise(c, t, 0.03, 3000, 2, 0.3); noise(c, t + 0.07, 0.04, 1800, 2, 0.24); tone(c, t + 0.16, 0.42, 92, 118, 0.07, 'sawtooth'); noise(c, t + 0.16, 0.42, 900, 0.8, 0.05); } },
  /** 圖釘按進軟木板。 */
  pin(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.03, 700, 1.2, 0.3); tone(c, c.currentTime, 0.05, 190, 110, 0.18, 'triangle'); } },
  /** 一疊卡帶滑過層板。 */
  shuffle(seconds = 1): void { const c = ready(); if (c) for (let i = 0; i < 13; i++) { const d = i / 13 * seconds + Math.random() * 0.05; noise(c, c.currentTime + d, 0.045, 1200 + Math.random() * 1100, 1.8, 0.07 + Math.random() * 0.06); } },
};
