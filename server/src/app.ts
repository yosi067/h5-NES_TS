/**
 * 整個伺服器：網站、遊戲檔、帳號、存檔、關卡、連線房間。
 */
import { mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { Accounts, SESSION_DAYS, Throttle, type User } from './accounts.ts';
import { type Database, openDatabase } from './db.ts';
import { MAX_SAVE, Saves } from './saves.ts';
import { Moments } from './moments.ts';
import { Rooms } from './rooms.ts';
import { Site } from './site.ts';

export interface Config {
  data: string; site: string; games: string; login: string; build: string;
  /** 對外的網址，例如 https://emu.example.com；會改資料的請求只收從這裡來的。 */
  origin: string;
  tls?: { cert: string; key: string };
  /** 測試用：斷線多久才算離開房間。 */
  comeback?: number;
}

export interface App { server: Server; db: Database; accounts: Accounts; rooms: Rooms; backup(): string; close(): Promise<void> }

class Refuse extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function createApp(config: Config): App {
  mkdirSync(config.data, { recursive: true });
  const db = openDatabase(join(config.data, 'emu.db'));
  const accounts = new Accounts(db), saves = new Saves(db), moments = new Moments(db), throttle = new Throttle();
  const site = new Site(config.site, config.games, config.login);
  const rooms = new Rooms({ hasGame: site.hasGame, build: config.build, comeback: config.comeback });
  const secure = config.origin.startsWith('https:');
  // __Host- 開頭的 cookie 只有這個網域能設，同網域的其他網站（例如 bunny）蓋不掉。
  const COOKIE = secure ? '__Host-h5emu' : 'h5emu';

  const tokenOf = (request: IncomingMessage): string | undefined => (request.headers.cookie ?? '').split(/;\s*/).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  // 主機只收 Cloudflare 來的連線，所以這個標頭可以相信；本機測試時沒有它。
  const addressOf = (request: IncomingMessage): string => String(request.headers['cf-connecting-ip'] ?? request.socket.remoteAddress ?? '');
  const setCookie = (response: ServerResponse, token: string, days: number): void => { response.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86_400}${secure ? '; Secure' : ''}`); };

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://x');
    let path: string;
    try { path = decodeURIComponent(url.pathname).slice(1); } catch { throw new Refuse(400, 'bad address'); }
    if (path.includes('\0')) throw new Refuse(400, 'bad address');
    for (const [name, value] of Object.entries({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN', 'X-Robots-Tag': 'noindex, nofollow',
      // 要登入才能看的東西，Cloudflare 一份都不能留。
      'Cloudflare-CDN-Cache-Control': 'no-store', ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    })) response.setHeader(name, value);
    const method = request.method ?? 'GET', reading = method === 'GET' || method === 'HEAD';
    // 別的網站不能借用玩家的登入來改資料。
    if (!reading && request.headers.origin !== config.origin) throw new Refuse(403, 'wrong origin');
    if (path === 'api/health') { reply(response, 200, `ok ${config.build}`); return; }
    const user = accounts.who(tokenOf(request));
    if (!path.startsWith('api/')) {
      if (!reading) throw new Refuse(405, 'read only');
      site.serve(request, response, path, url.searchParams, user !== null);
      return;
    }
    await api(`${method === 'HEAD' ? 'GET' : method} ${path.slice(4)}`, request, response, url.searchParams, user);
  }

  async function api(route: string, request: IncomingMessage, response: ServerResponse, query: URLSearchParams, user: User | null): Promise<void> {
    if (route === 'POST login') {
      const address = addressOf(request);
      if (throttle.blocked(address)) throw new Refuse(429, '試太多次了，過十分鐘再來');
      const { code, name } = await json(request);
      const result = accounts.enter(String(code ?? ''), String(name ?? ''));
      if (!result.ok) {
        if (result.why === 'code') throttle.miss(address);
        reply(response, 400, { why: result.why });
        return;
      }
      setCookie(response, result.token, SESSION_DAYS);
      reply(response, 200, { me: result.user });
      return;
    }
    if (!user) throw new Refuse(401, 'sign in first');
    switch (route) {
      case 'GET me': reply(response, 200, { me: user, build: config.build }); return;
      case 'POST logout': accounts.leave(tokenOf(request)!); setCookie(response, '', 0); reply(response, 200, {}); return;
      case 'POST device-code': reply(response, 200, { code: accounts.deviceCode(user.id) }); return;
      case 'POST invite': if (!user.admin) throw new Refuse(403, 'not allowed'); reply(response, 200, { code: accounts.invite() }); return;
      case 'GET saves': reply(response, 200, { saves: saves.latest(user.id) }); return;
      case 'GET saves/history': reply(response, 200, { saves: saves.history(user.id, query.get('key') ?? '') }); return;
      case 'GET saves/data': data(response, saves.read(user.id, Number(query.get('id')))); return;
      case 'PUT saves/data': {
        const result = saves.put(user.id, query.get('key') ?? '', Number(query.get('at')), query.get('hash') ?? '', await body(request, MAX_SAVE));
        reply(response, result.ok ? 200 : result.why === 'full' ? 507 : 400, result);
        if (result.ok && result.stored) rooms.notify(user.id, { t: 'saves' });
        return;
      }
      case 'GET room': { const room = rooms.peek(query.get('code') ?? '', user); if (!room) throw new Refuse(404, 'gone'); reply(response, 200, { room }); return; }
      case 'GET moments': reply(response, 200, { moments: moments.recent() }); return;
      case 'GET moment': { const moment = moments.get(query.get('id') ?? ''); if (!moment) throw new Refuse(404, 'gone'); reply(response, 200, { moment }); return; }
      case 'GET moment/data': data(response, moments.read(query.get('id') ?? '')); return;
      case 'POST moment': {
        // 前 4 個位元組是說明的長度，接著是說明（JSON），剩下的是壓縮過的遊戲狀態。
        const content = await body(request, 2 * 1024 * 1024), end = content.length > 4 ? 4 + content.readUInt32BE() : 0;
        const info = JSON.parse(content.subarray(4, end).toString()) as Record<string, string>;
        if (!site.hasGame(String(info.file))) throw new Refuse(400, 'unknown game');
        const id = moments.add(user.id, { file: String(info.file), core: String(info.core), parent: info.parent ? String(info.parent) : null, picture: String(info.picture) }, content.subarray(end));
        if (!id) throw new Refuse(400, 'bad moment');
        reply(response, 200, { id });
        rooms.notify(null, { t: 'moments' });
        return;
      }
      case 'DELETE moment': if (!moments.remove(query.get('id') ?? '', user.id)) throw new Refuse(404, 'gone'); reply(response, 200, {}); rooms.notify(null, { t: 'moments' }); return;
      default: throw new Refuse(404, 'not found');
    }
  }

  const listener = (request: IncomingMessage, response: ServerResponse): void => {
    answer(request, response).catch((error: unknown) => {
      if (!(error instanceof Refuse) && !(error instanceof SyntaxError)) console.error('[錯誤]', request.method, request.url?.split('?')[0], error);
      if (response.headersSent) { response.destroy(); return; }
      reply(response, error instanceof Refuse ? error.status : error instanceof SyntaxError ? 400 : 500, { error: error instanceof Refuse ? error.message : 'something went wrong' });
    });
  };
  const server = config.tls ? createSecureServer({ cert: readFileSync(config.tls.cert), key: readFileSync(config.tls.key) }, listener) as unknown as Server : createServer(listener);

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 3 * 1024 * 1024, perMessageDeflate: false });
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? '/', 'http://x'), pad = url.searchParams.get('pad') ?? '';
    const token = tokenOf(request), user = pad ? null : accounts.who(token);
    const status = url.pathname !== '/api/ws' ? 404 : request.headers.origin !== config.origin ? 403 : !user && !pad ? 401 : !rooms.canJoin(user, pad) ? 409 : 0;
    if (status) { socket.end(`HTTP/1.1 ${status} No\r\nConnection: close\r\n\r\n`); return; }
    sockets.handleUpgrade(request, socket, head, (ws) => rooms.connect(ws, user, pad, () => !user || accounts.who(token) !== null));
  });

  /** 線上熱備份：不停機，也不會抄到寫一半的資料庫。留最近 14 天。 */
  function backup(): string {
    const folder = join(config.data, 'backups'), name = `emu-${new Date().toISOString().slice(0, 10)}.db`, target = join(folder, name);
    mkdirSync(folder, { recursive: true });
    if (readdirSync(folder).includes(name)) unlinkSync(target);
    db.prepare('VACUUM INTO ?').run(target);
    for (const old of readdirSync(folder).filter((file) => /^emu-\d{4}-\d\d-\d\d\.db$/.test(file)).sort().slice(0, -14)) unlinkSync(join(folder, old));
    return target;
  }

  return {
    server, db, accounts, rooms, backup,
    close: () => new Promise((done) => {
      rooms.close();
      server.close(() => { db.close(); done(); });
      server.closeAllConnections();
    }),
  };
}

function reply(response: ServerResponse, status: number, content: object | string): void {
  const plain = typeof content === 'string';
  response.writeHead(status, { 'Content-Type': plain ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(plain ? content : JSON.stringify(content));
}

/** 資料庫裡是 gzip，瀏覽器收到時會自己解開。 */
function data(response: ServerResponse, zipped: Uint8Array | null): void {
  if (!zipped) throw new Refuse(404, 'gone');
  response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store', 'Content-Length': zipped.length });
  response.end(zipped);
}

async function body(request: IncomingMessage, limit: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > limit) throw new Refuse(413, 'too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function json(request: IncomingMessage): Promise<Record<string, unknown>> {
  const value: unknown = JSON.parse((await body(request, 4096)).toString() || '{}');
  if (!value || typeof value !== 'object') throw new Refuse(400, 'bad request');
  return value as Record<string, unknown>;
}
