// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const SCOPE = 'https://example.test/app/';
const RUNTIME = 'h5emu-runtime-v1';
const GAMES = 'h5emu-games-v1';
const MB = 1024 * 1024;
const source = readFileSync('public/sw.js', 'utf8');

type Match = { ignoreSearch?: boolean };
const hrefOf = (key: string | { url: string }) => new URL(typeof key === 'string' ? key : key.url, SCOPE).href;
const bare = (href: string) => href.split('?')[0];

/** 夠用的 Cache Storage：依放進去的順序記住每一份。 */
class FakeCache {
  readonly entries = new Map<string, Response>();
  private find(key: string | { url: string }, { ignoreSearch = false }: Match = {}): string | undefined {
    const href = hrefOf(key);
    return [...this.entries.keys()].find((item) => (ignoreSearch ? bare(item) === bare(href) : item === href));
  }
  async match(key: string | { url: string }, options?: Match) { return this.entries.get(this.find(key, options) ?? '')?.clone(); }
  async put(key: string | { url: string }, response: Response) {
    const href = hrefOf(key), copy = new Response(await response.arrayBuffer(), { headers: response.headers });
    this.entries.delete(href);
    this.entries.set(href, copy);
  }
  async delete(key: string | { url: string }, options?: Match) { return this.entries.delete(this.find(key, options) ?? ''); }
  async keys() { return [...this.entries.keys()].map((url) => ({ url })); }
}

const revOf = (body: string) => createHash('sha1').update(body).digest('hex').slice(0, 10);

function start(options: { quota?: number; pages?: number } = {}) {
  const stores = new Map<string, FakeCache>();
  const store = (name: string) => stores.get(name) ?? stores.set(name, new FakeCache()).get(name)!;
  const caches = {
    open: async (name: string) => store(name),
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (key: string | { url: string }, match?: Match) => {
      for (const cache of stores.values()) {
        const found = await cache.match(key, match);
        if (found) return found;
      }
      return undefined;
    },
  };
  /** 伺服器上的檔案：路徑 → 內容，以及它自稱的大小。 */
  const server = new Map<string, { body: string; size?: number }>();
  const network = { online: true, broken: false, asked: [] as string[] };
  const fetch = async (target: string | URL | { url: string }) => {
    const href = target instanceof URL ? target.href : hrefOf(target), path = decodeURIComponent(bare(href).slice(SCOPE.length));
    network.asked.push(path);
    if (!network.online) throw new TypeError('Failed to fetch');
    if (network.broken) return Object.defineProperty(new Response('502', { status: 502 }), 'type', { value: 'basic' });
    const file = server.get(path);
    const response = new Response(file?.body ?? '沒有這個檔案', { status: file ? 200 : 404, headers: file?.size ? { 'content-length': String(file.size) } : {} });
    return Object.defineProperty(response, 'type', { value: 'basic' });
  };
  const handlers: Record<string, (event: unknown) => void> = {};
  const claim = vi.fn(async () => undefined);
  const worker = {
    registration: { scope: SCOPE },
    location: new URL(SCOPE),
    addEventListener: (kind: string, handler: (event: unknown) => void) => { handlers[kind] = handler; },
    skipWaiting: vi.fn(),
    clients: { claim, matchAll: async () => Array.from({ length: options.pages ?? 1 }, () => ({ frameType: 'top-level' })) },
  };
  const navigator = { storage: { estimate: async () => ({ quota: options.quota ?? 10_000 * MB }) } };
  new Function('self', 'caches', 'fetch', 'navigator', source)(worker, caches, fetch, navigator);

  const waits: Promise<unknown>[] = [];
  const waitUntil = (job: Promise<unknown>) => { waits.push(job); };
  const settle = async () => { while (waits.length) await waits.shift(); };
  /** 頁面要一個檔案；沒有被接手時回傳 null。 */
  const get = async (path: string, init: { method?: string; range?: boolean } = {}): Promise<string | null> => {
    let answer: Promise<Response> | null = null;
    const request = { url: SCOPE + path, method: init.method ?? 'GET', mode: 'cors', headers: new Headers(init.range ? { range: 'bytes=0-9' } : {}) };
    handlers.fetch({ request, waitUntil, respondWith: (job: Promise<Response>) => { answer = job; } });
    if (!answer) return null;
    try {
      return await (await (answer as Promise<Response>)).text();
    } finally {
      await settle();
    }
  };
  const tidy = async (entry: string) => { handlers.message({ data: { type: 'tidy', entry }, waitUntil }); await settle(); };
  const activate = async () => { handlers.activate({ waitUntil }); await settle(); };
  const held = (name: string) => [...store(name).entries.keys()].map((href) => decodeURIComponent(href.slice(SCOPE.length))).filter((path) => !path.startsWith('__offline/')).sort();
  return { server, network, store, caches, get, tidy, activate, held };
}

