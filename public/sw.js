/*
 * H5-EMU 離線支援。
 *
 * 策略：
 * - 內容不會變的檔案「副本優先」：帶內容指紋的遊戲檔（roms/…?v=…），以及檔名含雜湊的 /assets/。
 *   玩過的遊戲因此不用再下載一次；內容換了，指紋和網址就跟著換，不會拿到舊的。
 * - 其餘請求「網路優先」：有網路時行為與沒有 Service Worker 完全相同，只是順手存一份副本；
 *   離線或伺服器無回應時才改用副本。玩過的遊戲（ROM、核心、封面）因此可以離線再玩。
 * - 遊戲副本合計有上限，滿了先丟最久沒玩的；網站改版後，新版用不到的舊檔案也會清掉。
 *   玩家的存檔不放在這裡，怎麼清都不會動到。
 * - 不處理跨網域、非 GET、Range 請求；不快取超過 96 MiB 的回應。
 */
const RUNTIME_CACHE = 'h5emu-runtime-v1';
/** 遊戲檔另外放，才算得出總共佔了多少。 */
const GAME_CACHE = 'h5emu-games-v1';
const MAX_CACHEABLE_BYTES = 96 * 1024 * 1024;
/** 遊戲副本合計的上限；空間小的裝置再少一點，見 gameAllowance。 */
const GAME_LIMIT_BYTES = 400 * 1024 * 1024;
const SCOPE = self.registration.scope;
const SCOPE_PATH = new URL(SCOPE).pathname;
const HASHED_ASSET = /\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css|wasm|woff2?|png|svg|jpg|webp)$/;
/** 自己記的兩筆資料，和副本放在一起：每款遊戲多大、上次什麼時候玩；已經清理過的是哪一版網站。 */
const NOTES = '__offline/';
const LEDGER_URL = new URL(`${NOTES}games.json`, SCOPE).href;
const TIDIED_URL = new URL(`${NOTES}tidied.txt`, SCOPE).href;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('h5emu-') && key !== RUNTIME_CACHE && key !== GAME_CACHE)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function isCacheable(response) {
  if (!response || response.status !== 200 || response.type !== 'basic') return false;
  const length = Number(response.headers.get('content-length') || '0');
  return !(length > MAX_CACHEABLE_BYTES);
}

async function putInCache(request, response) {
  try {
    const cache = await caches.open(RUNTIME_CACHE);
    await cache.put(request, response);
  } catch {
    // 空間不足等錯誤只影響離線副本，不影響遊戲。
  }
}

/** 拿不到新的時候用的副本；沒有存過的網頁就給首頁。 */
async function savedCopy(request) {
  const cached = await caches.match(request);
  if (cached || request.mode !== 'navigate') return cached;
  return await caches.match(SCOPE_PATH) || caches.match(`${SCOPE_PATH}index.html`);
}

async function networkFirst(event) {
  const { request } = event;
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const copy = await savedCopy(request);
    if (copy) return copy;
    throw error;
  }
  if (isCacheable(response)) event.waitUntil(putInCache(request, response.clone()));
  // 伺服器壞了或正在重開：網站前面的 Cloudflare 會回 5xx，和連不上是一樣的。
  return response.status >= 500 ? await savedCopy(request) || response : response;
}

async function cacheFirst(event) {
  const cached = await caches.match(event.request);
  if (cached) return cached;
  const response = await fetch(event.request);
  if (isCacheable(response)) event.waitUntil(putInCache(event.request, response.clone()));
  return response;
}

// ---- 遊戲檔 ----

