/**
 * 接觸陰影：替地板、磚牆、地毯、電視櫃與桌面算一張細緻的陰影圖，東西才會穩穩站在上面。
 *   npm run room3d:contact
 * 讀取壓縮好的 public/assets/room3d/models.{json,bin} 與 src/room3d/lighting.ts 的燈光；
 * 範圍寫在 src/room3d/contact-patches.json。輸出 public/assets/room3d/paint/contact.webp：
 * R 是環境遮蔽、G 是夜裡看得到多少燈光、B 是白天看得到多少天光。改了傢俱之後要重跑一次。
 */
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { buildBvh } from './geometry.mjs';

const root = resolve(import.meta.dirname, '../..'), started = Date.now();
const { size: [width, height], patches } = JSON.parse(readFileSync(resolve(root, 'src/room3d/contact-patches.json'), 'utf8'));
await MeshoptDecoder.ready;

const { outputFiles: [{ text }] } = await build({ entryPoints: [resolve(root, 'src/room3d/lighting.ts')], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'error' });
const { BAKED, COLLECTION, MOODS } = await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
/** 夜裡取霓虹與暖光兩種情境的平均。 */
const strength = (group, keys) => keys.reduce((sum, key) => sum + MOODS.find((mood) => mood.key === key).groups[group], 0) / keys.length;
const lights = [...BAKED, ...COLLECTION.lights].map(({ p, power, soft, group }) => ({ p, soft, night: power * strength(group, ['neon', 'loft']), day: power * strength(group, ['day']) }));

const json = JSON.parse(readFileSync(resolve(root, 'public/assets/room3d/models.json'), 'utf8')), bin = readFileSync(resolve(root, 'public/assets/room3d/models.bin')), soups = [];
for (const mesh of json.meshes) {
  if (mesh.finish === 'glass' || mesh.finish === 'emissive' || mesh.finish === 'picture' || mesh.role === 'ladder') continue;
  const raw = new Uint8Array(mesh.vertices * 16), faces = new Uint8Array(mesh.indices * 4);
  MeshoptDecoder.decodeVertexBuffer(raw, mesh.vertices, 16, bin.subarray(mesh.v[0], mesh.v[0] + mesh.v[1]));
  MeshoptDecoder.decodeIndexBuffer(faces, mesh.indices, 4, bin.subarray(mesh.i[0], mesh.i[0] + mesh.i[1]));
  const at = new Uint16Array(raw.buffer), soup = new Float32Array(mesh.indices * 3), scale = mesh.extent / 65535;
  new Uint32Array(faces.buffer).forEach((v, i) => { for (let a = 0; a < 3; a++) soup[i * 3 + a] = at[v * 8 + a] * scale + mesh.min[a]; });
  soups.push(soup);
}
const shared = (source) => { const copy = new source.constructor(new SharedArrayBuffer(source.byteLength)); copy.set(source); return copy; };
const tris = shared(new Float32Array(soups.reduce((sum, soup) => sum + soup.length, 0)));
{ let at = 0; for (const soup of soups) { tris.set(soup, at); at += soup.length; } }
const { nodes, order } = buildBvh(tris), out = new Uint8Array(new SharedArrayBuffer(width * height * 3)).fill(255), threads = Math.max(2, Math.min(12, availableParallelism() - 4));
const data = { tris, bvh: shared(nodes), order: shared(order), lights, out, width, rays: 96 };
for (const patch of patches) {
  const row = new Int32Array(new SharedArrayBuffer(4));
  await Promise.all(Array.from({ length: threads }, () => new Promise((done, fail) => { const worker = new Worker(new URL('./contact-worker.mjs', import.meta.url), { workerData: { ...data, patch, row } }); worker.once('exit', done); worker.once('error', fail); })));
  // 邊緣多抹一圈，貼圖平滑放大時才不會吃到隔壁那一塊。
  const { at: [left, top, w, h] } = patch, copy = (tx, ty, sx, sy) => { if (tx < 0 || ty < 0 || tx >= width || ty >= height) return; for (let k = 0; k < 3; k++) out[(ty * width + tx) * 3 + k] = out[(sy * width + sx) * 3 + k]; };
  for (let x = -2; x < w + 2; x++) for (const y of [-2, -1, h, h + 1]) copy(left + x, top + y, left + Math.min(w - 1, Math.max(0, x)), top + Math.min(h - 1, Math.max(0, y)));
  for (let y = 0; y < h; y++) for (const x of [-2, -1, w, w + 1]) copy(left + x, top + y, left + Math.min(w - 1, Math.max(0, x)), top + y);
  console.log(patch.name, `${w}×${h}`, `${((Date.now() - started) / 1000).toFixed(1)} 秒`);
}
const file = resolve(root, 'public/assets/room3d/paint/contact.webp');
const { size } = await sharp(Buffer.from(out), { raw: { width, height, channels: 3 } }).blur(0.6).webp({ quality: 82, smartSubsample: true, effort: 6 }).toFile(file);
console.log(`三角形 ${tris.length / 9}，${threads} 個執行緒，輸出 ${Math.round(size / 1024)} KB`);
