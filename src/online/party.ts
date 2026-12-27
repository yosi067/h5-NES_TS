/**
 * 一起玩的這一群人：開房間、加入、觀戰，以及讓每個人的遊戲對齊。
 *
 * 房主（1P）的遊戲是準的。每一輪由房主把現在的狀態發給大家，之後只傳按鍵：
 * - 一起玩的人（2P）：兩邊的按鍵到齊才跑下一格（lockstep.ts）
 * - 觀戰的人：照著房主記下的每一格慢一點點播
 * 每兩秒比對一次畫面，不一樣就重新發一輪。
 */
import { type FrameGate, online, type Pads } from '../app/online';
import type { Link } from './link';
import { Lockstep, Replay } from './lockstep';
import type { Machine } from './machine';
import { decodeCheck, decodePad, decodeState, decodeWatch, encodeCheck, encodePing, encodeState, encodeWatch, Kind, pingTime } from './packet';
import { Peer } from './peer';
import { unzip, zip } from './zip';

export type Role = 'host' | 'play' | 'watch' | 'pad';
export interface Member { slot: number; role: Role; name: string; here: boolean }
export interface GameInfo {
  file: string; title: string; system: string;
  /** 這款不能連線（machine.ts）。 */
  alone: boolean;
}
export interface Friend { id: number; name: string; game: GameInfo | null; room: string | null; open: boolean }
export interface Me { id: number; name: string; admin: boolean }
export interface Room { code: string; key: string; slot: number; role: Role; game: GameInfo; members: Member[]; pad: string }
export interface Knock { id: number; name: string; want: 'play' | 'watch' }

/** 遊戲那一邊要幫忙做的事；測試時換成假的。 */
export interface Stage {
  /** 現在架上的這款遊戲；沒在玩，或玩的是自己從裝置選的檔案就是 null。 */
  game(): GameInfo | null;
  machine(): Machine | null;
  running(): boolean;
  /** 載入朋友的那一款；成功回傳 true。 */
  load(file: string): Promise<boolean>;
  tell(message: string): void;
  /** 有東西變了，畫面要重畫。 */
  changed(): void;
  react(emoji: string, name: string): void;
  knocked(knock: Knock): void;
  /** 手機手把的按鍵，一個位元一顆；order 是第幾次變化。 */
  pad(slot: number, keys: number, order: number): void;
  /** 手把要換成另一個玩家。 */
  padSwap(slot: number): void;
  /** 有人準備好了，馬上開始。 */
  joined(): void;
  /** 開始和朋友對齊著跑；不再對齊、按鍵照平常的方式接回去。 */
  aligned(): void;
  released(): void;
}

const HOST = 0;
/** 每隔幾格比對一次畫面、幾格記成一包給觀戰的人。 */
const CHECK_EVERY = 120, TAPE = 6;
/** 一分鐘內重新對齊超過這麼多次，就是真的對不起來。 */
const MAX_MENDS = 6;
const FRAME = 1000 / 60;

export class Party {
  me: Me | null = null;
  friends: Friend[] = [];
  room: Room | null = null;
  /** 伺服器上的網站是哪一版。 */
  build = '';
  /** 朋友打開選單，遊戲停著。 */
  private pausedBy = '';
  private choosing = false;
  private epoch = 0;
  private frame = 0;
  private sync: Lockstep | null = null;
  private replay: Replay | null = null;
  /** 準備好哪一款的人。 */
  private readonly ready = new Map<number, string>();
  /** 我已經載入房主的哪一款。 */
  private loaded = '';
  private readonly peers = new Map<number, Peer>();
  /** 觀戰的人各是幾號。 */
  private audience: number[] = [];
  private tape: Pads[] = [];
  private tapeStart = 0;
  private readonly mine = new Map<number, number>();
  private readonly theirs = new Map<number, number>();
  /** 狀態還沒解開之前就到的按鍵。 */
  private early: Uint8Array[] = [];
  private opening = false;
  private mends: number[] = [];
  private round = 0;
  /** 上次請房主重給狀態、上次播出一格的時間。 */
  private asked = 0;
  private moved = 0;
  private rtt: number | null = null;
  private wasRunning = true;
  /** 正在等伺服器讓我進房間。 */
  private entry: ((ok: boolean) => void) | null = null;
  private readonly answers = new Map<number, (code: string | null) => void>();
  private rejoin = 0;

