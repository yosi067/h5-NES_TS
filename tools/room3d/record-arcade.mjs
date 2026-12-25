/**
 * 錄下街機遊戲自己的展示畫面，給 3D 收藏室的三台機台輪播。
 *
 * 直接在 Node 裡跑 FBNeo 核心：不投幣、不按鍵，讓遊戲自己演。
 * 從 CLIPS 指定的秒數開始，每秒取 8 張、取 8 秒，縮成 160×120 拼成一張 WebP（8×8 格）。
 * 不開瀏覽器，所以不需要通關密碼，也不會碰到任何存檔；ROM 只讀不寫。
 *
 * 全部重錄：node tools/room3d/record-arcade.mjs
 * 只錄幾款：node tools/room3d/record-arcade.mjs dino wof
 * 找段落　：node tools/room3d/record-arcade.mjs --scan <輸出資料夾> [名稱…]
 *           每款一張總覽，每秒一格、左上角是開機後的秒數，挑好再填進 CLIPS。
 * 輸出在 public/assets/room3d/arcade/（每款一張圖，加上 clips.json）。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

/** 每款從開機後第幾秒開始錄；沒列在這裡的遊戲不錄。 */
const CLIPS = {
  pacman: 37, raiden: 60.5, ddonpach: 93, ddp2100: 86, area88: 151, rtype: 82, parodius: 133.5,
  ffight: 126, wof: 78, dino: 63, simpsons: 12.5, nbbatman: 88, bublbobl: 42, sf2: 129, sf2rb2: 59,
  kof94: 76, kof95: 76.9, kof96: 99, kof97: 104, kof98: 89, kof2000: 118,
  samshoh: 52, samsho2: 75.5, samsho4: 105, samsho5: 106.5, svc: 151,
  mslug: 122, mslug2t: 96, mslug3: 49.5, mslug4: 78.5, ms5pcb: 126,
};

const FRAME = [160, 120], COLUMNS = 8, ROWS = 8, FPS = 8, COUNT = COLUMNS * ROWS;
const GOAL_BYTES = 200 * 1024, SCAN_SECONDS = 160, JOBS = 5;

const root = fileURLToPath(new URL('../../', import.meta.url));
const out = join(root, 'public/assets/room3d/arcade');
const idOf = (file) => file.replace(/\.zip$/i, '').toLowerCase();

/** 載入一款遊戲，回傳可以逐幀前進、需要時才取畫面的核心。 */
async function boot(file) {
  const { default: init } = await import('@mantou/fbneo/fbneo-arcade.js');
  const bytes = readFileSync(join(root, 'roms', file));
  let driver = idOf(file);
  // 檔名是 nbbatman 的舊檔其實是美版，要用美版的驅動名稱（與 src/arcade/fbneo-core.ts 相同）。
  if (driver === 'nbbatman' && bytes.includes('a1-h0-a.34')) driver = 'nbbatmanu';
  const log = [], skip = () => {};
  let module, props = null, want = false, picture = null, ran = 0;
  // 時鐘跟著遊戲走、亂數固定：每次重錄演的都是同一段。
  Date.now = () => Date.UTC(2000, 0, 1) + ran * 1000 / 60;
  Object.defineProperty(performance, 'now', { value: () => ran * 1000 / 60 });
  Object.defineProperty(crypto, 'getRandomValues', { value: (view) => view.fill(1) });
  module = await init({
    wasmBinary: readFileSync(join(root, 'node_modules/@mantou/fbneo/em-out/fbneo-arcade.wasm')),
    print: (line) => log.push(line), printErr: (line) => log.push(line),
    start: skip, setVisibleSize: skip, setAspectRatio: skip, addFile: skip, addInput: skip, addArchive: skip, audioCallback: skip,
    setRomProps: (width, height, rotate, flipped, depth, rate) => { props = { width, height, depth, rate: rate || 60, turn: rotate ? (flipped ? 1 : -1) : 0 }; },
    drawScreen: (at) => { if (want) picture = Uint8Array.from(new Uint8Array(module.HEAP8.buffer, at, props.width * props.height * (props.depth === 16 ? 2 : 4))); },
  });
  module.FS.mkdir('/roms');
  module.FS.writeFile(`/roms/${driver}.zip`, bytes);
  module.cwrap('startMain', 'number', ['string'])(driver);
  if (!props) throw new Error(`${file} 載入失敗\n${log.slice(-6).join('\n')}`);
  return { props, step(capture) {
    want = capture;
    module._setEmInput(0, 0, 0, 0, 0, 0);
    module._setEmInput(1, 0, 0, 0, 0, 0);
    module._collectGameInputs();
    module._doLoop();
    ran++;
    return capture ? picture : null;
  } };
}

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => (i / 255) ** 2.2);
const toByte = (value) => Math.round(Math.min(1, value) ** (1 / 2.2) * 255);

