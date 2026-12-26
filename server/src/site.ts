/**
 * 網站檔案與遊戲檔。整個網站都要登入才看得到，只有少數幾個檔案例外：
 * 手機手把那一頁、主畫面圖示，以及離線用的 sw.js。
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.glb': 'model/gltf-binary',
};
/** 檔名帶內容雜湊，內容不會變。 */
const HASHED = /^assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;
const FOREVER = 'private, max-age=31536000, immutable', CHECK = 'private, no-cache';
/** 網頁不准中途改內容：Cloudflare 會自己塞流量統計的程式進去。 */
const PAGE = `${CHECK}, no-transform`;

export interface GameEntry { file: string; rev: string; size: number }

export class Site {
  private readonly root: string;
  private readonly games: string;
  private readonly list = new Map<string, GameEntry>();
  private readonly open = new Set(['sw.js', 'manifest.webmanifest', 'robots.txt', 'pad.html']);
  private readonly tags = new Map<string, { stamp: string; tag: string }>();
  private readonly login: Buffer;

  constructor(root: string, games: string, login: string) {
    this.root = resolve(root);
    this.games = resolve(games);
    this.login = readFileSync(login);
    const { roms } = JSON.parse(readFileSync(join(this.root, 'roms.json'), 'utf8')) as { roms: GameEntry[] };
    for (const { file, rev, size } of roms) this.list.set(file, { file, rev, size });
    // 手把頁用到的程式和樣式也要讓沒登入的手機拿得到；清單就寫在那一頁裡。
    const pad = join(this.root, 'pad.html');
    if (existsSync(pad)) for (const [, path] of readFileSync(pad, 'utf8').matchAll(/(?:src|href)="\/(assets\/[^"?]+)"/g)) this.open.add(path!);
  }

  hasGame = (file: string): boolean => this.list.has(file);

  isOpen(path: string): boolean { return this.open.has(path) || /^assets\/icons\/[\w.-]+$/.test(path); }

  /** @param path 網址去掉開頭的 /，已經解碼 */
  serve(request: IncomingMessage, response: ServerResponse, path: string, query: URLSearchParams, signedIn: boolean): void {
    if (!signedIn && !this.isOpen(path)) { this.turnAway(request, response); return; }
    if (path.startsWith('roms/')) { this.serveGame(request, response, path.slice(5), query.get('v')); return; }
    // 朋友分享的 /g/代號/ 由大廳自己認（src/catalog/game-link.ts）。
    const name = path === '' || /^g\/[0-9a-z]{1,8}\/$/.test(path) ? 'index.html' : path;
    const file = resolve(this.root, name);
    if (!file.startsWith(this.root + sep) || name.split('/').some((part) => part.startsWith('.')) || /\.(?:br|gz|map)$/.test(name)) { missing(response); return; }
    this.send(request, response, file, HASHED.test(name) ? FOREVER : name.endsWith('.html') ? PAGE : CHECK);
  }

  /**
   * 沒登入：要看網頁的給登入頁，其他的只說不行。
   * 一定要回 401，不能轉址或回 200：離線功能會把 200 的內容當成遊戲存起來。
   */
  private turnAway(request: IncomingMessage, response: ServerResponse): void {
    const page = request.headers['sec-fetch-dest'] === 'document' || (request.headers.accept ?? '').includes('text/html');
    response.writeHead(401, { 'Content-Type': page ? TYPES['.html']! : 'text/plain; charset=utf-8', 'Cache-Control': page ? 'no-store, no-transform' : 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
    response.end(request.method === 'HEAD' ? undefined : page ? this.login : 'sign in first');
  }

  private serveGame(request: IncomingMessage, response: ServerResponse, file: string, rev: string | null): void {
    const game = this.list.get(file);
    if (!game) { missing(response); return; }
    // 舊的版本碼拿到新的內容時，不能讓瀏覽器一直留著。
    this.send(request, response, join(this.games, file), rev === game.rev ? FOREVER : CHECK, 'application/octet-stream');
  }

  private send(request: IncomingMessage, response: ServerResponse, file: string, cache: string, type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'): void {
    const info = statSync(file, { throwIfNoEntry: false });
    if (!info?.isFile()) { missing(response); return; }
    const accepts = String(request.headers['accept-encoding'] ?? '');
    let from = file, encoding = '';
    // 上傳前就壓縮好的那一份（deploy/deploy.sh）。
    for (const [name, suffix] of [['br', '.br'], ['gzip', '.gz']] as const) {
      if (accepts.includes(name) && existsSync(file + suffix)) { from = file + suffix; encoding = name; break; }
    }
    const tag = `"${this.tagOf(file, `${info.size}-${info.mtimeMs}`)}${encoding && `-${encoding}`}"`;
    const headers: Record<string, string | number> = { 'Content-Type': type, 'Cache-Control': cache, ETag: tag, Vary: 'Accept-Encoding' };
    // Cloudflare 可能把 ETag 改成弱的（W/ 開頭），比內容就好。
    if (String(request.headers['if-none-match'] ?? '').replace(/^W\//, '') === tag) { response.writeHead(304, headers); response.end(); return; }
    if (encoding) headers['Content-Encoding'] = encoding;
    headers['Content-Length'] = statSync(from).size;
    response.writeHead(200, headers);
    if (request.method === 'HEAD') { response.end(); return; }
    createReadStream(from).on('error', () => response.destroy()).pipe(response);
  }

  /** 遊戲檔用大小和時間就好；其他檔案小，算內容才不會因為重新上傳就變。 */
  private tagOf(file: string, stamp: string): string {
    const known = this.tags.get(file);
    if (known?.stamp === stamp) return known.tag;
    const tag = file.startsWith(this.games + sep) ? stamp.replace('.', '') : createHash('sha1').update(readFileSync(file)).digest('base64url').slice(0, 16);
    this.tags.set(file, { stamp, tag });
    return tag;
  }
}

export function missing(response: ServerResponse): void {
  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end('not found');
}
