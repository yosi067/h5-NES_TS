/**
 * 兩台裝置跑同一款遊戲，只交換按鍵：每一格都等兩邊的按鍵到齊才跑，結果就一定一樣。純計算。
 *
 * 按鍵不是馬上用，而是排到幾格之後（延遲），對方才來得及在那一格之前收到。
 * 延遲多少由房主看兩邊「按鍵都提早幾格到」決定：不夠就加，太多就減。
 * 每個封包都帶著對方還沒收到的每一格，掉幾個封包也沒關係。
 */
import { decodeInput, encodeInput } from './packet';

export interface LockstepOptions {
  /** 我是 1P（0）還是 2P（1）；1P 是房主，由它決定延遲。 */
  me: 0 | 1;
  /** 第幾輪：每次重新對齊就換一個，上一輪晚到的封包才不會混進來。 */
  epoch: number;
  delay: number;
  send(packet: Uint8Array): void;
  now(): number;
}

/** 記得最近這麼多格就夠了：兩邊最多只會差兩倍的延遲。 */
const RING = 512;
export const MAX_DELAY = 20;
/** 每隔這麼多格重新看一次提早量。 */
const LOOK = 45;
/** 連續這麼多次都太寬鬆才減少延遲。 */
const CALM = 4;
/** 等不到對方時，多久重送一次（毫秒）。 */
const RESEND = 30;

export class Lockstep {
  /** 接下來要跑第幾格。 */
  frame = 0;
  delay: number;
  pace = 1;
  /** 上次成功跑一格的時間。 */
  lastStep: number;
  private readonly mine = new Uint16Array(RING);
  private readonly theirs = new Uint16Array(RING);
  /** 自己的按鍵排到第幾格、對方的收到第幾格、對方說它收到第幾格（都不含）。 */
  private planned = 0;
  private got = 0;
  private acked = 0;
  private sentAt = -Infinity;
  /** 最近兩段時間裡，對方的按鍵最少提早幾格到。 */
  private low = [Infinity, Infinity];
  private stepsInLook = 0;
  private stalled = 0;
  private theirSpare = 0;
  private heard = false;
  private calm = 0;

  constructor(private readonly options: LockstepOptions) {
    this.delay = options.delay;
    this.lastStep = options.now();
  }

  /** 對方的按鍵最近至少提早幾格到；負的是等了幾格。 */
  get spare(): number { const low = Math.min(...this.low); return Number.isFinite(low) ? low : 0; }

  /** 已經等對方多久了（毫秒）。 */
  get waiting(): number { return this.options.now() - this.lastStep; }

  /** 對方已經開始跑這一輪了。 */
  get started(): boolean { return this.heard; }

  /** 要跑下一格：回傳 1P、2P 的按鍵；對方的還沒到就回傳 null。 */
  step(held: number): [number, number] | null {
    const planned = this.planned;
    // 延遲變長時同樣的按鍵多排一格；變短時這一次就不用排。
    while (this.planned <= this.frame + this.delay) this.mine[this.planned++ % RING] = held;
    if (this.planned !== planned || this.options.now() - this.sentAt >= RESEND) this.send();
    if (this.got <= this.frame) {
      // 對方還沒開始，不算來不及。
      if (this.heard) this.note(-++this.stalled);
      return null;
    }
    this.stalled = 0;
    this.note(this.got - this.frame - 1);
    const at = this.frame++ % RING, one = this.mine[at], two = this.theirs[at];
    this.lastStep = this.options.now();
    if (++this.stepsInLook >= LOOK) this.review();
    return this.options.me === 0 ? [one, two] : [two, one];
  }

  receive(bytes: Uint8Array): void {
    const packet = decodeInput(bytes);
    if (!packet || packet.epoch !== this.options.epoch) return;
    this.heard = true;
    const end = packet.start + packet.keys.length;
    // 中間缺一段就先不收；對方看到 ack 沒有往前，會連缺的一起重送。
    if (packet.start <= this.got && end > this.got && end - this.frame < RING) {
      for (let frame = this.got; frame < end; frame++) this.theirs[frame % RING] = packet.keys[frame - packet.start];
      this.got = end;
    }
    if (packet.ack > this.acked && packet.ack <= this.planned) this.acked = packet.ack;
    this.theirSpare = packet.spare;
    if (this.options.me === 1 && packet.delay > 0) this.delay = Math.min(MAX_DELAY, packet.delay);
  }

  private send(): void {
    this.sentAt = this.options.now();
    const start = this.acked, keys = Array.from({ length: Math.min(255, this.planned - start) }, (_, i) => this.mine[(start + i) % RING]);
    this.options.send(encodeInput({ epoch: this.options.epoch, start, keys, ack: this.got, spare: this.spare, delay: this.options.me === 0 ? this.delay : 0 }));
  }

  private note(spare: number): void { this.low[0] = Math.min(this.low[0], spare); }

  /** 看看兩邊各有多少餘裕：分配不平均就讓超前的一邊慢下來；總共不夠就加長延遲。 */
  private review(): void {
    this.stepsInLook = 0;
    const mine = this.spare, theirs = this.theirSpare;
    this.low = [Infinity, this.low[0]];
    // 我這邊比較緊，代表我跑在前面。
    this.pace = theirs - mine >= 2 ? 1 + Math.min(0.06, (theirs - mine) * 0.01) : 1;
    if (this.options.me !== 0) return;
    // 兩邊都至少提早 1 格到，偶爾慢一點也不會卡。
    const short = 2 - (mine + theirs);
    if (short > 0) {
      this.delay = Math.min(MAX_DELAY, this.delay + Math.ceil(short / 2));
      this.calm = 0;
    } else if (short <= -3) {
      if (++this.calm >= CALM && this.delay > 1) { this.delay--; this.calm = 0; }
    } else this.calm = 0;
  }
}

/** 觀戰：照順序收下每一格的按鍵再慢慢播，盡量跟在後面一小段。 */
export class Replay {
  frame: number;
  private readonly pads = new Map<number, [number, number]>();
  private end: number;
  /** 中間缺了一段，要請對方重給狀態。 */
  broken = false;

  constructor(readonly epoch: number, start: number, private readonly cushion = 15) { this.frame = this.end = start; }

  /** 手上還有幾格沒播。 */
  get ahead(): number { return this.end - this.frame; }

  /** 存貨太多就播快一點追上，快見底就慢一點。 */
  get pace(): number { return this.ahead > 120 ? 0.34 : this.ahead > 45 ? 0.7 : this.ahead > this.cushion * 1.6 ? 0.96 : this.ahead < this.cushion * 0.5 ? 1.05 : 1; }

  receive(epoch: number, start: number, pads: ReadonlyArray<[number, number]>): void {
    if (epoch !== this.epoch || start + pads.length <= this.end) return;
    if (start > this.end) { this.broken = true; return; }
    for (let frame = this.end; frame < start + pads.length; frame++) this.pads.set(frame, pads[frame - start]);
    this.end = start + pads.length;
  }

  step(): [number, number] | null {
    const pads = this.pads.get(this.frame);
    if (!pads) return null;
    this.pads.delete(this.frame++);
    return pads;
  }
}