/** 相鄰兩幀先平均（隔幀閃爍的影子才不會忽有忽無），再用面積平均縮到畫格大小；直式遊戲轉正置中，兩側留黑。 */
function shrink(pictures, { width, height, depth, turn }) {
  const sum = new Float32Array(width * height * 3);
  for (const data of pictures) for (let i = 0; i < width * height; i++) {
    let r = data[i * 4 + 2], g = data[i * 4 + 1], b = data[i * 4];
    if (depth === 16) { const c = data[i * 2] | data[i * 2 + 1] << 8; r = (c >> 11 & 31) * 8.2258 | 0; g = (c >> 5 & 63) * 4.0476 | 0; b = (c & 31) * 8.2258 | 0; }
    sum[i * 3] += LINEAR[r]; sum[i * 3 + 1] += LINEAR[g]; sum[i * 3 + 2] += LINEAR[b];
  }
  const h = FRAME[1], w = turn ? h * 3 / 4 : FRAME[0], left = (FRAME[0] - w) / 2;
  const W = turn ? height : width, H = turn ? width : height;
  const at = (x, y) => turn === 1 ? y + (height - 1 - x) * width : turn === -1 ? width - 1 - y + x * width : x + y * width;
  const frame = Buffer.alloc(FRAME[0] * FRAME[1] * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = x * W / w, x1 = (x + 1) * W / w, y0 = y * H / h, y1 = (y + 1) * H / h;
    let r = 0, g = 0, b = 0, area = 0;
    for (let sy = Math.floor(y0); sy < y1 - 1e-6; sy++) for (let sx = Math.floor(x0); sx < x1 - 1e-6; sx++) {
      const share = (Math.min(sx + 1, x1) - Math.max(sx, x0)) * (Math.min(sy + 1, y1) - Math.max(sy, y0)), i = at(sx, sy) * 3;
      r += sum[i] * share; g += sum[i + 1] * share; b += sum[i + 2] * share; area += share * pictures.length;
    }
    const o = (y * FRAME[0] + x + left) * 3;
    frame[o] = toByte(r / area); frame[o + 1] = toByte(g / area); frame[o + 2] = toByte(b / area);
  }
  return frame;
}

/** 從第 start 秒起每秒取 FPS 張，共 count 張。 */
async function record(file, start, count) {
  const core = await boot(file), frames = [];
  let ran = 0;
  for (let i = 0; i < count; i++) {
    const due = Math.round((start + i / FPS) * core.props.rate);
    while (ran < due) { core.step(false); ran++; }
    const pictures = [core.step(true), core.step(true)];
    ran += 2;
    if (pictures.some((picture) => !picture)) throw new Error(`${file} 沒有畫面`);
    frames.push(shrink(pictures, core.props));
  }
  return { frames, vertical: core.props.turn !== 0 };
}

/** 這一段裡最有代表性的鮮豔顏色，給機台招牌與燈光用。 */
function accentOf(frames) {
  const bins = Array.from({ length: 24 }, () => [0, 0, 0, 0]);
  for (const frame of frames) for (let i = 0; i < frame.length; i += 12) {
    const r = frame[i], g = frame[i + 1], b = frame[i + 2], max = Math.max(r, g, b), gap = max - Math.min(r, g, b);
    if (max < 90 || gap < max * 0.45) continue;
    const hue = (max === r ? (g - b) / gap + 6 : max === g ? (b - r) / gap + 2 : (r - g) / gap + 4) % 6, weight = gap * max, bin = bins[Math.floor(hue * 4) % 24];
    bin[0] += r * weight; bin[1] += g * weight; bin[2] += b * weight; bin[3] += weight;
  }
  const [r, g, b, weight] = bins.reduce((a, bin) => (bin[3] > a[3] ? bin : a));
  if (!weight) return '#ffb347';
  const color = [r, g, b].map((v) => v / weight), max = Math.max(...color), min = Math.min(...color);
  // 拉高飽和與亮度，當成燈光顏色才夠鮮明；純藍、純紅看起來偏暗，再摻一點白。
  const vivid = color.map((v) => (v - min * 0.6) / (max - min * 0.6)), light = vivid[0] * 0.3 + vivid[1] * 0.59 + vivid[2] * 0.11, white = Math.max(0, (0.42 - light) / (1 - light));
  return `#${vivid.map((v) => Math.round((v + (1 - v) * white) * 245).toString(16).padStart(2, '0')).join('')}`;
}

