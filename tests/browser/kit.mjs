/**
 * 瀏覽器檢查共用的工具：架網站、開瀏覽器、從大廳開遊戲、看遊戲畫面。
 */
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

/** 各種螢幕：直拿、橫拿，各有一般和很小的手機。 */
export const PHONES = { 直拿: [393, 852], 小手機直拿: [360, 640], 橫拿: [852, 393], 小手機橫拿: [667, 331] };
export const DESKTOP = [1280, 720];

/** 每種手把挑一款代表（街機依按鈕數各一款）。都是公開網站上也有的遊戲。 */
export const GAMES = {
  紅白機: { system: 'nes', file: 'SuperMarioBros3.nes' },
  'Game Boy': { system: 'gb', file: 'Super Mario Land 2 - 6 Golden Coins (USA, Europe) (Rev 2).gb' },
  'Game Gear': { system: 'gg', file: 'Sonic Drift 2 (World).gg' },
  超級任天堂: { system: 'snes', file: 'Super Mario Kart (Japan).zip' },
  'Mega Drive': { system: 'genesis', file: 'Streets of Rage 2 (USA).zip' },
  N64: { system: 'n64', file: 'Super Mario 64 (USA).z64' },
  街機小精靈: { system: 'arcade', file: 'pacman.zip' },
  街機動作: { system: 'arcade', file: 'ffight.zip' },
  街機格鬥: { system: 'arcade', file: 'kof97.zip' },
  街機六顆鈕: { system: 'arcade', file: 'sf2.zip' },
};

export const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 一直問到有答案；時間到了還沒有就回傳 null。 */
export async function waitUntil(ask, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(250)) {
    const answer = await ask();
    if (answer) return answer;
  }
  return null;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

/** 和 GitHub Pages 一樣，把打包好的檔案原封不動送出去。 */
async function serveDist() {
  const dist = join(ROOT, 'dist');
  // 打包時決定的網站路徑（GitHub Pages 是 /h5-NES_TS/），從打包結果讀回來。
  const [, base] = /src="([^"]*)assets\//.exec(readFileSync(join(dist, 'index.html'), 'utf8'));
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const inside = path.startsWith(base) ? path.slice(base.length) : 'missing';
    const file = join(dist, normalize(inside === '' || inside.endsWith('/') ? `${inside}index.html` : inside));
    const info = file.startsWith(dist) ? statSync(file, { throwIfNoEntry: false }) : undefined;
    if (!info?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Length': info.size });
    createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    url: `http://127.0.0.1:${server.address().port}${base}`,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

/**
 * @param url 直接檢查別的網址（例如公開網站）
 * @param dist 檢查打包好的 dist；都沒給就用原始碼開一個開發伺服器
 */
export async function openSite({ url, dist }) {
  if (url) return { url: url.endsWith('/') ? url : `${url}/`, close: () => undefined };
  if (dist) return serveDist();
  const vite = await import('vite');
  // 自己的暫存資料夾，才不會干擾正在用的 npm run dev。
  const site = await vite.createServer({ root: ROOT, logLevel: 'error', cacheDir: 'node_modules/.vite-browser-check', server: { host: '127.0.0.1', port: 5190, hmr: false, watch: null } });
  await site.listen();
  return { url: site.resolvedUrls.local[0], close: () => site.close() };
}

/** @param software 沒有顯示卡的機器（GitHub）：網頁直接用處理器畫，只有遊戲用到的 3D 才模擬顯示卡；全部都模擬會慢好幾倍 */
export function openBrowser(software) {
  return chromium.launch({
    channel: 'chrome',
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', ...(software ? ['--disable-gpu', '--enable-unsafe-swiftshader'] : ['--ignore-gpu-blocklist'])],
  });
}

/** 通關記號直接從首頁的程式讀，不在這裡另外寫一份。 */
const [, GATE_KEY, GATE_VALUE] = /getItem\('([^']+)'\) !== '([^']+)'/.exec(readFileSync(`${ROOT}index.html`, 'utf8'));

/**
 * @param storage 打開網頁之前就放在瀏覽器裡的資料（例如舊存檔）
 * @param date 假裝今天是哪一天（只換日期，計時器照走）
 */
export async function openPage(browser, url, { size = DESKTOP, phone = false, storage = {}, query = '', date } = {}) {
  const [width, height] = size;
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
    ...(phone ? { isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } : {}),
  });
  await context.addInitScript((items) => {
    // 只在第一次放：重新整理後要看到網站自己存的東西。
    if (location.protocol === 'about:' || sessionStorage.getItem('check-ready')) return;
    sessionStorage.setItem('check-ready', '1');
    for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
  }, { [GATE_KEY]: GATE_VALUE, ...storage });
  await context.addInitScript(() => {
    // 提示訊息只出現一兩秒，機器慢的時候來不及看，所以一出現就記下來。
    window.toasts = [];
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes) for (const node of addedNodes) if (node.className === 'toast-message') window.toasts.push(node.textContent);
    }).observe(document, { childList: true, subtree: true });
  });
  if (date) await context.clock.setFixedTime(new Date(date));
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  page.crashes = [];
  page.on('pageerror', (error) => page.crashes.push(String(error.stack ?? error).slice(0, 300)));
  await page.goto(url + query);
  await page.waitForSelector('#machine-grid .machine-card');
  return page;
}