  constructor(private readonly link: Link, private readonly stage: Stage, private readonly version: string) {
    link.onBytes = (bytes) => this.receive(bytes);
    link.on('up', () => this.back());
    link.on('down', () => stage.changed());
    link.on('hi', (message: { me: Me; build: string; friends: Friend[] }) => { this.me = message.me; this.build = message.build; this.friends = message.friends; stage.changed(); });
    link.on('friends', ({ friends }: { friends: Friend[] }) => { this.friends = friends; stage.changed(); });
    link.on('room', (message: Room) => this.entered(message));
    link.on('members', ({ members, game }: Pick<Room, 'members' | 'game'>) => this.changed(members, game));
    link.on('from', ({ slot, data }: { slot: number; data: Record<string, unknown> }) => this.heard(slot, data));
    link.on('sorry', ({ why }: { why: string }) => this.sorry(why));
    link.on('closed', () => this.over(`${this.nameOf(HOST)} 離開了，換你接著玩`));
    link.on('left', () => this.over(''));
    link.on('knock', ({ from, want }: { from: { id: number; name: string }; want: Knock['want'] }) => stage.knocked({ ...from, want }));
    link.on('answer', ({ from, code }: { from: { id: number }; code: string | null }) => { this.answers.get(from.id)?.(code); this.answers.delete(from.id); });
    window.setInterval(() => this.tick(), 1000);
  }

  // ---- 給畫面看的 ----

  get hosting(): boolean { return this.room?.role === 'host'; }
  nameOf(slot: number): string { return this.room?.members.find((member) => member.slot === slot)?.name ?? '朋友'; }
  private memberOf(role: Role): Member | undefined { return this.room?.members.find((member) => member.role === role); }

  /** 來回幾毫秒、是不是直接相連；沒有對手時是 null。 */
  get path(): { ms: number | null; direct: boolean } | null {
    const partner = this.partner;
    return partner === null ? null : { ms: this.rtt === null ? null : Math.round(this.rtt), direct: this.peers.get(partner)?.open ?? false };
  }

  /** 正在等什麼；沒在等就是 null。 */
  get waiting(): string | null {
    const { room } = this;
    if (!room || !online.gate || !this.stage.running()) return null;
    const other = room.members.find((member) => member.slot === (this.hosting ? this.partner : HOST));
    if (!other) return null;
    if (!this.hosting && this.choosing) return `${other.name} 在選下一款…`;
    const stuck = this.sync ? this.sync.waiting > 700 : this.replay ? this.replay.ahead === 0 && performance.now() - this.moved > 700 : true;
    if (!stuck) return null;
    return !other.here ? `${other.name} 斷線了，等一下看看…` : this.pausedBy ? `${this.pausedBy} 按了暫停` : `等 ${other.name}…`;
  }

  private get partner(): number | null {
    const { room } = this;
    if (!room) return null;
    return room.role === 'host' ? this.memberOf('play')?.slot ?? null : room.role === 'play' ? HOST : null;
  }

  // ---- 進出房間 ----

  /** 開房間；已經有了就直接用。 */
  async open(): Promise<boolean> {
    if (this.room) return true;
    const game = this.stage.game();
    return game !== null && this.request({ t: 'open', game, build: this.version });
  }

  join(code: string, role: 'play' | 'watch'): Promise<boolean> {
    if (this.room) this.leave();
    return this.request({ t: 'join', code, role, build: this.version });
  }

  private request(message: object): Promise<boolean> {
    if (!this.link.send(message)) { this.stage.tell('現在連不上，等一下再試'); return Promise.resolve(false); }
    this.settle(false);
    return new Promise((done) => {
      const timer = window.setTimeout(() => { this.stage.tell('等太久了，再試一次'); this.settle(false); }, 8000);
      this.entry = (ok) => { window.clearTimeout(timer); done(ok); };
    });
  }

  private settle(ok: boolean): void {
    const { entry } = this;
    this.entry = null;
    entry?.(ok);
  }

  leave(): void {
    if (!this.room) return;
    this.link.send({ t: 'leave' });
    this.over('');
  }

