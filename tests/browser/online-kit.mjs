/**
 * 自架版的瀏覽器檢查共用工具：在暫存資料夾開一個完整的伺服器，每個玩家一個獨立的瀏覽器環境。
 * 用的是 npm run build:online 打包好的 dist-online/。
 */
import { spawn } from 'node:child_process';
import { constants, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP, ROOT, waitForGame } from './kit.mjs';

const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

const freePort = () => new Promise((done) => { const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); }); });

/** 開伺服器；invite 會用和正式環境一樣的指令產生邀請連結。 */
export async function openServer() {
  if (!existsSync(join(ROOT, 'dist-online/build.txt'))) throw new Error('還沒有打包，先執行 npm run build:online');
  const data = mkdtempSync(join(tmpdir(), 'h5emu-online-')), port = await freePort(), origin = `http://localhost:${port}`;
  const env = { ...process.env, NODE_OPTIONS: '', NODE_NO_WARNINGS: '1', DATA_DIR: data, PORT: String(port), ORIGIN: origin };
  let server = null;
  const log = [];
  const start = () => new Promise((done, fail) => {
    server = spawn(process.execPath, ['src/main.ts'], { cwd: join(ROOT, 'server'), env });
    server.stdout.on('data', (text) => { log.push(String(text)); if (String(text).includes(origin)) done(); });
    server.stderr.on('data', (text) => log.push(String(text)));
    server.once('exit', (code) => fail(new Error(`伺服器沒有開起來（${code}）：${log.join('')}`)));
  });
  const stop = () => new Promise((done) => { if (server.exitCode !== null) done(); else { server.once('exit', done); server.kill('SIGTERM'); } });
  await start();
  return {
    origin, log,
    start, stop,
    /** 重新啟動，像部署時一樣；site 是換上的新版網站放在哪裡。 */
    async restart(site) { await stop(); if (site) env.SITE_DIR = site; await start(); },
    invite: (admin = false) => new Promise((done, fail) => {
      const tool = spawn(process.execPath, ['src/main.ts', 'invite', ...(admin ? ['admin'] : [])], { cwd: join(ROOT, 'server'), env });
      let text = '';
      tool.stdout.on('data', (part) => { text += part; });
      tool.on('exit', (code) => (code ? fail(new Error(text)) : done(text.trim())));
    }),
    async close() { await stop(); rmSync(data, { recursive: true, force: true }); },
  };
}

/** 假裝網站出了新的一版：內容一樣，但是版本代號和每個程式檔的檔名都換掉，和真的重新打包一樣。 */
export function nextVersion(folder) {
  const site = join(folder, 'site'), assets = join(site, 'assets'), old = readFileSync(join(ROOT, 'dist-online/build.txt'), 'utf8'), build = `${old}-next`;
  cpSync(join(ROOT, 'dist-online'), site, { recursive: true, mode: constants.COPYFILE_FICLONE });
  const scripts = readdirSync(assets).filter((name) => name.endsWith('.js')), names = new Map(scripts.map((name) => [name, name.replace(/.{3}\.js$/, 'New.js')]));
  for (const path of [...scripts.map((name) => join(assets, name)), join(site, 'index.html'), join(site, 'pad.html'), join(site, 'offline.json')]) {
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll(old, build).replace(/[\w.-]+\.js/g, (name) => names.get(name) ?? name));
    rmSync(`${path}.br`, { force: true });
  }
  for (const [name, next] of names) renameSync(join(assets, name), join(assets, next));
  writeFileSync(join(site, 'build.txt'), build);
  return { site, build };
}

/** 一台裝置。errors 收集網頁的錯誤，warnings 收集「對不起來」之類的警告。 */
export async function openDevice(browser, { size = DESKTOP, phone = false, workers = 'block', slow = 0 } = {}) {
  const [width, height] = size;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: workers, ...(phone ? { isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } : {}) });
  await context.addInitScript(() => {
    window.toasts = [];
    new MutationObserver((changes) => { for (const { addedNodes } of changes) for (const node of addedNodes) if (node.className === 'toast-message') window.toasts.push(node.textContent); }).observe(document, { childList: true, subtree: true });
  });
  // 假裝離伺服器比較遠，而且不能直接相連。
  if (slow) await context.addInitScript((wait) => {
    delete window.RTCPeerConnection;
    const { send } = WebSocket.prototype;
    WebSocket.prototype.send = function (data) { const copy = data instanceof Uint8Array ? data.slice() : data; setTimeout(() => { if (this.readyState === 1) send.call(this, copy); }, wait); };
  }, slow);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.errors = [];
  page.warnings = [];
  page.on('pageerror', (error) => page.errors.push(String(error.stack ?? error).slice(0, 400)));
  page.on('console', (message) => { if (message.type() === 'warning' && message.text().startsWith('[')) page.warnings.push(message.text()); });
  return page;
}

/** 用邀請連結進來、取名字，等大廳準備好。 */
export async function signIn(page, invitation, name) {
  await page.goto(invitation);
  if (name) {
    await page.waitForSelector('#name-row:not([hidden])');
    await page.fill('#name', name);
    await page.click('button');
  }
  await inLobby(page);
}

export async function inLobby(page) {
  await page.waitForSelector('#machine-grid .machine-card');
  await page.waitForFunction(() => window.h5online?.party.me);
}

/** 直接載入一款，不走大廳的清單（那一段由 lobby.mjs 檢查）。 */
export async function play(page, system, file) {
  await page.click(`.machine-card[data-system="${system}"]`);
  await page.locator(`.rom-item[data-file="${encodeURIComponent(file)}"]`).click();
  await waitForGame(page, file);
}

/** 房間現在的樣子。 */
export const party = (page) => page.evaluate(() => {
  const { party, pads, cloud, help } = window.h5online;
  return {
    code: party.room?.code ?? null, role: party.room?.role ?? null, members: party.room?.members ?? [], pad: party.room?.pad ?? '', frame: party.frame, epoch: party.epoch,
    mode: party.sync ? 'sync' : party.replay ? 'replay' : 'solo', delay: party.sync?.delay ?? null, path: party.path, waiting: party.waiting, friends: party.friends, pads: pads.count,
    cloud: cloud.state, moments: help.moments.length,
  };
});

/** 打開遊戲選單（電腦的抽屜或手機的 ☰）。 */
export async function openMenu(page) {
  if (await page.evaluate(() => document.body.classList.contains('desktop-ui'))) await page.click('#stage-menu-btn');
  else await page.click('.mobile-tools-trigger');
  await page.waitForSelector('.online-panel button:visible');
}

/** 按選單或卡片上的按鈕。Playwright 找按鈕時會把電腦版的外框也捲走，按完放回來；玩家用滑鼠和鍵盤都不會這樣。 */
export async function press(page, text) {
  await page.locator('.online-panel button:visible, .online-card button:visible', { hasText: text }).first().click();
  await page.evaluate(() => document.querySelector('#gameboy-shell')?.scrollTo(0, 0)).catch(() => undefined);
}