async function makeSheet(file, start) {
  const { frames, vertical } = await record(file, start, COUNT);
  const sheet = Buffer.alloc(FRAME[0] * COLUMNS * FRAME[1] * ROWS * 3), row = FRAME[0] * 3;
  frames.forEach((frame, i) => {
    const left = i % COLUMNS * row, top = Math.floor(i / COLUMNS) * FRAME[1];
    for (let y = 0; y < FRAME[1]; y++) frame.copy(sheet, (top + y) * row * COLUMNS + left, y * row, (y + 1) * row);
  });
  const image = sharp(sheet, { raw: { width: FRAME[0] * COLUMNS, height: FRAME[1] * ROWS, channels: 3 } });
  // 畫格在房間裡只有一百多點寬，品質降到二十幾也看不出來；先模糊再壓反而比較糊。
  let data, quality;
  for (quality of [40, 34, 28, 24, 21, 18]) { data = await image.clone().webp({ quality, effort: 6, smartSubsample: true }).toBuffer(); if (data.length <= GOAL_BYTES) break; }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${idOf(file)}.webp`), data);
  return { clip: { file, image: `${idOf(file)}.webp`, vertical, accent: accentOf(frames) }, note: `${Math.round(data.length / 1024)} KB q${quality}` };
}

/** 總覽：每秒一格，並列出動作最多、又不是一直切換場景的幾段當參考。 */
async function makeScan(file, folder) {
  const { frames } = await record(file, 0, SCAN_SECONDS * FPS);
  const moves = frames.map((frame, i) => {
    if (!i) return 0;
    let sum = 0;
    for (let p = 0; p < frame.length; p += 9) sum += Math.abs(frame[p + 1] - frames[i - 1][p + 1]);
    return sum / (frame.length / 9);
  });
  const score = (at) => { const part = moves.slice(at + 1, at + COUNT), cuts = part.filter((v) => v > 40).length, still = part.filter((v) => v < 0.6).length; return part.reduce((a, v) => a + Math.min(v, 14), 0) / COUNT - cuts * 0.7 - still * 0.18; };
  const best = [];
  for (const at of Array.from({ length: SCAN_SECONDS - 8 }, (_, s) => s * FPS).sort((a, b) => score(b) - score(a))) if (best.length < 5 && best.every((other) => Math.abs(other - at) >= COUNT)) best.push(at);
  const columns = 15, cell = [128, 96], rows = Math.ceil(SCAN_SECONDS / columns), parts = [];
  for (let s = 0; s < SCAN_SECONDS; s++) parts.push({
    input: await sharp(frames[s * FPS], { raw: { width: FRAME[0], height: FRAME[1], channels: 3 } }).resize(...cell).composite([{ input: Buffer.from(`<svg width="${cell[0]}" height="${cell[1]}"><rect width="30" height="15" fill="#000a"/><text x="3" y="12" font-family="Arial" font-size="13" font-weight="700" fill="${best.some((at) => s * FPS >= at && s * FPS < at + COUNT) ? '#ff5' : '#fff'}">${s}</text></svg>`) }]).png().toBuffer(),
    left: s % columns * cell[0], top: Math.floor(s / columns) * cell[1],
  });
  mkdirSync(folder, { recursive: true });
  await sharp({ create: { width: columns * cell[0], height: rows * cell[1], channels: 3, background: '#000' } }).composite(parts).jpeg({ quality: 82 }).toFile(join(folder, `${idOf(file)}.jpg`));
  return { note: `動作最多：${best.map((at) => at / FPS).join('、')} 秒` };
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === '--one') {
  // 每款遊戲各用一個行程：核心一次只能載入一款，跑完就把記憶體整個還回去。
  const [file, start, folder] = rest;
  process.send(folder ? await makeScan(file, folder) : await makeSheet(file, Number(start)), () => process.exit(0));
} else {
  const scan = mode === '--scan' ? rest.shift() : '';
  const names = (scan ? rest : mode ? [mode, ...rest] : []).map(idOf);
  const files = JSON.parse(readFileSync(join(root, 'public/roms.json'), 'utf8')).roms.filter((rom) => rom.system === 'arcade').map((rom) => rom.file)
    .filter((file) => (names.length ? names.includes(idOf(file)) : true) && (scan || CLIPS[idOf(file)] !== undefined));
  const done = new Map(), queue = [...files];
  const work = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) await new Promise((next) => {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--one', file, String(CLIPS[idOf(file)] ?? 0), ...(scan ? [scan] : [])], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, TZ: 'UTC' } });
      let trouble = '';
      child.stderr.on('data', (text) => { trouble += text; });
      child.on('message', ({ clip, note }) => { done.set(file, clip); console.log(file, note); });
      child.on('close', () => { if (!done.has(file)) console.error(file, '沒有錄成', trouble.trim().slice(0, 300)); next(); });
    });
  };
  await Promise.all(Array.from({ length: JOBS }, work));
  if (!scan && done.size) {
    // 只重錄幾款時，其餘照舊；順序固定跟著 CLIPS，差異才看得清楚。
    const list = join(out, 'clips.json'), old = existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')).clips : [];
    const clips = Object.keys(CLIPS).map((id) => [...done.values(), ...old].find((clip) => idOf(clip.file) === id)).filter(Boolean);
    writeFileSync(list, `{"frame":${JSON.stringify(FRAME)},"columns":${COLUMNS},"rows":${ROWS},"fps":${FPS},"clips":[\n${clips.map((clip) => `  ${JSON.stringify(clip)}`).join(',\n')}\n]}\n`);
    console.log(`clips.json ${clips.length} 款`);
  }
}