  /** 問一個正在自己玩的朋友能不能加入；答應了回傳房間代碼。 */
  knock(friend: Friend, want: Knock['want']): Promise<string | null> {
    if (!this.link.send({ t: 'knock', user: friend.id, want })) return Promise.resolve(null);
    return new Promise((done) => {
      this.answers.set(friend.id, done);
      window.setTimeout(() => { if (this.answers.get(friend.id) === done) { this.answers.delete(friend.id); done(null); } }, 30_000);
    });
  }

  async answer(id: number, yes: boolean): Promise<void> {
    if (yes) yes = await this.open();
    this.link.send({ t: 'answer', user: id, yes });
  }

  react(emoji: string): void {
    this.link.send({ t: 'say', data: { emoji } });
    this.stage.react(emoji, this.me?.name ?? '');
  }

  private sorry(why: string): void {
    // 斷線太久或伺服器重開過，房間不見了：房主用同樣的代碼重開，其他人等它開好再進去。
    if (this.room && why === 'gone') {
      const { room } = this;
      this.dropPeers();
      if (room.role === 'host') this.link.send({ t: 'open', game: this.stage.game() ?? room.game, build: this.version, wish: room.code });
      else if (this.rejoin++ < 8) window.setTimeout(() => { if (this.room === room) this.link.send({ t: 'join', code: room.code, role: room.role, build: this.version }); }, 2000);
      else this.over('房間已經關了，換你接著玩');
      return;
    }
    this.stage.tell(why === 'full' ? '已經有人在一起玩了，可以改成觀戰' : why === 'version' ? '兩邊的網頁版本不一樣，重新整理再試一次' : '這個房間已經關了');
    this.settle(false);
    this.over('');
  }

  private back(): void {
    const { room } = this;
    this.announce();
    if (room) this.link.send({ t: 'back', code: room.code, key: room.key });
  }

  private entered(message: Room): void {
    const before = this.room;
    this.room = { ...message, pad: message.pad ?? '' };
    this.rejoin = 0;
    this.settle(true);
    online.resync = this.hosting ? () => this.deal() : null;
    // 重新連上、還是原本的位子：接著玩就好。
    if (!before || before.key !== message.key) {
      this.ready.clear();
      this.dropPeers();
      if (this.hosting) this.deal(); else void this.follow();
    } else if (this.loaded && !this.sync && !this.replay) this.say(HOST, { ready: this.loaded });
    this.meet();
    this.stage.changed();
  }

  private changed(members: Member[], game: GameInfo): void {
    const { room } = this;
    if (!room) return;
    const before = room.members, switched = room.game.file !== game.file;
    Object.assign(room, { members, game });
    if (this.hosting) {
      for (const { slot, role, name } of members) {
        if (before.some((member) => member.slot === slot)) continue;
        this.stage.tell(role === 'pad' ? '📱 手把連上了' : `${name} ${role === 'play' ? '來了，正在準備…' : '來觀戰了'}`);
        if (role === 'pad') this.stage.joined();
      }
      const gone = before.filter(({ slot }) => !members.some((member) => member.slot === slot));
      for (const { slot, role, name } of gone) {
        this.ready.delete(slot);
        this.peers.get(slot)?.close();
        this.peers.delete(slot);
        if (role !== 'pad') this.stage.tell(`${name} 離開了`);
      }
      if (gone.some(({ role }) => role !== 'pad')) this.deal(gone.some(({ role }) => role === 'play'));
    } else if (switched) void this.follow();
    // 房主剛剛不在，我說準備好了他沒聽到：再說一次。
    else if (this.loaded && !before.find(({ slot }) => slot === HOST)?.here && members.find(({ slot }) => slot === HOST)?.here) this.say(HOST, { ready: this.loaded });
    this.meet();
    this.stage.changed();
  }

  /** 房間沒了。遊戲不收掉：一起玩的人可以自己接著玩。 */
  private over(message: string): void {
    if (!this.room) return;
    this.room = null;
    online.borrowNext = false;
    this.dropPeers();
    this.ready.clear();
    online.resync = null;
    this.choosing = false;
    this.loaded = '';
    this.release();
    if (message) this.stage.tell(message);
    this.stage.changed();
  }

  // ---- 直接相連 ----

