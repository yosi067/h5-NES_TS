/** 收藏室的小音效：全部即時合成，不需音檔；跟隨模擬器的靜音設定。 */
import { audioMuted } from '../audio/audio-output';

let context: AudioContext | null = null;

function ready(): AudioContext | null {
  if (audioMuted) return null;
  try {
    context ??= new AudioContext();
    if (context.state === 'suspended') void context.resume();
    return context;
  } catch {
    return null;
  }
}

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
  switch(): void { const c = ready(); if (c) noise(c, c.currentTime, 0.035, 2100, 3, 0.22); },
};
