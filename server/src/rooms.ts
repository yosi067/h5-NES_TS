/**
 * 房間與「誰在線上」：伺服器只負責轉送，遊戲在玩家自己的裝置上跑。
 *
 * 文字訊息是 JSON，管進出房間；二進位訊息是按鍵和遊戲狀態，第一個位元組寫要給幾號位子，
 * 轉送時換成是幾號送的，內容不看也不改。
 */
import { randomBytes } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { User } from './accounts.ts';
import { newCode } from './db.ts';

/** alone：這款不能連線。 */
export interface Game { file: string; title: string; system: string; alone: boolean }
type Role = 'host' | 'play' | 'watch' | 'pad';

interface Member { slot: number; key: string; role: Role; user: number | null; name: string; client: Client | null; timer: NodeJS.Timeout | null }
interface Room { code: string; pad: string; game: Game; build: string; members: Map<number, Member> }
interface Client {
  socket: WebSocket; user: User | null; room: Room | null; member: Member | null; playing: Game | null;
  alive: boolean; messages: number; bytes: number;
  /** 上次敲門的時間，不能一直敲。 */
  knocked: number;
  /** 還登入著嗎。 */
  welcome(): boolean;
}

const LIMIT: Record<Role, number> = { host: 1, play: 1, watch: 8, pad: 4 };
/** 斷線的人這段時間內回得來，位子還在。 */
const COMEBACK = 30_000;
/** 房主多等這麼多倍：把連結貼給朋友時，手機會把網頁停在背景好幾分鐘。 */
const HOST_PATIENCE = 20;
const PER_USER = 8, TOTAL = 300;
/** 每秒最多幾則、多少資料；正常連線約 70 則。 */
const MESSAGES = 400, BYTES = 4 * 1024 * 1024;
/** 對方收得慢、塞了這麼多還沒送出去，就先不送按鍵（下一則會補上）。 */
const CLOGGED = 512 * 1024;

const text = (value: unknown, max: number): string => (typeof value === 'string' && value.length <= max ? value : '');

export class Rooms {
  private readonly clients = new Set<Client>();
  private readonly rooms = new Map<string, Room>();
  private readonly pads = new Map<string, Room>();
  private readonly hasGame: (file: string) => boolean;
  private readonly build: string;
  private readonly comeback: number;
  private readonly heart: NodeJS.Timeout;
  private readonly meter: NodeJS.Timeout;
  private announcing: NodeJS.Timeout | null = null;

  constructor(options: { hasGame(file: string): boolean; build: string; comeback?: number }) {
    this.hasGame = options.hasGame;
    this.build = options.build;
    this.comeback = options.comeback ?? COMEBACK;
    this.heart = setInterval(() => this.beat(), 25_000);
    this.meter = setInterval(() => { for (const client of this.clients) client.messages = client.bytes = 0; }, 1000);
  }

  /** @param pad 掃描 QR code 來當手把的手機，不用登入，只能進那一個房間 */
  canJoin(user: User | null, pad: string): boolean {
    if (this.clients.size >= TOTAL) return false;
    if (!user) return this.pads.has(pad);
    return [...this.clients].filter((client) => client.user?.id === user.id).length < PER_USER;
  }

  connect(socket: WebSocket, user: User | null, pad: string, welcome: () => boolean = () => true): void {
    const client: Client = { socket, user, room: null, member: null, playing: null, alive: true, messages: 0, bytes: 0, knocked: 0, welcome };
    this.clients.add(client);
    socket.on('pong', () => { client.alive = true; });
    socket.on('error', () => socket.terminate());
    socket.on('close', () => this.gone(client));
    socket.on('message', (data, binary) => {
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      client.bytes += bytes.length;
      if (++client.messages > MESSAGES || client.bytes > BYTES) { socket.close(1008, 'too fast'); return; }
      try { if (binary) this.relay(client, bytes); else this.handle(client, bytes); } catch { socket.close(1003, 'bad message'); }
    });
    if (user) {
      send(client, { t: 'hi', me: { id: user.id, name: user.name, admin: user.admin }, build: this.build, friends: this.friends() });
      this.announce();
    } else {
      const room = this.pads.get(pad);
      if (room) this.enter(client, room, 'pad'); else socket.close(1000, 'no room');
    }
  }

