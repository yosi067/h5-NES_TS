/**
 * 收藏室電視的頻道：很多 FC 遊戲放著不動會自己播示範。這支工具在 Node 裡跑同一個模擬核心，
 * 找出每一款示範最熱鬧的一段，把那一刻存成小快照，轉到那一台就能立刻接著播，不必等開機畫面。
 *
 *   node tools/room3d/tune-channels.mjs --scan   重新檢查每一款 FC 遊戲會不會自己播示範（約兩分鐘）
 *   node tools/room3d/tune-channels.mjs          只重做現有頻道的快照與畫面（約一分鐘）
 *
 * 產生 public/assets/room3d/tv/：channels.json、<代號>.webp（接上之前先顯示的那一張）、<代號>.zip（快照）。
 * 快照只給電視用，和玩家的存檔無關。模擬核心改版後快照可能不能用，程式會自動改成從頭開始跑。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = join(root, 'public/assets/room3d/tv');
const require = createRequire(import.meta.url);
/** 模擬多久（秒）；每半秒看一次畫面有沒有在動。 */
const SECONDS = 60;
const OVERSCAN = 8;
/** 自己會動、但不好看的：畫面一直閃、只有文字，或幾乎不動。 */
const SKIP = [/殭屍獵人|Zombie Hunter/, /拳皇|格鬥天王/];
/** 排在最前面的幾台。 */
const FIRST = ['超級瑪利歐兄弟', '小蜜蜂', '洛克人', '魂斗羅', '忍者'];