/** 和玩家一樣從大廳點進去。 */
export async function startGame(page, { system, file }) {
  await page.click(`.machine-card[data-system="${system}"]`);
  await page.locator(`.rom-item[data-file="${encodeURIComponent(file)}"]`).click();
  await waitForGame(page, file);
}

export async function waitForGame(page, file) {
  await page.waitForFunction(() => {
    const failed = !document.getElementById('app-dialog-overlay').hidden;
    return failed || (document.body.classList.contains('game-active') && document.getElementById('game-loading-overlay').hidden);
  });
  const problem = await page.evaluate(() => (document.getElementById('app-dialog-overlay').hidden ? '' : document.getElementById('app-dialog-message').textContent));
  if (problem) throw new Error(`${file} 開不起來：${problem}`);
}

export async function leaveGame(page) {
  await page.evaluate(() => window.showRomSelector());
  await page.waitForSelector('#machine-grid .machine-card');
}

/** 這一頁有沒有跳出過某個提示訊息。 */
export function sawToast(page, words) {
  return waitUntil(() => page.evaluate((words) => window.toasts.some((text) => text.includes(words)), words), 10_000);
}

/**
 * 遊戲畫面縮成 32×24 的灰階小圖；拿來比較兩張像不像、有沒有在動。
 * @param bars 上下各補多少黑邊（佔全高的幾分之幾），好和有黑邊的舊畫面比
 */
export async function gamePicture(page, bars = 0) {
  const clip = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('#gameboy-shell canvas, #gameboy-shell iframe')].map((node) => node.getBoundingClientRect());
    const { x, y, width, height } = boxes.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    const top = Math.max(0, y);
    return { x: Math.max(0, x), y: top, width, height: Math.min(height, innerHeight - top) };
  });
  const screen = await page.screenshot({ clip });
  if (!bars) return sharp(screen).resize(32, 24, { fit: 'fill' }).greyscale().raw().toBuffer();
  const height = 336, bar = Math.round(height * bars);
  const smaller = await sharp(screen).resize(448, height - 2 * bar, { fit: 'fill' }).extend({ top: bar, bottom: bar, background: '#000' }).png().toBuffer();
  return sharp(smaller).resize(32, 24, { fit: 'fill' }).greyscale().raw().toBuffer();
}

/** 每一點比整張的平均亮多少。 */
function relief(picture) {
  const mean = picture.reduce((sum, value) => sum + value, 0) / picture.length;
  return Array.from(picture, (value) => value - mean);
}

/** 畫面有沒有東西：整片同色就接近 0。 */
export const contrast = (picture) => Math.sqrt(relief(picture).reduce((sum, value) => sum + value ** 2, 0) / picture.length);

/** 兩張小圖是不是同一個畫面：一模一樣是 1，毫無關係是 0。看的是哪裡亮、哪裡暗，核心的顏色調得深一點、淺一點不影響。 */
export function likeness(a, b) {
  const [first, second] = [relief(a), relief(b)];
  return first.reduce((sum, value, i) => sum + value * second[i], 0) / (contrast(a) * contrast(b) * a.length || 1);
}