  /** 房主和一起玩的人、手機手把都試著直接相連；觀戰的慢一點沒關係，走伺服器就好。 */
  private meet(): void {
    const { room } = this;
    if (!room) return;
    if (!this.hosting) {
      if (room.role === 'play' && !this.peers.has(HOST)) this.peers.set(HOST, this.dial(HOST, false));
      return;
    }
    for (const { slot, role, here } of room.members) if (here && (role === 'play' || role === 'pad') && !this.peers.has(slot)) this.peers.set(slot, this.dial(slot, true));
  }

  private dial(slot: number, caller: boolean): Peer {
    return new Peer(caller, (rtc) => this.say(slot, { rtc }), (bytes) => { bytes[0] = slot; this.receive(bytes); });
  }

  private dropPeers(): void {
    for (const peer of this.peers.values()) peer.close();
    this.peers.clear();
    this.rtt = null;
  }

  private say(slot: number, data: object): void { this.link.send({ t: 'to', slot, data }); }

  /** 送給幾號：能直接送就直接送。 */
  private post(slot: number, bytes: Uint8Array, reliable = false): void {
    if (!this.room) return;
    if (!reliable) {
      bytes[0] = this.room.slot;
      if (this.peers.get(slot)?.send(bytes)) return;
    }
    bytes[0] = slot;
    this.link.sendBytes(bytes);
  }

  // ---- 遊戲開始、結束 ----

  private announce(): void {
    this.link.send({ t: 'playing', game: this.stage.game() });
  }

  /** 一局開始跑了。 */
  started(): void {
    this.announce();
    if (!this.hosting) return;
    if (this.stage.game() && this.stage.machine()) { this.link.send({ t: 'say', data: { choosing: false } }); this.deal(); return; }
    this.link.send({ t: 'say', data: { choosing: true } });
    if (this.room!.members.length > 1) this.stage.tell('這款不能連線，朋友會等你換下一款');
  }

  /** 這一局要結束了。 */
  ended(): void {
    this.link.send({ t: 'playing', game: null });
    if (this.hosting) { this.link.send({ t: 'say', data: { choosing: true } }); this.release(); } else if (this.room && !online.borrowNext) this.leave();
  }

  /** 載入房主的那一款，好了就說一聲。 */
  private async follow(): Promise<void> {
    const { file } = this.room!.game;
    this.loaded = '';
    this.release();
    online.gate = this.holding;
    if (!(online.borrowed && this.stage.machine() && this.stage.game()?.file === file)) {
      online.borrowNext = true;
      const ok = await this.stage.load(file);
      if (this.room?.game.file !== file) return;
      online.borrowNext = false;
      if (!ok || !this.stage.machine()) { this.stage.tell('這款遊戲在這台裝置上不能連線'); this.leave(); return; }
    }
    this.loaded = file;
    this.say(HOST, { ready: file });
    this.stage.changed();
  }

  // ---- 每一輪 ----

  /** 沒有人需要對齊了：照平常的方式跑。 */
  private release(): void {
    this.sync = null;
    this.replay = null;
    this.tape = [];
    this.audience = [];
    this.pausedBy = '';
    this.opening = false;
    this.round++;
    if (online.gate) { online.gate = null; this.stage.released(); }
  }

  /**
   * 新的一輪：把現在的狀態發給準備好的人，從第 0 格開始一起跑。
   * @param always 沒人在等也要重來（一起玩的人走了）
   */
  private deal(always = true): void {
    const { room } = this, file = this.stage.game()?.file, machine = this.stage.machine();
    if (!room || !this.hosting) return;
    const here = room.members.filter((member) => file && this.ready.get(member.slot) === file);
    const partner = here.find(({ role }) => role === 'play'), watchers = here.filter((member) => member !== partner);
    if (!always && here.length && online.gate === this.hostGate) { this.audience = (this.sync ? watchers : here).map(({ slot }) => slot); return; }
    this.release();
    if (!machine || !here.length) return;
    this.epoch = (this.epoch + 1) & 255;
    this.frame = 0;
    this.mine.clear();
    this.theirs.clear();
    const state = machine.save(), { round, epoch } = this;
    if (partner && machine.two) this.sync = new Lockstep({ me: 0, epoch, delay: this.firstDelay(), send: (packet) => this.post(partner.slot, packet), now: () => performance.now() });
    this.audience = (this.sync ? watchers : here).map(({ slot }) => slot);
    online.gate = this.hostGate;
    this.stage.aligned();
    void zip(state).then((zipped) => { if (round === this.round) for (const { slot } of here) this.post(slot, encodeState(epoch, 0, zipped), true); });
    this.stage.changed();
  }