if (isMainThread) {
  const scan = process.argv.includes('--scan');
  const roms = JSON.parse(readFileSync(join(root, 'public/roms.json'), 'utf8')).roms.filter((rom) => rom.system === 'nes');
  const index = join(OUT, 'channels.json');
  const known = !scan && existsSync(index) ? new Set(JSON.parse(readFileSync(index, 'utf8')).channels.map((channel) => channel.file)) : null;
  const list = roms.filter((rom) => (known ? known.has(rom.file) : !SKIP.some((name) => name.test(rom.name))));
  const next = new Int32Array(new SharedArrayBuffer(4)), found = [];
  await Promise.all(Array.from({ length: 14 }, () => new Promise((done, fail) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { list, next } });
    worker.on('message', (message) => (message.error ? console.warn(message.name, message.error) : found.push(message)));
    worker.once('error', fail);
    worker.once('exit', done);
  })));
  const rank = (name) => { const at = FIRST.findIndex((item) => name.startsWith(item)); return at < 0 ? FIRST.length : at; };
  found.sort((a, b) => rank(a.name) - rank(b.name) || a.i - b.i);
  mkdirSync(OUT, { recursive: true });
  const sharp = require('sharp'), JSZip = require('jszip');
  let bytes = 0;
  const channels = await Promise.all(found.map(async ({ file, name, w, h, picture, state, active }) => {
    const id = createHash('sha1').update(file).digest('hex').slice(0, 8);
    const image = await sharp(Buffer.from(picture), { raw: { width: w, height: h, channels: 4 } }).removeAlpha().webp({ quality: 72, effort: 6, smartSubsample: true }).toBuffer();
    const zip = new JSZip().file('state', state, { date: new Date(0) }), packed = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
    writeFileSync(join(OUT, `${id}.webp`), image);
    writeFileSync(join(OUT, `${id}.zip`), packed);
    bytes += image.length + packed.length;
    return { id, file, name, active };
  }));
  const keep = new Set(channels.flatMap(({ id }) => [`${id}.webp`, `${id}.zip`]));
  for (const file of readdirSync(OUT)) if (/^[0-9a-f]{8}\.(webp|zip)$/.test(file) && !keep.has(file)) unlinkSync(join(OUT, file));
  writeFileSync(index, `${JSON.stringify({ channels: channels.map(({ id, file }) => ({ id, file })) }, null, 1)}\n`);
  console.log(`${channels.length} 台，共 ${(bytes / 1024).toFixed(0)} KB（平均 ${(bytes / 1024 / channels.length).toFixed(1)} KB）`);
  console.log(channels.map(({ name, active }) => `${name} ${Math.round(active * 100)}%`).join('、'));
} else {
  const { list, next } = workerData, JSZip = require('jszip');
  const { EmuWasm, initSync } = await import(pathToFileURL(join(root, 'src/wasm/nes_wasm.js')).href);
  initSync({ module: readFileSync(join(root, 'src/wasm/nes_wasm_bg.wasm')) });
  for (let i; (i = Atomics.add(next, 0, 1)) < list.length;) {
    const rom = list[i];
    try {
      let data = new Uint8Array(readFileSync(join(root, 'roms', rom.file)));
      if (data[0] === 0x50 && data[1] === 0x4b) {
        const zip = await JSZip.loadAsync(data);
        data = new Uint8Array(await Object.values(zip.files).find((entry) => /\.nes$/i.test(entry.name)).async('uint8array'));
      }
      const start = () => { const core = new EmuWasm(); core.setAudioEnabled(false); if (!core.loadRom(data)) throw new Error('無法載入'); return core; };
      const view = (core) => new Uint8Array(core.getWasmMemory().buffer, core.getFrameBufferPtr(), core.getFrameBufferLen());
      const core = start(), w = core.getScreenWidth(), h = core.getScreenHeight(), gw = 32, gh = 28;
      const motion = [], detail = [];
      let last = null;
      for (let f = 1; f <= SECONDS * 60; f++) {
        core.frame();
        if (f % 60 === 0) core.consumeAudioSamples();
        if (f % 30) continue;
        const pixels = view(core), grid = new Float32Array(gw * gh);
        for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
          const o = (Math.floor((y + 0.5) * h / gh) * w + Math.floor((x + 0.5) * w / gw)) * 4;
          grid[y * gw + x] = pixels[o] * 0.3 + pixels[o + 1] * 0.59 + pixels[o + 2] * 0.11;
        }
        const mean = grid.reduce((sum, v) => sum + v, 0) / grid.length;
        detail.push(Math.sqrt(grid.reduce((sum, v) => sum + (v - mean) ** 2, 0) / grid.length));
        motion.push(last ? grid.reduce((sum, v, k) => sum + (Math.abs(v - last[k]) > 14 ? 1 : 0), 0) / grid.length : 0);
        last = grid;
      }
      core.free();
      const busy = motion.map((v, k) => (v > 0.03 && detail[k] > 12 ? 1 : 0)), late = busy.slice(24);
      const active = late.reduce((sum, v) => sum + v, 0) / late.length;
      if (active < 0.24) continue;
      // 從第六秒起，找接下來十二秒最熱鬧的一段；開頭那一張要有內容，轉過來的第一眼才好看。
      let best = 12, score = -1;
      for (let k = 12; k < busy.length - 24; k++) {
        if (detail[k] < 18 || motion[k] > 0.55) continue;
        const value = busy.slice(k, k + 24).reduce((sum, v) => sum + v, 0) + Math.min(1.5, detail[k] / 40) - k * 0.012;
        if (value > score) { score = value; best = k; }
      }
      const again = start(), at = (best + 1) * 30;
      for (let f = 1; f <= at; f++) { again.frame(); if (f % 60 === 0) again.consumeAudioSamples(); }
      const text = again.exportPersistentSaveState(), cut = text.indexOf(':') + 1;
      if (!cut || !text.startsWith('NES-SAVE-1:')) throw new Error('沒有快照');
      const picture = Buffer.from(view(again).slice(OVERSCAN * w * 4, (h - OVERSCAN) * w * 4));
      again.free();
      parentPort.postMessage({ i, file: rom.file, name: rom.name, w, h: h - OVERSCAN * 2, picture, state: Buffer.from(text.slice(cut), 'base64'), active });
    } catch (error) { parentPort.postMessage({ name: rom.name, error: String(error.message ?? error) }); }
  }
}