/** 網址相對於網站的路徑，例如 roms/小精靈.zip。 */
function pathOf(href) {
  const path = new URL(href).pathname.slice(SCOPE_PATH.length);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function isVersionedGame(url) {
  return url.pathname.startsWith(`${SCOPE_PATH}roms/`) && url.searchParams.has('v');
}

async function gameFirst(event, url) {
  let cache = null;
  try {
    cache = await caches.open(GAME_CACHE);
    const copy = await cache.match(url.href) || await adoptOldCopy(event, cache, url);
    if (copy) {
      event.waitUntil(noteGame(url.href));
      return copy;
    }
  } catch {
    // 副本讀不出來（例如無痕模式）：照常從網路下載。
  }
  try {
    const response = await fetch(event.request);
    if (cache && isCacheable(response)) event.waitUntil(keepGame(cache, url, response.clone()));
    return response;
  } catch (error) {
    // 連不上網路時，同一款的舊內容總比不能玩好。
    const stale = await caches.match(url.href, { ignoreSearch: true });
    if (stale) return stale;
    throw error;
  }
}

/** 舊版網站存下的同一款：內容對得上就直接沿用，不用重新下載。 */
async function adoptOldCopy(event, cache, url) {
  const old = await (await caches.open(RUNTIME_CACHE)).match(url.href, { ignoreSearch: true });
  if (!old) return null;
  const data = await old.arrayBuffer();
  if (await fingerprint(data) !== url.searchParams.get('v')) return null;
  const response = new Response(data, {
    headers: {
      'content-type': old.headers.get('content-type') || 'application/octet-stream',
      'content-length': String(data.byteLength),
    },
  });
  event.waitUntil(keepGame(cache, url, response.clone()));
  return response;
}

/** 檔案內容的指紋，算法和 vite.config.ts 寫進 roms.json 的一樣：SHA-1 的前 10 碼。 */
async function fingerprint(data) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', data));
  return [...digest.slice(0, 5)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 大約佔多少空間：先看伺服器說的，沒說才整個讀出來量。 */
async function sizeOf(response) {
  return Number(response.headers.get('content-length')) || (await response.blob()).size;
}

/** 存下一款遊戲，換掉它的舊內容；超過上限就丟最久沒玩的。 */
async function keepGame(cache, url, response) {
  try {
    await cache.put(url.href, response);
    const size = await sizeOf(await cache.match(url.href));
    const old = (await cache.keys()).filter((key) => key.url !== url.href && new URL(key.url).pathname === url.pathname);
    await Promise.all(old.map((key) => cache.delete(key)));
    await (await caches.open(RUNTIME_CACHE)).delete(url.href, { ignoreSearch: true });
    await changeLedger(async (ledger) => {
      for (const key of old) delete ledger[key.url];
      ledger[url.href] = { at: Date.now(), size };
      await trimGames(ledger, cache, url.href);
    });
  } catch {
    // 空間不足等錯誤只影響離線副本，不影響遊戲。
  }
}

/** 又玩了一次：之後要騰空間時晚一點才輪到它。 */
function noteGame(href) {
  return changeLedger((ledger) => {
    if (ledger[href]) ledger[href].at = Date.now();
  });
}

let ledgerJob = Promise.resolve();

/** 一次只改一筆，兩款同時下載時才不會互相蓋掉。 */
function changeLedger(change) {
  ledgerJob = ledgerJob.then(async () => {
    const cache = await caches.open(GAME_CACHE);
    const saved = await cache.match(LEDGER_URL);
    const ledger = saved ? await saved.json() : {};
    await change(ledger, cache);
    await cache.put(LEDGER_URL, new Response(JSON.stringify(ledger), { headers: { 'content-type': 'application/json' } }));
  }).catch(() => undefined);
  return ledgerJob;
}

/** 遊戲副本總共可以佔多少：最多 400 MB，也不超過瀏覽器給這個網站的三分之一。 */
async function gameAllowance() {
  try {
    const { quota } = await navigator.storage.estimate();
    return quota ? Math.min(GAME_LIMIT_BYTES, quota / 3) : GAME_LIMIT_BYTES;
  } catch {
    return GAME_LIMIT_BYTES;
  }
}

const totalOf = (ledger) => Object.values(ledger).reduce((sum, { size }) => sum + size, 0);

/** @param keep 正要玩的這一款，再大也留著 */
async function trimGames(ledger, cache, keep = '') {
  const limit = await gameAllowance();
  let total = totalOf(ledger);
  for (const [href, { size }] of Object.entries(ledger).sort(([, a], [, b]) => a.at - b.at)) {
    if (total <= limit) break;
    if (href === keep) continue;
    await cache.delete(href);
    delete ledger[href];
    total -= size;
  }
}

// ---- 改版後清理 ----

/**
 * 清掉這一版網站用不到的副本：舊的程式檔、已經下架的遊戲。每一版只做一次。
 * @param entry 頁面自己的主程式（assets/main-….js），也用來分辨是哪一版
 */
async function tidy(entry) {
  // 別的分頁可能還開著舊版，之後還會用到舊檔案；等只剩這一頁時再清。
  const pages = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((client) => client.frameType !== 'nested');
  if (pages.length > 1) return;
  const runtime = await caches.open(RUNTIME_CACHE);
  if (await (await runtime.match(TIDIED_URL))?.text() === entry) return;
  const response = await fetch(new URL('offline.json', SCOPE), { cache: 'no-store' });
  if (!response.ok) return;
  const current = new Set(await response.json());
  // 剛改版的幾分鐘內，拿到的首頁和清單可能一新一舊：對不起來就下次再清。
  if (!current.has(entry)) return;

  const isStale = (path) => path !== '' && !path.startsWith(NOTES) && !current.has(path);
  const looseGames = [];
  for (const key of await runtime.keys()) {
    const path = pathOf(key.url);
    if (isStale(path)) await runtime.delete(key);
    else if (path.startsWith('roms/')) looseGames.push(key);
  }
  await changeLedger(async (ledger, cache) => {
    const kept = {};
    for (const key of await cache.keys()) {
      const path = pathOf(key.url);
      if (isStale(path)) await cache.delete(key);
      else if (path.startsWith('roms/')) kept[key.url] = ledger[key.url] ?? { at: 0, size: await sizeOf(await cache.match(key)) };
    }
    for (const href of Object.keys(ledger)) delete ledger[href];
    Object.assign(ledger, kept);
    await trimGames(ledger, cache);
    // 舊版網站存的那些遊戲也算在上限裡，先存的先丟。
    const sizes = [];
    for (const key of looseGames) sizes.push(await sizeOf(await runtime.match(key)));
    let room = await gameAllowance() - totalOf(ledger) - sizes.reduce((sum, size) => sum + size, 0);
    for (let i = 0; i < looseGames.length && room < 0; i++) {
      await runtime.delete(looseGames[i]);
      room += sizes[i];
    }
  });
  await runtime.put(TIDIED_URL, new Response(entry));
}

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'tidy') return;
  event.waitUntil(tidy(event.data.entry).catch(() => undefined));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE_PATH)) return;
  if (url.pathname.endsWith('/sw.js') || url.pathname.endsWith('.map')) return;
  // 自架版的帳號、雲端存檔和房間：一定要是現在的，不能留副本。
  if (url.pathname.startsWith(`${SCOPE_PATH}api/`)) return;
  if (isVersionedGame(url)) event.respondWith(gameFirst(event, url));
  else event.respondWith(HASHED_ASSET.test(url.pathname) ? cacheFirst(event) : networkFirst(event));
});