  /** 中途來觀戰的人：把這一刻的狀態給他，其他人不受影響。 */
  private show(slot: number): void {
    const machine = this.stage.machine();
    if (!machine || online.gate !== this.hostGate) { this.deal(); return; }
    this.flush();
    const state = machine.save(), { epoch, frame, round } = this;
    if (!this.audience.includes(slot)) this.audience.push(slot);
    void zip(state).then((zipped) => { if (round === this.round) this.post(slot, encodeState(epoch, frame, zipped), true); });
  }

  /** 一開始的延遲：照量到的距離，再多留一點。 */
  private firstDelay(): number { return this.rtt === null ? 4 : Math.min(12, Math.max(2, Math.ceil(this.rtt / 2 / FRAME) + 1)); }

  /** 收到房主給的狀態，從那一格接著跑。 */
  private async begin(bytes: Uint8Array): Promise<void> {
    const packet = decodeState(bytes), { room } = this;
    if (!packet || !room || this.hosting) return;
    const round = ++this.round, { epoch, frame } = packet;
    this.early = [];
    this.opening = true;
    const state = await unzip(packet.zipped), machine = this.stage.machine();
    if (round !== this.round || this.room !== room || !machine) return;
    this.opening = false;
    if (!machine.load(state)) { this.stage.tell('遊戲狀態對不起來，重新整理再試一次'); this.leave(); return; }
    Object.assign(this, { epoch, frame, choosing: false, pausedBy: '', moved: performance.now() });
    this.mine.clear();
    this.theirs.clear();
    this.sync = null;
    this.replay = null;
    if (room.role === 'play' && machine.two) this.sync = new Lockstep({ me: 1, epoch, delay: this.firstDelay(), send: (input) => this.post(HOST, input), now: () => performance.now() });
    else {
      this.replay = new Replay(epoch, frame);
      for (const watch of this.early) this.watch(watch);
    }
    this.early = [];
    online.gate = this.guestGate;
    this.stage.aligned();
    this.stage.changed();
  }

  private readonly holding: FrameGate = { next: () => null, done() {}, pace: 1 };

  private readonly hostGate: FrameGate = ((party: Party) => ({
    next(own: Pads): Pads | null {
      const pads = party.sync ? party.sync.step(own[0]) : own;
      if (pads && party.audience.length) {
        if (!party.tape.length) party.tapeStart = party.frame;
        if (party.tape.push(pads) >= TAPE) party.flush();
      }
      return pads;
    },
    done() { party.ran(); },
    get pace() { return party.sync?.pace ?? 1; },
  }))(this);

  private readonly guestGate: FrameGate = ((party: Party) => ({
    next(own: Pads): Pads | null {
      if (party.sync) return party.sync.step(own[0]);
      const pads = party.replay?.step() ?? null;
      if (pads) party.moved = performance.now();
      return pads;
    },
    done() { party.ran(); },
    get pace() { return party.sync?.pace ?? party.replay?.pace ?? 1; },
  }))(this);

  private flush(): void {
    if (!this.tape.length) return;
    for (const slot of this.audience) this.post(slot, encodeWatch(this.epoch, this.tapeStart, this.tape), true);
    this.tape = [];
  }

  /** 跑完一格；時候到了就記下畫面的指紋。 */
  private ran(): void {
    if (++this.frame % CHECK_EVERY) return;
    const machine = this.stage.machine();
    if (!machine) return;
    const print = machine.print(), { frame, epoch } = this;
    this.mine.set(frame, print);
    if (this.hosting) for (const slot of this.audience) this.post(slot, encodeCheck(epoch, frame, print), true);
    else if (this.sync) this.post(HOST, encodeCheck(epoch, frame, print), true);
    this.compare(frame);
  }

  private compare(frame: number): void {
    const mine = this.mine.get(frame), theirs = this.theirs.get(frame);
    if (mine === undefined || theirs === undefined) return;
    this.mine.delete(frame);
    this.theirs.delete(frame);
    if (mine === theirs) return;
    console.warn(`[連線] 第 ${frame} 格的畫面不一樣，重新對齊`);
    if (this.hosting) this.mend(); else this.again();
  }

