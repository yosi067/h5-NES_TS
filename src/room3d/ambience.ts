/**
 * 環境音：窗外的雨和車、販賣機的壓縮機、電視的嗡聲。全部即時合成，不需音檔。
 * 走近哪個東西就聽得到它，左右也跟著方位；進遊戲或離開房間就安靜下來。
 */
import * as THREE from 'three';
import { audioMuted } from '../audio/audio-output';
import { breathe } from './models';
import { roomAudio } from './sfx';
import type { Weather } from './skyline';

type Voice = 'rain' | 'street' | 'wind' | 'fridge' | 'tube';
/** 聲音從哪裡來、離多遠時剩一半、最大聲多少。 */
const PLACES: Record<Voice, { at: THREE.Vector3; reach: number; level: number }> = {
  rain: { at: new THREE.Vector3(-5.75, 1.9, -0.2), reach: 4.2, level: 0.38 },
  street: { at: new THREE.Vector3(-5.75, 1.2, 0.6), reach: 4.5, level: 0.2 },
  wind: { at: new THREE.Vector3(-5.75, 2.4, -0.4), reach: 4, level: 0.12 },
  fridge: { at: new THREE.Vector3(5.3, 0.6, 1.1), reach: 1.5, level: 0.13 },
  tube: { at: new THREE.Vector3(-2.85, 1.2, -3.44), reach: 1.1, level: 0.03 },
};
const VOICES = Object.keys(PLACES) as Voice[];

interface Channel { gain: GainNode; pan: StereoPannerNode | null }
type Sound = [buffer: AudioBuffer, target: AudioNode, level: number, type: BiquadFilterType, frequency: number, q?: number, rate?: number];
interface Rig { context: BaseAudioContext; master: GainNode; channels: Record<Voice, Channel>; loops: AudioScheduledSourceNode[]; fridge: GainNode; raining: boolean }

const between = (low: number, high: number) => low + Math.random() * (high - low);
const blank = (context: BaseAudioContext, seconds: number) => context.createBuffer(1, Math.ceil(context.sampleRate * seconds), context.sampleRate);

