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
  blow(): void { const c = ready(); if (c) noise(c, c.currentTime, 0.75, 750, 0.5, 0.32); },
  coin(): void { const c = ready(); if (c) for (const d of [0, 0.16]) { tone(c, c.currentTime + d, 0.12, 2300, 2280, 0.07, 'triangle'); tone(c, c.currentTime + d + 0.05, 0.22, 3400, 3380, 0.05); } },
  /** 販賣機推出飲料的馬達聲。 */
  motor(): void { const c = ready(); if (c) { tone(c, c.currentTime, 0.5, 74, 66, 0.12, 'sawtooth'); noise(c, c.currentTime, 0.45, 420, 1, 0.05); } },
  drop(): void { const c = ready(); if (c) { const t = c.currentTime; noise(c, t, 0.12, 320, 0.8, 0.5); tone(c, t, 0.2, 130, 54, 0.42, 'triangle'); noise(c, t + 0.13, 0.06, 900, 1.4, 0.16); } },
  flap(): void { const c = ready(); if (c) noise(c, c.currentTime, 0.09, 620, 1.2, 0.16); },
  open(): void { const c = ready(); if (c) { const t = c.currentTime; noise(c, t, 0.05, 2800, 1.6, 0.34); noise(c, t + 0.05, 0.5, 6200, 0.5, 0.09, 'highpass'); } },
  drink(): void { const c = ready(); if (c) for (let i = 0; i < 4; i++) tone(c, c.currentTime + i * 0.27, 0.15, 190 + i * 14, 330 + i * 18, 0.13); },
  put(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.05, 1300, 1.6, 0.16); tone(c, c.currentTime, 0.09, 240, 150, 0.1, 'triangle'); } },
  chair(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.7, 260, 0.9, 0.12); tone(c, c.currentTime, 0.1, 92, 80, 0.08, 'triangle'); } },
  lamp(): void { const c = ready(); if (c) { noise(c, c.currentTime, 0.02, 2700, 3, 0.24); tone(c, c.currentTime + 0.02, 0.07, 1250, 1180, 0.03, 'square'); } },
  switch(): void { const c = ready(); if (c) noise(c, c.currentTime, 0.035, 2100, 3, 0.22); },
};