  private handle(client: Client, bytes: Buffer): void {
    if (bytes.length > 64 * 1024) throw new Error('too long');
    const message = JSON.parse(bytes.toString()) as Record<string, unknown>;
    const { room, member } = client;
    switch (message.t) {
      // 量來回多久，也順便確認這條連線還活著。
      case 'echo': send(client, { t: 'echo', at: message.at }); return;
      case 'playing': {
        client.playing = this.game(message.game);
        // 房主換了一款，房間跟著換。不能連線的不換，朋友在原地等他玩下一款。
        if (room && member?.role === 'host' && client.playing && !client.playing.alone) { room.game = client.playing; this.tell(room); }
        this.announce();
        return;
      }
      case 'open': {
        const game = this.game(message.game);
        if (!client.user || room || !game) return;
        const next: Room = { code: this.freeCode(text(message.wish, 4)), pad: randomBytes(9).toString('base64url'), game, build: text(message.build, 40), members: new Map() };
        this.rooms.set(next.code, next);
        this.pads.set(next.pad, next);
        this.enter(client, next, 'host');
        return;
      }
      case 'join': {
        if (!client.user || room) return;
        const next = this.rooms.get(text(message.code, 8).toUpperCase());
        if (!next) { send(client, { t: 'sorry', why: 'gone' }); return; }
        // 兩邊程式不同版，跑出來的結果可能不一樣。
        if (next.build !== text(message.build, 40)) { send(client, { t: 'sorry', why: 'version' }); return; }
        this.enter(client, next, message.role === 'watch' ? 'watch' : 'play');
        return;
      }
      case 'back': {
        const next = this.rooms.get(text(message.code, 8));
        const mine = next && [...next.members.values()].find((item) => item.key === message.key);
        if (!next || !mine || room) { send(client, { t: 'sorry', why: 'gone' }); return; }
        if (mine.timer) clearTimeout(mine.timer);
        mine.timer = null;
        // 舊的連線可能還沒發現自己斷了。
        const old = mine.client;
        if (old) { old.room = old.member = null; old.socket.terminate(); }
        this.sit(client, next, mine);
        return;
      }
      case 'leave': if (room && member) this.remove(room, member); return;
      // 朋友正在自己玩：先問問能不能加入。
      case 'knock': {
        if (!client.user || Date.now() - client.knocked < 2000) return;
        client.knocked = Date.now();
        const from = { id: client.user.id, name: client.user.name }, want = message.want === 'watch' ? 'watch' : 'play';
        for (const other of this.clients) if (other.user?.id === message.user && other.playing && !(other.member && other.member.role !== 'host')) send(other, { t: 'knock', from, want });
        return;
      }
      case 'answer': {
        if (!client.user) return;
        const from = { id: client.user.id, name: client.user.name }, code = member?.role === 'host' && message.yes === true ? room!.code : null;
        for (const other of this.clients) if (other.user?.id === message.user) send(other, { t: 'answer', from, code });
        return;
      }
      case 'to': {
        const target = room?.members.get(Number(message.slot))?.client;
        if (member && target) send(target, { t: 'from', slot: member.slot, data: message.data });
        return;
      }
      case 'say': {
        if (room && member) for (const other of room.members.values()) if (other !== member && other.client) send(other.client, { t: 'from', slot: member.slot, data: message.data });
        return;
      }
      default:
    }
  }

  private relay({ room, member }: Client, bytes: Buffer): void {
    if (!room || !member || bytes.length < 2) return;
    const target = room.members.get(bytes[0]!)?.client;
    if (!target || target.member === member) return;
    bytes[0] = member.slot;
    // 按鍵每一則都帶著對方還沒收到的那幾格，少送一則沒關係；遊戲狀態很大，一定要送到。
    if (bytes.length > 1024 || target.socket.bufferedAmount < CLOGGED) target.socket.send(bytes, { binary: true });
  }

  private game(value: unknown): Game | null {
    const { file, title, system, alone } = (value ?? {}) as Record<string, unknown>;
    const game = { file: text(file, 200), title: text(title, 100), system: text(system, 12), alone: alone === true };
    return game.file && this.hasGame(game.file) ? game : null;
  }

  /** @param wish 伺服器重新啟動之前用的代碼：連結已經傳給朋友了，盡量給回同一個 */
  private freeCode(wish: string): string {
    if (/^[2-9A-Z]{4}$/.test(wish) && !this.rooms.has(wish)) return wish;
    for (;;) { const code = newCode(4); if (!this.rooms.has(code)) return code; }
  }

  private enter(client: Client, room: Room, role: Role): void {
    // 重新整理網頁的人：他自己剛剛那個位子還留著，讓給現在的他。
    if (client.user) for (const old of room.members.values()) if (old.user === client.user.id && !old.client && old.role !== 'host') this.remove(room, old);
    if ([...room.members.values()].filter((item) => item.role === role).length >= LIMIT[role]) { send(client, { t: 'sorry', why: 'full' }); if (role === 'pad') client.socket.close(1000, 'full'); return; }
    let slot = 0;
    while (room.members.has(slot)) slot++;
    const member: Member = { slot, key: randomBytes(12).toString('base64url'), role, user: client.user?.id ?? null, name: client.user?.name ?? '手把', client: null, timer: null };
    room.members.set(slot, member);
    this.sit(client, room, member);
  }

