/**
 * 把收藏室的表面（磚、水泥、木頭、皮革、地毯）和窗外的城市畫好，存成圖片檔。
 * 房間打開時直接下載圖片，不必在使用者的裝置上重畫一次。
 *
 * 用法：先執行 npm run dev，再執行 node tools/room3d/paint.mjs [網址] [--only brick,city]
 * 畫法在 tools/room3d/painters/；輸出在 public/assets/room3d/paint/。
 */
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const url = args.find((arg) => /^https?:/.test(arg)) ?? 'http://localhost:5173/';
const out = fileURLToPath(new URL('../../public/assets/room3d/paint/', import.meta.url));
mkdirSync(out, { recursive: true });

/** 表面：邊長，以及三張圖各自的邊長與品質；省略法線代表看不出差別，不必下載。 */
const SURFACES = {
  brick: { size: 1024, color: [1024, 80], normal: [1024, 78], rough: [512, 70] },
  concrete: { size: 1024, color: [1024, 80], normal: [512, 72], rough: [512, 72] },
  wood: { size: 1024, color: [1024, 80], normal: [512, 74], rough: [512, 70] },
  leather: { size: 512, color: [512, 78], normal: [512, 58], rough: [256, 70] },
  rug: { size: 1024, color: [1024, 74] },
  cork: { size: 512, color: [512, 72] },
};
const SKIES = ['day', 'dusk', 'night'];

const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((path) => path && existsSync(path));
const browser = await chromium.launch({ executablePath: chrome, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'] });
const page = await browser.newPage();
await page.goto(new URL('robots.txt', url).href).catch(() => undefined);
await page.goto(url);

const wanted = (name) => !only || only.includes(name);
const fetchCanvas = (code, ...values) => page.evaluate(`(async (...v) => { const canvas = await (${code})(...v); return canvas.toDataURL('image/png'); })(${values.map((v) => JSON.stringify(v)).join(',')})`)
  .then((data) => Buffer.from(data.split(',')[1], 'base64'));
let total = 0;
async function save(name, png, size, quality) {
  const image = sharp(png), { width } = await image.metadata();
  const info = await (size && size !== width ? image.resize(size, size, { kernel: 'lanczos3' }) : image).webp({ quality, smartSubsample: true, effort: 6, alphaQuality: 90 }).toFile(`${out}${name}.webp`);
  total += info.size;
  console.log(`${name}.webp`, `${info.width}×${info.height}`, `${Math.round(info.size / 1024)} KB`);
}

for (const [name, spec] of Object.entries(SURFACES)) {
  if (!wanted(name)) continue;
  for (const kind of ['color', 'normal', 'rough']) {
    if (!spec[kind]) continue;
    const png = await fetchCanvas(`async (name, size, kind) => { const m = await import('/tools/room3d/painters/surfaces.ts'); const cache = window.__paint ??= {}; cache[name] ??= m[name + 'Texture'](size); return cache[name][kind]; }`, name, spec.size, kind);
    await save(kind === 'color' ? name : `${name}-${kind}`, png, spec[kind][0], spec[kind][1]);
  }
}
if (wanted('city')) {
  for (const sky of SKIES) for (const depth of [0, 1, 2]) {
    const png = await fetchCanvas(`async (sky, depth) => { const m = await import('/tools/room3d/painters/skyline.ts'); await document.fonts.ready; return m.skylineLayer(1024, sky, depth); }`, sky, depth);
    await save(`city-${sky}-${depth}`, png, 0, depth === 0 ? 74 : 72);
    const small = await sharp(png).resize(2048, 1024, { kernel: 'lanczos3' }).png().toBuffer();
    await save(`city-${sky}-${depth}-small`, small, 0, depth === 0 ? 72 : 70);
  }
}
await browser.close();
console.log(`共 ${Math.round(total / 1024)} KB`);