function whiteNoise(context: BaseAudioContext): AudioBuffer {
  const buffer = blank(context, 5), data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

/** 雨點打在玻璃上：幾百個很短、高低不同的水滴聲。分很多次算，畫面不會頓。 */
async function rainDrops(context: BaseAudioContext): Promise<AudioBuffer> {
  const { sampleRate } = context, buffer = blank(context, 7), data = buffer.getChannelData(0);
  for (let n = 0; n < 620; n++) {
    if (n % 25 === 0) await breathe();
    const start = Math.floor(Math.random() * (data.length - 2600)), pitch = between(700, 3400) / sampleRate * Math.PI * 2, loud = Math.random() ** 3, fall = between(260, 900) * sampleRate / 48000;
    for (let i = 0; i < 2400; i++) data[start + i] += Math.sin(i * pitch * (1 + i / 9000)) * Math.exp(-i / fall) * loud * 0.5;
  }
  return buffer;
}

export class Ambience {
  private rig: Rig | null = null;
  /** 算好的波形；玩完遊戲回來再開始時接著用。 */
  private noise: AudioBuffer | null = null;
  private drops: Promise<AudioBuffer> | null = null;
  private weather: Weather = 'clear';
  private level = 0.5;
  private held = true;
  private hidden = false;
  private nextUpdate = 0;
  /** 下一輛車什麼時候經過、壓縮機什麼時候換成開或關（音訊時鐘的秒數）。 */
  private nextCar = 0;
  private nextCycle = 0;
  private running = false;
  private readonly side = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();

  constructor(private readonly open: () => BaseAudioContext | null = roomAudio) {}

  set volume(value: number) { this.level = Math.min(1, Math.max(0, value)); this.nextUpdate = 0; this.wake(); }
  get volume(): number { return this.level; }

  setWeather(weather: Weather): void { this.weather = weather; this.nextUpdate = 0; }

  /** 進房間前先把波形算好。 */
  prepare(): void {
    const context = this.level > 0 && !audioMuted ? this.open() : null;
    if (context) this.noise ??= whiteNoise(context);
  }

  /** 遊戲進行中或離開房間時停下來。 */
  hold(on: boolean): void {
    if (this.held === on) return;
    this.held = on;
    if (on) this.stop(0.6); else this.wake();
  }

  background(hidden: boolean): void {
    this.hidden = hidden;
    if (hidden) this.stop(0.05); else this.wake();
  }

  /** 瀏覽器要等使用者先點過畫面才能出聲。 */
  unlock(): void { this.wake(); }

  private get wanted(): boolean { return !this.held && !this.hidden && this.level > 0 && !audioMuted; }

  private wake(): void {
    if (!this.wanted || this.rig) return;
    const context = this.open();
    if (context) this.build(context);
  }

  /** @param now 毫秒；聲音不必每一幀都算 */
  update(now: number, camera: THREE.Camera): void {
    if (this.rig && !this.wanted) { this.stop(0.3); return; }
    if (!this.rig || now < this.nextUpdate) return;
    this.nextUpdate = now + 120;
    if (this.weather === 'rain' && !this.rig.raining) void this.patter(this.rig);
    const { context, master, channels } = this.rig, t = context.currentTime;
    master.gain.setTargetAtTime(this.level ** 1.5 * 2.4, t, 0.25);
    this.side.setFromMatrixColumn(camera.matrixWorld, 0);
    for (const voice of VOICES) {
      const { at, reach, level } = PLACES[voice], { gain, pan } = channels[voice];
      this.offset.copy(at).sub(camera.position);
      const far = this.offset.length(), on = voice === 'rain' ? this.weather === 'rain' : voice === 'wind' ? this.weather === 'snow' : true;
      // 下雪的街道特別安靜。
      const hush = voice === 'street' && this.weather === 'snow' ? 0.45 : 1;
      gain.gain.setTargetAtTime(on ? level * hush * reach * reach / (reach * reach + far * far) : 0, t, 0.35);
      pan?.pan.setTargetAtTime(THREE.MathUtils.clamp(this.offset.dot(this.side) / Math.max(far, 0.5), -1, 1) * 0.7, t, 0.35);
    }
    if (t > this.nextCar) { this.pass(t); this.nextCar = t + between(7, 19); }
    if (t > this.nextCycle) {
      // 壓縮機轉一陣子、停一陣子。
      this.running = !this.running;
      this.rig.fridge.gain.setTargetAtTime(this.running ? 1 : 0.12, t, this.running ? 0.5 : 0.9);
      this.nextCycle = t + (this.running ? between(26, 44) : between(14, 26));
    }
  }

  private build(context: BaseAudioContext): void {
    const noise = this.noise ??= whiteNoise(context);
    const master = context.createGain(), loops: AudioScheduledSourceNode[] = [];
    master.gain.value = 0;
    master.connect(context.destination);
    const channels = Object.fromEntries(VOICES.map((voice): [Voice, Channel] => {
      const gain = context.createGain(), pan = context.createStereoPanner?.() ?? null;
      gain.gain.value = 0;
      if (pan) gain.connect(pan).connect(master); else gain.connect(master);
      return [voice, { gain, pan }];
    })) as Record<Voice, Channel>;
    const fridge = context.createGain(), rig: Rig = { context, master, channels, loops, fridge, raining: false };
    const loop = (...sound: Sound) => this.loop(rig, ...sound);
    const hum = (target: AudioNode, type: OscillatorType, frequency: number, level: number) => {
      const oscillator = context.createOscillator(), gain = context.createGain();
      oscillator.type = type; oscillator.frequency.value = frequency; gain.gain.value = level;
      oscillator.connect(gain).connect(target);
      oscillator.start();
      loops.push(oscillator);
      return oscillator;
    };
    const drift = (target: AudioParam, seconds: number, depth: number) => {
      const lfo = context.createOscillator(), gain = context.createGain();
      lfo.frequency.value = 1 / seconds; gain.gain.value = depth;
      lfo.connect(gain).connect(target);
      lfo.start();
      loops.push(lfo);
    };
    loop(noise, channels.rain.gain, 0.42, 'lowpass', 950);
    loop(noise, channels.rain.gain, 0.14, 'bandpass', 2700, 0.4, 0.93);
    drift(loop(noise, channels.street.gain, 1.5, 'lowpass', 150, 0.4, 0.8).gain.gain, 23, 0.4);
    const wind = loop(noise, channels.wind.gain, 1.7, 'bandpass', 320, 1.4, 0.7);
    drift(wind.filter.frequency, 13, 110);
    drift(wind.gain.gain, 8.5, 0.7);
    fridge.gain.value = 0.12;
    fridge.connect(channels.fridge.gain);
    hum(fridge, 'sine', 100, 0.55); hum(fridge, 'triangle', 50, 0.4); hum(fridge, 'sine', 201.4, 0.12);
    loop(noise, fridge, 0.22, 'bandpass', 420, 0.7, 0.9);
    hum(channels.tube.gain, 'sawtooth', 60, 0.2);
    loop(noise, channels.tube.gain, 0.12, 'highpass', 5200);
    this.rig = rig;
    this.running = false;
    this.nextCar = context.currentTime + between(3, 8);
    this.nextCycle = context.currentTime + between(1, 5);
    this.nextUpdate = 0;
  }

  private loop({ context, loops }: Rig, buffer: AudioBuffer, target: AudioNode, level: number, type: BiquadFilterType, frequency: number, q = 0.5, rate = 1): { filter: BiquadFilterNode; gain: GainNode } {
    const source = context.createBufferSource(), filter = context.createBiquadFilter(), gain = context.createGain();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = rate;
    filter.type = type; filter.frequency.value = frequency; filter.Q.value = q;
    gain.gain.value = level;
    source.connect(filter).connect(gain).connect(target);
    source.start(0, Math.random() * buffer.duration);
    loops.push(source);
    return { filter, gain };
  }

  /** 開始下雨才加上雨滴聲。 */
  private async patter(rig: Rig): Promise<void> {
    rig.raining = true;
    const drops = await (this.drops ??= rainDrops(rig.context));
    if (this.rig === rig) this.loop(rig, drops, rig.channels.rain.gain, 0.8, 'bandpass', 1900, 0.35);
  }

  /** 一輛車從樓下開過去；下雨天多一層輪胎壓過積水的聲音。 */
  private pass(at: number): void {
    const { context, channels } = this.rig!, { noise } = this, seconds = between(4.5, 7.5), near = Math.random() ** 1.6, way = Math.random() < 0.5 ? -1 : 1;
    const layers: Array<[type: BiquadFilterType, from: number, peak: number, level: number]> = [['lowpass', 170, 430, 0.9 + near * 1.6]];
    if (this.weather === 'rain') layers.push(['bandpass', 1100, 2000, 0.16 + near * 0.3]);
    for (const [type, from, peak, level] of layers) {
      const source = context.createBufferSource(), filter = context.createBiquadFilter(), gain = context.createGain(), pan = context.createStereoPanner?.();
      source.buffer = noise;
      source.loop = true;
      filter.type = type;
      filter.frequency.setValueAtTime(from, at);
      filter.frequency.linearRampToValueAtTime(peak, at + seconds * 0.46);
      filter.frequency.linearRampToValueAtTime(from * 0.8, at + seconds);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(level * 0.3, at + seconds * 0.26);
      gain.gain.linearRampToValueAtTime(level, at + seconds * 0.47);
      gain.gain.linearRampToValueAtTime(level * 0.26, at + seconds * 0.72);
      gain.gain.linearRampToValueAtTime(0.0001, at + seconds);
      source.connect(filter).connect(gain);
      if (pan) { pan.pan.setValueAtTime(-0.8 * way, at); pan.pan.linearRampToValueAtTime(0.8 * way, at + seconds); gain.connect(pan).connect(channels.street.gain); } else gain.connect(channels.street.gain);
      source.start(at, Math.random() * 4);
      source.stop(at + seconds);
    }
  }

  private stop(fade: number): void {
    const { rig } = this;
    if (!rig) return;
    this.rig = null;
    const { context, master, loops } = rig, now = context.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(0, now, fade / 3);
    for (const loop of loops) loop.stop(now + fade * 1.5);
    window.setTimeout(() => master.disconnect(), fade * 1500 + 100);
  }

  dispose(): void { this.held = true; this.stop(0.05); }
}