  /** 對不起來就重發一輪；一直對不起來就算了。 */
  private mend(): void {
    const now = performance.now();
    this.mends = [...this.mends.filter((at) => at > now - 60_000), now];
    if (this.mends.length > MAX_MENDS) { this.stage.tell('兩台裝置一直對不起來，先各玩各的'); this.leave(); return; }
    this.deal();
  }

  /** 觀戰的人漏了一段：請房主再給一次現在的狀態。 */
  private again(): void {
    if (performance.now() - this.asked < 1500) return;
    this.asked = performance.now();
    this.say(HOST, { again: true });
  }

  private watch(bytes: Uint8Array): void {
    const packet = decodeWatch(bytes);
    if (!packet || !this.replay) return;
    this.replay.receive(packet.epoch, packet.start, packet.pads);
    if (this.replay.broken) this.again();
  }

  // ---- 收到東西 ----

  private receive(bytes: Uint8Array): void {
    const slot = bytes[0], kind = bytes[1] as Kind;
    if (kind === Kind.Pad) {
      const pad = decodePad(bytes);
      if (pad && this.hosting && this.room!.members.some((member) => member.slot === slot && member.role === 'pad')) this.stage.pad(slot, pad.keys, pad.order);
      return;
    }
    if (kind === Kind.Ping) { this.post(slot, encodePing(Kind.Pong, pingTime(bytes))); return; }
    if (slot !== (this.hosting ? this.partner : HOST)) return;
    if (kind === Kind.Input) this.sync?.receive(bytes);
    else if (kind === Kind.Check) this.checked(bytes);
    else if (kind === Kind.Pong) this.measured((performance.now() >>> 0) - pingTime(bytes));
    else if (this.hosting) return;
    else if (kind === Kind.State) void this.begin(bytes);
    else if (kind === Kind.Watch) {
      if (!this.opening && this.replay && bytes[2] === this.epoch) this.watch(bytes);
      else if (this.early.push(bytes) > 600) this.early.shift();
    }
  }

  /** 偶爾慢一次不算數，變快了就馬上相信。 */
  private measured(took: number): void {
    if (took >= 0 && took < 10_000) this.rtt = this.rtt === null ? took : this.rtt + (took - this.rtt) * (took < this.rtt ? 0.5 : 0.15);
  }

  private checked(bytes: Uint8Array): void {
    const check = decodeCheck(bytes);
    if (!check || check.epoch !== this.epoch) return;
    this.theirs.set(check.frame, check.print);
    this.compare(check.frame);
  }

  private heard(slot: number, data: Record<string, unknown>): void {
    if (data.rtc) { void this.peers.get(slot)?.handle(data.rtc); return; }
    if (typeof data.emoji === 'string') { this.stage.react([...data.emoji].slice(0, 4).join(''), this.nameOf(slot)); return; }
    if (typeof data.paused === 'boolean') { if (slot === HOST || slot === this.partner) this.pausedBy = data.paused ? this.nameOf(slot) : ''; return; }
    if (this.hosting) {
      const member = this.room!.members.find((item) => item.slot === slot);
      if (member?.role === 'pad' && data.swap) this.stage.padSwap(slot);
      if (!member || member.role === 'pad') return;
      if (typeof data.ready === 'string') {
        this.ready.set(slot, data.ready);
        if (data.ready !== this.stage.game()?.file) return;
        this.stage.joined();
        if (member.role === 'play') { this.stage.tell(`${member.name} 加入了，你是 1P`); this.deal(); } else this.show(slot);
      } else if (data.again) { if (member.role === 'play') this.mend(); else this.show(slot); }
    } else if (slot === HOST && typeof data.choosing === 'boolean') {
      this.choosing = data.choosing;
      if (this.choosing) { this.sync = null; this.replay = null; online.gate = this.holding; }
    }
  }

  private tick(): void {
    if (!this.room) return;
    const partner = this.partner, running = this.stage.running();
    if (partner !== null) this.post(partner, encodePing(Kind.Ping, performance.now()));
    if (running !== this.wasRunning && online.gate) { this.wasRunning = running; this.link.send({ t: 'say', data: { paused: !running } }); }
  }
}
