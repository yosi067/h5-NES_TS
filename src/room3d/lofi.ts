/**
 * 收藏室的播放器：放五首 lo-fi，或玩遊戲時錄下來的錄音帶（src/tapes/）。
 * lo-fi 都是當場用振盪器與雜訊合成的，沒有音檔；和弦、鼓點固定，旋律用固定亂數種子產生，所以每次聽到的都是同一首。
 */
import { audioMuted } from '../audio/audio-output';
import { roomAudio } from './sfx';

/** 播放器上看得到的一首。 */
export interface Song { title: string; detail: string; color: string }

/** 一卷錄音帶。 */
export interface Tape extends Song { id: number; seconds: number; /** 哪天錄的。 */ day: string; /** 同一款錄了好幾卷時是第幾卷；只有一卷就是 0。 */ number: number }

export interface Track extends Song {
  bpm: number;
  swing: number;
  /** 每小節一個和弦（MIDI 音高，第一個是低音）。 */
  chords: number[][];
  /** 旋律可用的音。 */
  scale: number[];
  kick: string;
  snare: string;
  lead: 'bell' | 'chip' | 'keys';
  rain: number;
  seed: number;
}

export const TRACKS: Track[] = [
  { title: '深夜便利店', detail: '電鋼琴與慢鼓', color: '#ff8f6b', bpm: 72, swing: 0.2, chords: [[38, 57, 60, 64, 65], [43, 57, 59, 64, 65], [36, 55, 59, 62, 64], [45, 55, 60, 64, 67]], scale: [69, 72, 74, 76, 79, 81], kick: 'x.....x...x.....', snare: '....x.......x...', lead: 'keys', rain: 0, seed: 11 },
  { title: '雨天的頂樓', detail: '雨聲與鐘琴', color: '#6fb6e8', bpm: 66, swing: 0.16, chords: [[41, 57, 60, 64, 67], [40, 55, 59, 62, 67], [38, 57, 60, 64, 65], [36, 55, 59, 64, 67]], scale: [72, 74, 76, 79, 81, 84], kick: 'x.........x.....', snare: '....x.......x..x', lead: 'bell', rain: 0.05, seed: 23 },
  { title: '存檔點', detail: '八位元旋律', color: '#7fd88f', bpm: 78, swing: 0.18, chords: [[39, 55, 58, 62, 65], [36, 55, 58, 63, 67], [44, 55, 60, 63, 67], [46, 56, 62, 65, 68]], scale: [67, 70, 72, 75, 77, 79], kick: 'x..x......x.....', snare: '....x.......x...', lead: 'chip', rain: 0, seed: 5 },
  { title: '末班電車', detail: '低音與軌道聲', color: '#c79bff', bpm: 84, swing: 0.22, chords: [[43, 54, 59, 62, 66], [47, 54, 57, 62, 66], [40, 55, 59, 62, 66], [36, 55, 59, 64, 66]], scale: [66, 69, 71, 74, 76, 78], kick: 'x.....x.x.......', snare: '....x.......x...', lead: 'keys', rain: 0.018, seed: 37 },
  { title: '星期天下午', detail: '輕鬆的鐘琴', color: '#ffc65c', bpm: 75, swing: 0.24, chords: [[46, 57, 62, 65, 69], [45, 55, 60, 64, 67], [43, 58, 62, 65, 69], [36, 58, 62, 64, 67]], scale: [70, 72, 74, 77, 79, 82], kick: 'x.....x...x..x..', snare: '....x.......x...', lead: 'bell', rain: 0, seed: 52 },
];

const BARS = 32;
const STEPS = 16;
const SAVE_KEY = 'h5emu.room3d-music.v1';
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

interface Rig { context: AudioContext; input: GainNode; /** 不加 lo-fi 的味道，直接到總音量。 */ line: AudioNode; send: GainNode; master: GainNode; analyser: AnalyserNode; noise: AudioBuffer; crackle: AudioBuffer }
interface Deck { gain: GainNode; send: GainNode; loops: AudioBufferSourceNode[]; /** 放錄音帶時：在音效時鐘的哪一刻是帶子的開頭。 */ start?: number }

/** 把一卷錄音帶的聲音準備好；讀不到就是 null。 */
export type LoadTape = (context: AudioContext, id: number) => Promise<{ buffer: AudioBuffer; gain: number } | null>;

export class LofiPlayer {
  index = 0;
  playing = true;
  muted = false;
  volume = 0.6;
  /** 狀態改變時通知介面。 */
  onChange: () => void = () => {};

