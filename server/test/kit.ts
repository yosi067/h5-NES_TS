/** 測試共用：在暫存資料夾開一個完整的伺服器，走真的 HTTP 和 WebSocket。 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { type App, createApp } from '../src/app.ts';

export interface Player { name: string; cookie: string; fetch(path: string, init?: RequestInit): Promise<Response>; connect(query?: string): Promise<Line> }

export const ORIGIN = 'http://site.test';

/** 一條 WebSocket 連線；收到的訊息照順序排著等人來拿。 */
export class Line {
  readonly inbox: Array<Record<string, any> | Buffer> = [];
  private waiting: (() => void) | null = null;
  closed: number | null = null;
  readonly socket: WebSocket;

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on('message', (data, binary) => { this.inbox.push(binary ? data as Buffer : JSON.parse(String(data))); this.waiting?.(); });
    socket.on('close', (code) => { this.closed = code; this.waiting?.(); });
  }

  send(message: object | Uint8Array): void { this.socket.send(message instanceof Uint8Array ? message : JSON.stringify(message)); }

  /** 等到符合的訊息；前面不符合的丟掉。 */
  async next(want: string | ((message: any) => boolean), patience = 2000): Promise<any> {
    const fits = (message: any): boolean => typeof want === 'string' ? message.t === want : want(message);
    const deadline = Date.now() + patience;
    for (;;) {
      while (this.inbox.length) { const message = this.inbox.shift()!; if (fits(message)) return message; }
      const left = deadline - Date.now();
      if (left <= 0 || this.closed !== null) throw new Error(`沒等到 ${want}${this.closed !== null ? `（連線已關閉 ${this.closed}）` : ''}`);
      await new Promise<void>((done) => { const timer = setTimeout(done, left); this.waiting = () => { clearTimeout(timer); done(); }; });
      this.waiting = null;
    }
  }
}

export interface Kit { app: App; base: string; data: string; site: string; join(name: string, admin?: boolean): Promise<Player>; guest(init?: { cookie?: string }): Player; stop(): Promise<void> }

export async function start(comeback = 200): Promise<Kit> {
  const root = mkdtempSync(join(tmpdir(), 'h5emu-')), site = join(root, 'site'), games = join(root, 'games'), data = join(root, 'data');
  for (const folder of [join(site, 'assets/icons'), join(site, '.hidden'), games]) mkdirSync(folder, { recursive: true });
  const put = (path: string, text: string): void => writeFileSync(join(site, path), text);
  put('index.html', '<!DOCTYPE html>大廳');
  put('pad.html', '<!DOCTYPE html><script type="module" crossorigin src="/assets/pad-AbCdEf12.js"></script>');
  put('assets/pad-AbCdEf12.js', 'pad');
  put('assets/main-AbCdEf12.js', 'main');
  put('assets/main-AbCdEf12.js.br', 'br!');
  put('assets/main-AbCdEf12.js.map', 'map');
  put('assets/icons/icon.png', 'png');
  put('sw.js', 'sw');
  put('.hidden/secret', 'secret');
  put('roms.json', JSON.stringify({ roms: [{ file: '雪人+兄弟.zip', name: '雪人兄弟', system: 'nes', rev: 'aaaa', size: 4 }] }));
  writeFileSync(join(games, '雪人+兄弟.zip'), 'game');
  writeFileSync(join(games, 'unlisted.zip'), 'no');
  const app = createApp({ data, site, games, origin: ORIGIN, build: 'b1', comeback, login: join(import.meta.dirname, '../pages/login.html') });
  await new Promise<void>((done) => app.server.listen(0, '127.0.0.1', done));
  const { port } = app.server.address() as AddressInfo, base = `http://127.0.0.1:${port}`;
  const guest = ({ cookie = '' } = {}, name = ''): Player => ({
    name, cookie,
    fetch: (path, init = {}) => fetch(base + path, { redirect: 'manual', ...init, headers: { cookie, origin: ORIGIN, ...init.headers } }),
    connect: (query = '') => new Promise((done, fail) => {
      const socket = new WebSocket(`${base.replace('http', 'ws')}/api/ws${query}`, { origin: ORIGIN, headers: { cookie } }), line = new Line(socket);
      socket.on('open', () => done(line));
      socket.on('error', fail);
    }),
  });
  return {
    app, base, data, site,
    guest: (init) => guest(init),
    async join(name, admin = false) {
      const response = await guest().fetch('/api/login', { method: 'POST', body: JSON.stringify({ code: app.accounts.invite(admin), name }) });
      if (!response.ok) throw new Error(`${name} 進不來：${await response.text()}`);
      return guest({ cookie: response.headers.getSetCookie()[0]!.split(';')[0]! }, name);
    },
    async stop() { await app.close(); rmSync(root, { recursive: true, force: true }); },
  };
}
