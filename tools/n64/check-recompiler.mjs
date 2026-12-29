// 檢查 N64 核心的動態編譯（wasm_jit.c）：編譯過的程式和逐條解譯，結果要一模一樣。
// 改過核心就跑一次；要先建測試版（npm run n64:build -- --test）。
//
//   npm run n64:check                                隨機程式，再把每款 N64 遊戲各跑 3000 格
//   npm run n64:check -- --games=時之笛,網球 --frames=6000
//
// 其他選項：--seed=2       換一組隨機程式和按鍵
//           --programs=0   不跑隨機程式（預設 20000 個）
//           --at-once      遊戲的每一段程式都先編譯才跑（平常只編常跑的），慢很多
//           --webkit       用 Safari 的引擎（先跑 npx playwright-core install webkit）
//           --core=<資料夾> 測試版核心在哪裡（預設 artifacts/n64/test）
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { webkit } from 'playwright-core';
import { openBrowser, openPage, openSite, pause, PHONES, ROOT, startGame } from '../../tests/browser/kit.mjs';

const { values: options } = parseArgs({ options: {
  games: { type: 'string', default: '' }, frames: { type: 'string', default: '3000' }, seed: { type: 'string', default: '1' }, programs: { type: 'string', default: '20000' },
  'at-once': { type: 'boolean' }, webkit: { type: 'boolean' }, core: { type: 'string', default: join(ROOT, 'artifacts/n64/test') },
} });
const frames = Number(options.frames), seed = Number(options.seed), programs = Number(options.programs), core = resolve(options.core);
if (!existsSync(join(core, 'main.bundle.js'))) throw new Error(`沒有測試版核心：${core}。先跑 npm run n64:build -- --test`);

const wanted = options.games.split(',').filter(Boolean);
const all = JSON.parse(readFileSync(join(ROOT, 'public/roms.json'), 'utf8')).roms.filter(({ system }) => system === 'n64');
const games = wanted.length ? wanted.map((part) => all.find(({ name }) => name.includes(part)) ?? (() => { throw new Error(`沒有這款 N64 遊戲：${part}`); })()) : all;

/** 和 wasm_jit.h 的順序一樣。 */
const MODE = { asUsual: 0, never: 1, atOnce: 2 };

/**
 * 在網頁載入核心之前放進去：核心一直跑不等時間、時鐘停住、按鍵由種子決定，兩次執行才會完全一樣。
 * 每一格把遊戲看得到的東西各算成一個數字，記在 window.frames。
 */
function prepare({ mode, frames: last, seed: start }) {
  let exports = null;
  const start0 = 1_700_000_000_000;
  Date.now = () => start0;
  const wrap = (name) => {
    const original = WebAssembly[name];
    WebAssembly[name] = async (source, imports, ...rest) => {
      for (const group of Object.values(imports ?? {})) if (group?.webTurn) Object.assign(group, { webTurn: () => 1, webTurnEnded: () => 1, webHoldPicture: () => 0, webLeaveOutPicture: () => 0 });
      const result = await original.call(WebAssembly, source, imports, ...rest), found = (result.instance ?? result).exports;
      if (found.wasm_jit_mode) {
        exports = window.core = found;
        new Uint32Array(found.memory.buffer)[found.wasm_jit_mode.value >> 2] = mode;
      }
      return result;
    };
  };
  wrap('instantiate');
  wrap('instantiateStreaming');

  const KEYS = { Enter: 13, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, ShiftLeft: 16, ControlLeft: 17, KeyZ: 90, KeyC: 67, KeyI: 73, KeyJ: 74, KeyK: 75, KeyL: 76 };
  const press = (code, down) => {
    const event = new KeyboardEvent(down ? 'keydown' : 'keyup', { key: code, code, bubbles: true, cancelable: true, location: /^(Shift|Control)Left$/.test(code) ? 1 : 0 });
    for (const name of ['keyCode', 'which']) Object.defineProperty(event, name, { get: () => KEYS[code] });
    (document.getElementById('canvas') ?? window).dispatchEvent(event);
  };
  let state = start >>> 0;
  const random = (count) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * count);
  };
  const until = {};
  const play = (frame) => {
    for (const code of Object.keys(until)) if (until[code] <= frame) { press(code, false); delete until[code]; }
    if (frame < 200 || frame % 10) return;
    // START 只在前面常按（跳過片頭），之後才不會一直停在暫停畫面。
    const code = frame % (frame < 4000 ? 70 : 900) === 0 ? 'Enter' : Object.keys(KEYS)[1 + random(12)];
    if (code !== 'Enter' && random(3)) return;
    if (!until[code]) press(code, true);
    until[code] = frame + 5 + random(40);
  };

  window.frames = [];
  let vi = 0;
  const counters = {
    version: 1, viRefreshRate: 0, audioSyncPauses: 0, audioSyncPausedMs: 0, audioSyncPausedSince: null,
    get viInterrupts() { return vi; },
    set viInterrupts(value) {
      vi = value;
      if (!exports || window.frames.length >= last) return;
      play(vi);
      const at = exports.wasm_jit_state() >> 2;
      window.frames.push([...new Uint32Array(exports.memory.buffer).subarray(at, at + 6)]);
    },
  };
  Object.defineProperty(globalThis, '__n64WebCounters', { get: () => counters, set() {} });
}