  private rig: Rig | null = null;
  private deck: Deck | null = null;
  private timer = 0;
  private step = 0;
  private nextTime = 0;
  /** 遊戲進行中或離開房間時先停下來。 */
  private held = true;
  private melody: Array<{ step: number; note: number; length: number }> = [];
  private readonly bands = new Uint8Array(32);
  /** 由新到舊。 */
  tapes: Tape[] = [];
  /** 正在放哪一卷；null 是在放 lo-fi。 */
  tape: Tape | null = null;
  /** 換回錄音帶時，從上次那一卷接著聽。 */
  private lastTape = 0;
  /** 錄音帶停在第幾秒。 */
  private at = 0;
  private cue = 0;
  /** 讀到錄音帶之前，先記著上次聽的是哪一卷。 */
  private resume = 0;
  private cued: { id: number; sound: ReturnType<LoadTape> } | null = null;

  constructor(private readonly loadTape: LoadTape = async () => null) {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null') as { index?: number; playing?: boolean; muted?: boolean; volume?: number; tape?: number } | null;
      if (saved) {
        this.index = TRACKS[Number(saved.index)] ? Number(saved.index) : 0;
        this.playing = saved.playing !== false;
        this.muted = saved.muted === true;
        this.resume = Number(saved.tape) || 0;
        if (Number.isFinite(saved.volume)) this.volume = Math.min(1, Math.max(0, Number(saved.volume)));
      }
    } catch { /* 讀不到偏好就用預設值 */ }
    this.compose();
  }

  get track(): Track { return TRACKS[this.index]; }
  /** 正在放的這一首：lo-fi 或錄音帶。 */
  get song(): Song { return this.tape ?? this.track; }
  /** 目前真的有聲音。 */
  get sounding(): boolean { return this.playing && !this.held; }
  get seconds(): number {
    if (!this.tape) return this.step * 15 / this.track.bpm;
    const { deck, rig } = this;
    return deck?.start !== undefined && rig ? Math.min(this.tape.seconds, Math.max(0, rig.context.currentTime - deck.start)) : this.at;
  }
  get length(): number { return this.tape ? this.tape.seconds : BARS * STEPS * 15 / this.track.bpm; }

  private save(): void {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ index: this.index, playing: this.playing, muted: this.muted, volume: this.volume, tape: this.tape?.id ?? 0 })); } catch { /* 無痕模式下不保存 */ }
  }

  private changed(): void {
    this.save();
    this.applyVolume();
    this.onChange();
  }

  /** 進房間前先把音色做好；等音樂要開始才做，畫面會頓一下。 */
  prepare(): void { if (this.playing) this.build(); }

  /** 進房間時放開，進遊戲或離開時按住（淡出）。 */
  hold(on: boolean): void {
    if (this.held === on) return;
    this.held = on;
    // 錄音帶展開後有幾十 MB，玩遊戲時還給遊戲用。
    if (on) { this.stopDeck(0.7); this.cued = null; } else if (this.playing) this.startDeck(1.6);
    this.onChange();
  }

  toggle(): void {
    this.playing = !this.playing;
    if (this.playing && !this.held) this.startDeck(0.3); else this.stopDeck(0.25);
    this.changed();
  }

  select(index: number): void {
    this.index = (index + TRACKS.length) % TRACKS.length;
    this.step = 0;
    this.compose();
    this.start(null);
  }

  /** 換一首，從頭放起。@param tape null 是目前選到的那首 lo-fi */
  private start(tape: Tape | null): void {
    this.stopDeck(0.2);
    this.resume = 0;
    this.tape = tape;
    this.at = 0;
    if (tape) this.lastTape = tape.id;
    this.playing = true;
    if (!this.held) this.startDeck(0.25);
    this.changed();
  }

  /** 放第幾卷錄音帶；頭尾相接。 */
  playTape(index: number): void {
    const count = this.tapes.length;
    if (count) this.start(this.tapes[(index + count) % count]);
  }

  get tapeIndex(): number { return this.tapes.findIndex(({ id }) => id === this.tape?.id); }

  /** 在 lo-fi 和錄音帶之間換。@returns 還沒有錄音帶可以換就是 false */
  switchShelf(): boolean {
    if (this.tape) { this.start(null); return true; }
    this.playTape(Math.max(0, this.tapes.findIndex(({ id }) => id === this.lastTape)));
    return this.tape !== null;
  }

  /** 前後換一首：聽 lo-fi 就在 lo-fi 裡換，聽錄音帶就在錄音帶裡換。 */
  next(): void { if (this.tape) this.playTape(this.tapeIndex + 1); else this.select(this.index + 1); }
  previous(): void { if (this.tape) this.playTape(this.tapeIndex - 1); else this.select(this.index - 1); }

  /** 錄音帶多了或少了。正在放的那卷被丟掉就換下一卷，一卷都不剩就回到 lo-fi。 */
  setTapes(list: Tape[]): void {
    const before = this.tapeIndex, { tape, playing } = this;
    this.tapes = list;
    if (this.resume) {
      // 上次離開時正在聽的那一卷。
      this.tape = list.find(({ id }) => id === this.resume) ?? null;
      this.lastTape = this.resume;
      this.resume = 0;
    } else if (tape && !list.some(({ id }) => id === tape.id)) {
      this.start(list[Math.min(before, list.length - 1)] ?? null);
      if (!playing) this.toggle();
      return;
    }
    this.onChange();
  }

  toggleMute(): void { this.muted = !this.muted; this.changed(); }

  setVolume(value: number): void {
    this.volume = Math.min(1, Math.max(0, value));
    this.muted = false;
    this.changed();
  }

  /** 瀏覽器要求使用者先點過畫面才能出聲；每次點擊都確認一次。 */
  unlock(): void {
    if (!this.sounding) return;
    if (!this.deck) this.startDeck(0.8); else if (this.rig && this.rig.context.state !== 'running') void this.rig.context.resume();
  }

  /** 分頁切到背景時安靜下來。 */
  background(hidden: boolean): void {
    if (hidden) this.stopDeck(0.05); else if (this.sounding) this.startDeck(0.6);
  }

  /** 等化器的長條高度（0–1）。 */
  levels(count: number, out: number[]): number[] {
    const on = Boolean(this.rig && this.deck && this.rig.context.state === 'running');
    if (on) this.rig!.analyser.getByteFrequencyData(this.bands);
    for (let i = 0; i < count; i++) out[i] = on ? (this.bands[1 + Math.floor(i * 20 / count)] / 255) ** 1.4 : 0;
    return out;
  }

  private applyVolume(): void {
    if (!this.rig) return;
    const { master, context } = this.rig;
    master.gain.setTargetAtTime(this.muted || audioMuted ? 0 : this.volume ** 1.6 * 0.9, context.currentTime, 0.05);
  }

  /** 四小節一組的動機，重複時略作變化，聽起來才像一首曲子。 */
  private compose(): void {
    const roll = random(this.track.seed), { scale } = this.track;
    this.melody = [];
    let at = Math.floor(scale.length / 2);
    for (let step = 0; step < STEPS * 4; step += 2) {
      if (roll() > (step % 8 === 0 ? 0.5 : 0.26)) continue;
      at = Math.min(scale.length - 1, Math.max(0, at + Math.round((roll() - 0.5) * 4)));
      this.melody.push({ step, note: scale[at], length: roll() > 0.6 ? 6 : 3 });
    }
  }

  private build(): Rig | null {
    if (this.rig) return this.rig;
    const context = roomAudio();
    if (!context) return null;
    const { sampleRate } = context;
    const make = (seconds: number, fill: (i: number) => number) => {
      const buffer = context.createBuffer(1, Math.ceil(sampleRate * seconds), sampleRate), data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = fill(i);
      return buffer;
    };
    const input = context.createGain(), send = context.createGain(), master = context.createGain(), analyser = context.createAnalyser();
    // 錄音帶的味道：削掉高頻、一點點飽和、音高微微飄動。
    const tape = context.createBiquadFilter();
    tape.type = 'lowpass'; tape.frequency.value = 5200; tape.Q.value = 0.3;
    const warm = context.createWaveShaper();
    warm.curve = Float32Array.from({ length: 257 }, (_, i) => Math.tanh((i / 128 - 1) * 1.5) / Math.tanh(1.5));
    const wobble = context.createDelay(0.05), lfo = context.createOscillator(), depth = context.createGain();
    wobble.delayTime.value = 0.012; lfo.frequency.value = 0.55; depth.gain.value = 0.0011;
    lfo.connect(depth).connect(wobble.delayTime); lfo.start();
    const room = context.createConvolver();
    room.buffer = make(1.6, (i) => (Math.random() * 2 - 1) * Math.exp(-i / sampleRate * 3.6));
    const wet = context.createGain();
    wet.gain.value = 0.22;
    const press = context.createDynamicsCompressor();
    press.threshold.value = -20; press.ratio.value = 3; press.attack.value = 0.01; press.release.value = 0.22;
    analyser.fftSize = 64; analyser.smoothingTimeConstant = 0.82;
    input.connect(warm).connect(wobble).connect(tape);
    send.connect(room).connect(wet).connect(tape);
    tape.connect(press); press.connect(analyser); press.connect(master).connect(context.destination);
    master.gain.value = 0;
    this.rig = {
      context, input, line: press, send, master, analyser,
      noise: make(1, () => Math.random() * 2 - 1),
      crackle: make(5, () => (Math.random() > 0.99975 ? (Math.random() * 2 - 1) * 0.9 : (Math.random() * 2 - 1) * 0.012)),
    };
    this.applyVolume();
    return this.rig;
  }

  /** 錄音帶要先讀出來才能放；等的時候又換了別首就不理它。 */
  private async startTape({ id }: Tape, fade: number): Promise<void> {
    const rig = this.build(), cue = ++this.cue;
    if (!rig) return;
    if (this.cued?.id !== id) this.cued = { id, sound: this.loadTape(rig.context, id).catch(() => null) };
    const sound = await this.cued.sound;
    if (cue !== this.cue || this.deck || this.tape?.id !== id || !this.sounding || document.hidden) return;
    if (!sound) { this.cued = null; this.toggle(); return; }
    const { context } = rig, source = context.createBufferSource(), gain = context.createGain(), at = this.at < sound.buffer.duration - 0.1 ? this.at : 0;
    source.buffer = sound.buffer;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.linearRampToValueAtTime(sound.gain, context.currentTime + fade);
    source.connect(gain).connect(rig.line);
    const deck: Deck = this.deck = { gain, send: context.createGain(), loops: [source], start: context.currentTime - at };
    source.onended = () => { if (this.deck === deck) this.next(); };
    source.start(0, at);
    this.applyVolume();
  }

  private startDeck(fade: number): void {
    if (this.deck || document.hidden) return;
    if (this.tape) { void this.startTape(this.tape, fade); return; }
    this.cued = null;
    const rig = this.build();
    if (!rig) return;
    const { context } = rig;
    const gain = context.createGain(), send = context.createGain();
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.linearRampToValueAtTime(1, context.currentTime + fade);
    send.gain.setValueAtTime(0.0001, context.currentTime);
    send.gain.linearRampToValueAtTime(1, context.currentTime + fade);
    gain.connect(rig.input); send.connect(rig.send);
    this.deck = { gain, send, loops: [] };
    this.loop(rig.crackle, 0.16, 'highpass', 700);
    if (this.track.rain) this.loop(rig.noise, this.track.rain, 'lowpass', 1900);
    this.applyVolume();
    this.nextTime = context.currentTime + 0.08;
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.schedule(), 90);
    this.schedule();
  }

  private stopDeck(fade: number): void {
    window.clearInterval(this.timer);
    this.cue++;
    this.at = this.seconds;
    const { deck, rig } = this;
    this.deck = null;
    if (!deck || !rig) return;
    const now = rig.context.currentTime;
    for (const node of [deck.gain, deck.send]) {
      node.gain.cancelScheduledValues(now);
      node.gain.setValueAtTime(Math.max(0.0001, node.gain.value), now);
      node.gain.linearRampToValueAtTime(0.0001, now + fade);
    }
    window.setTimeout(() => {
      for (const source of deck.loops) source.stop();
      deck.gain.disconnect(); deck.send.disconnect();
    }, fade * 1000 + 120);
  }

  private loop(buffer: AudioBuffer, volume: number, type: BiquadFilterType, frequency: number): void {
    const { context } = this.rig!, source = context.createBufferSource(), filter = context.createBiquadFilter(), gain = context.createGain();
    source.buffer = buffer; source.loop = true;
    filter.type = type; filter.frequency.value = frequency;
    gain.gain.value = volume;
    source.connect(filter).connect(gain).connect(this.deck!.gain);
    source.start();
    this.deck!.loops.push(source);
  }

  private schedule(): void {
    const { rig, deck, track } = this;
    if (!rig || !deck || rig.context.state !== 'running') return;
    const beat = 15 / track.bpm;
    // 分頁卡住一段時間後不要把落後的音符一次補完。
    if (this.nextTime < rig.context.currentTime - 0.2) this.nextTime = rig.context.currentTime + 0.05;
    while (this.nextTime < rig.context.currentTime + 0.45) {
      this.playStep(this.step, this.nextTime + (this.step % 2 ? beat * track.swing : 0), beat);
      this.nextTime += beat;
      this.step++;
      if (this.step >= BARS * STEPS) { this.next(); return; }
    }
  }

  private playStep(step: number, at: number, beat: number): void {
    const { track } = this;
    const bar = Math.floor(step / STEPS), s = step % STEPS, chord = track.chords[bar % track.chords.length];
    const drums = bar >= 2 && bar < BARS - 2, full = bar >= 4 && bar < BARS - 4;
    if (s === 0 || (s === 10 && bar % 2 === 1)) chord.slice(1).forEach((note, i) => this.keys(note, at + i * 0.018, s === 0 ? beat * 13 : beat * 5, s === 0 ? 0.085 : 0.05));
    if (bar >= 1 && (s === 0 || s === 7 || (s === 10 && bar % 4 === 3))) this.bass(chord[0] + (s === 7 ? 12 : 0), at, beat * (s === 0 ? 5.5 : 2.4), s === 0 ? 0.34 : 0.2);
    if (drums) {
      if (track.kick[s] === 'x') this.kick(at, s === 0 ? 0.62 : 0.42);
      if (track.snare[s] === 'x') this.noise(at, 0.16, 1700, 0.8, s % 4 ? 0.06 : 0.2, 'bandpass');
      if (s % 2 === 0) this.noise(at, s % 8 === 6 ? 0.09 : 0.035, 8200, 0.7, s % 4 ? 0.05 : 0.032, 'highpass');
    }
    if (full || bar === 3) for (const note of this.melody) {
      if (note.step !== step % (STEPS * 4)) continue;
      // 每隔四小節留白或高八度，避免一直重複。
      if (Math.floor(bar / 4) % 3 === 2 && note.step % 8) continue;
      this.lead(note.note + (Math.floor(bar / 4) % 4 === 3 ? 12 : 0), at, beat * note.length);
    }
  }

  private voice(type: OscillatorType, frequency: number, at: number, seconds: number, volume: number, attack: number, target: AudioNode): OscillatorNode {
    const { context } = this.rig!, oscillator = context.createOscillator(), gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.linearRampToValueAtTime(volume, at + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    oscillator.connect(gain).connect(target);
    oscillator.start(at);
    oscillator.stop(at + seconds + 0.02);
    return oscillator;
  }

  private keys(midi: number, at: number, seconds: number, volume: number): void {
    const { gain, send } = this.deck!;
    this.voice('sine', hz(midi), at, seconds, volume, 0.012, gain);
    this.voice('triangle', hz(midi) * 1.002, at, seconds * 0.7, volume * 0.35, 0.02, send);
    this.voice('sine', hz(midi) * 4, at, 0.35, volume * 0.12, 0.004, gain);
  }

  private bass(midi: number, at: number, seconds: number, volume: number): void {
    this.voice('sine', hz(midi), at, seconds, volume, 0.02, this.deck!.gain);
    this.voice('triangle', hz(midi), at, seconds * 0.6, volume * 0.22, 0.01, this.deck!.gain);
  }

  private lead(midi: number, at: number, seconds: number): void {
    const { gain, send } = this.deck!;
    if (this.track.lead === 'chip') { this.voice('square', hz(midi), at, seconds * 0.8, 0.028, 0.006, gain); this.voice('square', hz(midi), at, seconds * 0.8, 0.02, 0.006, send); return; }
    if (this.track.lead === 'bell') { this.voice('sine', hz(midi), at, seconds + 0.8, 0.07, 0.004, send); this.voice('sine', hz(midi), at, seconds + 0.5, 0.05, 0.004, gain); this.voice('sine', hz(midi) * 3.98, at, 0.25, 0.016, 0.002, gain); return; }
    this.keys(midi, at, seconds + 0.5, 0.06);
  }

  private kick(at: number, volume: number): void {
    const oscillator = this.voice('sine', 118, at, 0.24, volume, 0.003, this.deck!.gain);
    oscillator.frequency.setValueAtTime(118, at);
    oscillator.frequency.exponentialRampToValueAtTime(44, at + 0.12);
  }

  private noise(at: number, seconds: number, frequency: number, q: number, volume: number, type: BiquadFilterType): void {
    const { context, noise } = this.rig!, source = context.createBufferSource(), filter = context.createBiquadFilter(), gain = context.createGain();
    source.buffer = noise;
    filter.type = type; filter.frequency.value = frequency; filter.Q.value = q;
    gain.gain.setValueAtTime(volume, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    source.connect(filter).connect(gain).connect(this.deck!.gain);
    source.start(at, (at * 7.13) % 0.8);
    source.stop(at + seconds + 0.02);
  }

  dispose(): void { this.stopDeck(0.05); this.rig?.master.disconnect(); }
}