  private sit(client: Client, room: Room, member: Member): void {
    client.room = room;
    client.member = member;
    member.client = client;
    send(client, { t: 'room', code: room.code, key: member.key, slot: member.slot, role: member.role, game: room.game, members: this.list(room), ...(member.role === 'host' ? { pad: room.pad } : {}) });
    this.tell(room);
    this.announce();
  }

  private list(room: Room) {
    return [...room.members.values()].map(({ slot, role, name, client }) => ({ slot, role, name, here: client !== null }));
  }

  private tell(room: Room): void {
    const message = { t: 'members', game: room.game, members: this.list(room) };
    for (const { client } of room.members.values()) if (client) send(client, message);
  }

  private remove(room: Room, member: Member): void {
    if (member.timer) clearTimeout(member.timer);
    room.members.delete(member.slot);
    if (member.client) { member.client.room = member.client.member = null; send(member.client, { t: 'left' }); }
    if (member.role === 'host') {
      this.rooms.delete(room.code);
      this.pads.delete(room.pad);
      for (const other of room.members.values()) {
        if (other.timer) clearTimeout(other.timer);
        if (other.client) { other.client.room = other.client.member = null; send(other.client, { t: 'closed' }); }
      }
      room.members.clear();
    } else this.tell(room);
    this.announce();
  }

  private gone(client: Client): void {
    this.clients.delete(client);
    const { room, member } = client;
    if (room && member?.client === client) {
      member.client = null;
      if (member.role === 'pad') this.remove(room, member);
      else {
        member.timer = setTimeout(() => this.remove(room, member), this.comeback * (member.role === 'host' ? HOST_PATIENCE : 1));
        this.tell(room);
      }
    }
    this.announce();
  }

  /** 每個人只列一次：開了好幾個分頁時，挑正在房間裡或正在玩的那一個。 */
  private friends() {
    const people = new Map<number, { id: number; name: string; game: Game | null; room: string | null; open: boolean }>();
    for (const { user, room, member, playing } of this.clients) {
      if (!user) continue;
      const hosting = room && member?.role === 'host' ? room : null, known = people.get(user.id);
      const entry = { id: user.id, name: user.name, game: playing ?? room?.game ?? null, room: hosting?.code ?? null, open: hosting ? ![...hosting.members.values()].some(({ role }) => role === 'play') : false };
      if (!known || (entry.room && !known.room) || (entry.game && !known.game)) people.set(user.id, entry);
    }
    return [...people.values()];
  }

  private announce(): void {
    this.announcing ??= setTimeout(() => {
      this.announcing = null;
      const message = JSON.stringify({ t: 'friends', friends: this.friends() });
      for (const { user, socket } of this.clients) if (user && socket.readyState === 1) socket.send(message);
    }, 250);
  }

  /** 這個房間是誰開的、在玩什麼、還能不能加入一起玩。 */
  peek(code: string, user: User): { code: string; name: string; game: Game; open: boolean } | null {
    const room = this.rooms.get(code.toUpperCase()), members = [...room?.members.values() ?? []];
    return room ? { code: room.code, name: members.find(({ role }) => role === 'host')?.name ?? '', game: room.game, open: !members.some((member) => member.role === 'play' && (member.client || member.user !== user.id)) } : null;
  }

  /** 通知一個人的每台裝置，或所有登入的人。 */
  notify(user: number | null, message: object): void {
    for (const client of this.clients) if (client.user && (user === null || client.user.id === user)) send(client, message);
  }

  /** 沒有回應的，和已經登出、被請出去的，都斷開。 */
  beat(): void {
    for (const client of this.clients) {
      if (!client.alive || !client.welcome()) { client.socket.terminate(); continue; }
      client.alive = false;
      client.socket.ping();
    }
  }

  close(): void {
    clearInterval(this.heart);
    clearInterval(this.meter);
    if (this.announcing) clearTimeout(this.announcing);
    for (const room of this.rooms.values()) for (const { timer } of room.members.values()) if (timer) clearTimeout(timer);
    // 1012：伺服器正在重新啟動，瀏覽器會自己連回來。
    for (const { socket } of this.clients) socket.close(1012, 'restart');
  }
}

function send({ socket }: Client, message: object): void {
  if (socket.readyState === 1) socket.send(JSON.stringify(message));
}