const site = await openSite({}), browser = await (options.webkit ? webkit.launch() : openBrowser());
const problems = [];

/** 開一款遊戲；網站要核心的檔案時，給它測試版的。 */
async function open(game, mode, last) {
  const page = await openPage(browser, site.url, { size: PHONES.直拿, phone: true });
  await page.route('**/n64-fork/**', (route) => {
    const type = route.request().url().split('.').pop(); // js、wasm、data 各一個
    const file = type === 'js' ? 'main.bundle.js' : readdirSync(core).find((name) => name.endsWith(`.${type}`));
    return route.fulfill({ path: join(core, file), contentType: { js: 'text/javascript', wasm: 'application/wasm' }[type] ?? 'application/octet-stream' });
  });
  await page.evaluate(prepare, { mode, frames: last, seed });
  await startGame(page, game);
  return page;
}

/** wasm_jit_test.h 的 t_state：依序是什麼、各有幾個 32 位元的數字。 */
const STATE = [['暫存器', 68], ['CP0', 32], ['浮點', 64], ['FCR31', 1], ['上次跳到', 1], ['PC', 1], ['LL', 1], ['時間', 1], ['記憶體', 8192], ['RSP 記憶體', 2048], ['RDRAM 開頭', 4096], ['RDRAM 結尾', 4096]];

/**
 * 在網頁裡跑隨機程式，結果不同的各列出哪些數字不同。
 * nan：不同的地方有兩邊都是 NaN 的。NaN 裡面的位元 WebAssembly 沒有規定，Safari 的引擎會不一樣，遊戲也用不到。
 */
function runPrograms({ seed: start, programs: count, words }) {
  const { core } = window, total = { ran: 0, leftEarly: 0, endless: 0 }, different = [];
  const run = (first, programs) => {
    const at = core.wasm_jit_random_programs(first, programs) >> 2;
    return [...new Uint32Array(core.memory.buffer).subarray(at, at + 6)];
  };
  for (let next = start; next < start + count && different.length < 200;) {
    let programs = Math.min(500, start + count - next), [ran, leftEarly, endless, wrong, first, end] = run(next, programs);
    if (wrong) { // 再跑一次，停在第一個不同的那裡
      programs = first - next + 1;
      [ran, leftEarly, endless, , , end] = run(next, programs);
    }
    total.ran += ran; total.leftEarly += leftEarly; total.endless += endless;
    next += programs;
    if (!wrong) continue;
    const view = new DataView(core.memory.buffer), where = [];
    let nan = false;
    for (let i = 0; i < words; i++) {
      const at = [end + i * 4, end + (words + (words & 1) + i) * 4], values = at.map((address) => view.getUint32(address, true));
      if (values[0] === values[1]) continue;
      where.push([i, ...values]);
      nan ||= at.every((address) => Number.isNaN(view.getFloat32(address, true))) || at.every((address) => Number.isNaN(view.getFloat64(address - (i % 2) * 4, true)));
    }
    different.push({ first, nan, where });
  }
  return { ...total, different };
}