describe('離線副本', () => {
  let now = 1_000_000;
  beforeEach(() => {
    now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now += 1000);
  });

  it('玩過的遊戲不再下載，換了內容才重抓並丟掉舊的', async () => {
    const app = start();
    app.server.set('roms/越南大戰.zip', { body: '第一版' });
    const first = `roms/${encodeURIComponent('越南大戰.zip')}?v=${revOf('第一版')}`;
    expect(await app.get(first)).toBe('第一版');
    expect(await app.get(first)).toBe('第一版');
    expect(app.network.asked).toEqual(['roms/越南大戰.zip']);

    app.server.set('roms/越南大戰.zip', { body: '第二版' });
    expect(await app.get(`roms/${encodeURIComponent('越南大戰.zip')}?v=${revOf('第二版')}`)).toBe('第二版');
    expect(app.held(GAMES)).toEqual([`roms/越南大戰.zip?v=${revOf('第二版')}`]);
  });

  it('沿用舊版網站存下的遊戲；內容不同就重新下載', async () => {
    const app = start();
    for (const [name, body] of [['same.zip', '一樣'], ['changed.zip', '舊的']]) await app.store(RUNTIME).put(`${SCOPE}roms/${name}`, new Response(body));
    app.server.set('roms/changed.zip', { body: '新的' });
    expect(await app.get(`roms/same.zip?v=${revOf('一樣')}`)).toBe('一樣');
    expect(await app.get(`roms/changed.zip?v=${revOf('新的')}`)).toBe('新的');
    expect(app.network.asked).toEqual(['roms/changed.zip']);
    expect(app.held(GAMES)).toHaveLength(2);
    expect(app.held(RUNTIME)).toEqual([]);
  });

  it('沒有網路時照樣能玩，連舊內容也可以', async () => {
    const app = start();
    app.server.set('roms/a.zip', { body: '玩過的' });
    await app.get(`roms/a.zip?v=${revOf('玩過的')}`);
    app.network.online = false;
    expect(await app.get(`roms/a.zip?v=${revOf('玩過的')}`)).toBe('玩過的');
    expect(await app.get('roms/a.zip?v=0000000000')).toBe('玩過的');
    await expect(app.get('roms/b.zip?v=0000000000')).rejects.toThrow('Failed to fetch');
  });

  it('遊戲副本超過上限時先丟最久沒玩的，正要玩的一定留著', async () => {
    const app = start();
    for (const name of ['a', 'b', 'c', 'd']) app.server.set(`roms/${name}.zip`, { body: name, size: name === 'd' ? 90 * MB : 150 * MB });
    const url = (name: string) => `roms/${name}.zip?v=${revOf(name)}`;
    // 自稱超過 96 MiB 的不存。
    await app.get(url('a'));
    expect(app.held(GAMES)).toEqual([]);

    for (const name of ['a', 'b', 'c', 'e', 'f']) app.server.set(`roms/${name}.zip`, { body: name, size: 90 * MB });
    for (const name of ['a', 'b', 'c', 'd']) await app.get(url(name));
    expect(app.held(GAMES)).toHaveLength(4);
    // a 又玩了一次，輪到 b 最久沒玩。
    await app.get(url('a'));
    await app.get(url('e'));
    expect(app.held(GAMES)).toEqual(['a', 'c', 'd', 'e'].map(url));

    const small = start({ quota: 120 * MB });
    small.server.set('roms/a.zip', { body: 'a', size: 90 * MB });
    small.server.set('roms/b.zip', { body: 'b', size: 30 * MB });
    await small.get(url('a'));
    expect(small.held(GAMES)).toEqual([url('a')]);
    await small.get(url('b'));
    expect(small.held(GAMES)).toEqual([url('b')]);
  });

  it('兩款同時下載時都記得住', async () => {
    const app = start();
    for (const name of ['a', 'b', 'c']) app.server.set(`roms/${name}.zip`, { body: name });
    await Promise.all(['a', 'b', 'c'].map((name) => app.get(`roms/${name}.zip?v=${revOf(name)}`)));
    const ledger = await (await app.store(GAMES).match('__offline/games.json'))!.json() as Record<string, { size: number }>;
    expect(Object.keys(ledger)).toHaveLength(3);
  });

  it('其他檔案照舊：網路優先，離線才用副本；檔名帶雜湊的用副本', async () => {
    const app = start();
    app.server.set('roms.json', { body: '一' });
    app.server.set('assets/main-abcdefgh.js', { body: '程式' });
    expect(await app.get('roms.json')).toBe('一');
    app.server.set('roms.json', { body: '二' });
    expect(await app.get('roms.json')).toBe('二');
    app.network.online = false;
    expect(await app.get('roms.json')).toBe('二');
    app.network.online = true;
    // 伺服器正在重開，回的是 502：也用副本；沒有副本的照實回報，也不會把錯誤頁存起來。
    app.network.broken = true;
    expect(await app.get('roms.json')).toBe('二');
    expect(await app.get('game-metadata.json')).toBe('502');
    app.network.broken = false;
    expect(await app.get('roms.json')).toBe('二');
    expect(app.held(RUNTIME)).toEqual(['roms.json']);
    app.network.asked.length = 0;
    await app.get('assets/main-abcdefgh.js');
    await app.get('assets/main-abcdefgh.js');
    expect(app.network.asked).toEqual(['assets/main-abcdefgh.js']);
    expect(await app.get('roms.json', { method: 'POST' })).toBeNull();
    expect(await app.get('roms/a.zip?v=1', { range: true })).toBeNull();
    expect(await app.get('assets/main-abcdefgh.js.map')).toBeNull();
  });

  describe('改版後清理', () => {
    const entry = 'assets/main-newnewnew.js';
    async function updated(options: { pages?: number } = {}) {
      const app = start(options);
      const runtime = app.store(RUNTIME);
      for (const path of ['', 'roms.json', entry, 'assets/main-oldoldold.js', 'assets/covers/old.jpg', 'roms/kept.zip', 'roms/removed.zip']) await runtime.put(SCOPE + path, new Response(path || '首頁'));
      app.server.set('roms/removed2.zip', { body: '下架' });
      await app.get(`roms/removed2.zip?v=${revOf('下架')}`);
      app.server.set('offline.json', { body: JSON.stringify(['index.html', 'roms.json', entry, 'roms/kept.zip']) });
      app.network.asked.length = 0;
      return app;
    }

    it('只清掉這一版沒有的檔案，而且每一版只做一次', async () => {
      const app = await updated();
      await app.tidy(entry);
      expect(app.held(RUNTIME)).toEqual(['', entry, 'roms.json', 'roms/kept.zip']);
      expect(app.held(GAMES)).toEqual([]);
      await app.tidy(entry);
      expect(app.network.asked).toEqual(['offline.json']);
    });

    it('還有別的分頁開著、清單對不上或拿不到時都不動', async () => {
      const busy = await updated({ pages: 2 }), before = busy.held(RUNTIME);
      await busy.tidy(entry);
      expect(busy.held(RUNTIME)).toEqual(before);

      const mixed = await updated();
      await mixed.tidy('assets/main-oldoldold.js');
      expect(mixed.held(RUNTIME)).toEqual(before);

      for (const body of ['<!DOCTYPE html>', '[]']) {
        const broken = await updated();
        broken.server.set('offline.json', { body });
        await broken.tidy(entry);
        expect(broken.held(RUNTIME)).toEqual(before);
        expect(broken.held(GAMES)).toHaveLength(1);
      }
    });

    it('舊版網站存的遊戲也算在上限裡，先存的先丟', async () => {
      const app = start();
      const names = ['a', 'b', 'c', 'd', 'e', 'f'];
      for (const name of names) await app.store(RUNTIME).put(`${SCOPE}roms/${name}.zip`, new Response(name, { headers: { 'content-length': String(90 * MB) } }));
      app.server.set('offline.json', { body: JSON.stringify([entry, ...names.map((name) => `roms/${name}.zip`)]) });
      await app.tidy(entry);
      expect(app.held(RUNTIME)).toEqual(['c', 'd', 'e', 'f'].map((name) => `roms/${name}.zip`));
    });

    it('啟用新版時兩種副本都留著，更舊的才刪', async () => {
      const app = await updated();
      app.store('h5emu-runtime-v0');
      app.store('別的網站');
      await app.activate();
      expect((await app.caches.keys()).sort()).toEqual([GAMES, RUNTIME, '別的網站'].sort());
    });
  });
});