async function checkPrograms() {
  const page = await open(games[0], MODE.never, 0), words = STATE.reduce((sum, [, count]) => sum + count, 0);
  await page.waitForFunction(() => globalThis.__n64WebCounters.viInterrupts > 60);
  const { ran, leftEarly, endless, different } = await page.evaluate(runPrograms, { seed: seed * 1_000_000, programs, words });
  const wrong = different.filter(({ nan }) => !nan), noise = different.length - wrong.length;
  console.log(`${wrong.length ? '✗' : '✓'} 隨機程式：${ran} 個，${wrong.length} 個不同${noise ? `，另外 ${noise} 個只差在 NaN 的位元` : ''}（${leftEarly} 個中途發生例外，${endless} 個跑不完）`);
  for (const { first, where } of wrong.slice(0, 5)) {
    problems.push(`${first} 號程式（解譯／編譯）：${where.slice(0, 8).map(([word, ...values]) => {
      let index = word;
      const [name, count] = STATE.find(([, size]) => index < size || ((index -= size), false));
      const label = count === 1 ? name : /記憶體/.test(name) ? `${name} +${(index * 4).toString(16)}` : name === 'CP0' ? `CP0 ${index}` : `${name} ${index >> 1} ${index % 2 ? '高' : '低'}`;
      return `${label} ${values.map((value) => value.toString(16).padStart(8, '0')).join('／')}`;
    }).join('、')}${where.length > 8 ? `……共 ${where.length} 處` : where.length ? '' : '再跑一次又相同了'}`);
  }
  await page.context().close();
}

const PARTS = ['記憶體', '暫存器', 'CP0', '浮點', 'PC', '時間'];

async function checkGame(game) {
  const pages = await Promise.all([MODE.never, options['at-once'] ? MODE.atOnce : MODE.asUsual].map((mode) => open(game, mode, frames)));
  const [interpreted, compiled] = await Promise.all(pages.map(async (page) => {
    for (let before = -1, still = 0; still < 60; await pause(500)) {
      const now = await page.evaluate(() => window.frames.length);
      if (now >= frames) break;
      still = now === before ? still + 1 : 0;
      before = now;
    }
    return page.evaluate(() => window.frames);
  }));
  const [regions, , , instructions, failed] = await pages[1].evaluate(() => {
    const at = window.core.wasm_jit_stats() >> 2;
    return [...new Uint32Array(window.core.memory.buffer).subarray(at, at + 5)];
  });
  const count = Math.min(interpreted.length, compiled.length), wrong = (frame) => PARTS.filter((_, part) => interpreted[frame][part] !== compiled[frame][part]);
  const bad = Array.from({ length: count }, (_, frame) => frame).find((frame) => wrong(frame).length);
  const crash = pages.flatMap((page) => page.crashes);
  if (bad !== undefined) problems.push(`${game.name}：第 ${bad} 格開始不同（${wrong(bad).join('、')}）`);
  if (count < frames) problems.push(`${game.name}：停在第 ${count} 格${crash.length ? `：${crash[0]}` : ''}`);
  if (!regions) problems.push(`${game.name}：沒有編譯任何程式，等於沒檢查`);
  console.log(`${bad !== undefined || count < frames || !regions ? '✗' : '✓'} ${game.name}：${count} 格，編譯了 ${regions} 段、${instructions} 個指令，${failed} 段編不了`);
  await Promise.all(pages.map((page) => page.context().close()));
}

if (programs) await checkPrograms();
for (const game of games) await checkGame(game);
for (const problem of problems) console.log(`    ${problem}`);
await browser.close();
await site.close();
process.exit(problems.length ? 1 : 0);
