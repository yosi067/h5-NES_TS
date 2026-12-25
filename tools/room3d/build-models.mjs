/**
 * 把 3D Builds 匯出的零件（STL + manifest.json）編成 3D 收藏室用的模型檔。
 *
 *   node tools/room3d/build-models.mjs --hardware <資料夾> --room <資料夾> --cat <資料夾> [--toys <資料夾>] [--season <資料夾>] [--rays 48]
 *
 * 產出 public/assets/room3d/models.json 與 models.bin，以及另外下載的小包：
 * toys（收藏扭蛋的玩具，進房間後才載）、season-<節日>（當季才載）。
 *
 * - 不會動的零件依材質合併，一種材質只畫一次（手機的繪製次數因此很低）
 * - 頂點色 RGB = 零件顏色，A = 預先算好的環境遮蔽，執行時不必再算
 * - 以 meshopt 壓縮
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { catCoat } from './cat-coat.mjs';
import { bounds, buildBvh, makeTransform, readStl, splitPieces, tessellate, toIndexed, transformSoup } from './geometry.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean)
  .map((s) => { const [k, ...v] = s.trim().split(' '); return [k, v.join(' ')]; }));
const rays = Number(args.rays || 48);
const outDir = resolve(root, args.out || 'public/assets/room3d');
const placements = JSON.parse(readFileSync(resolve(root, 'src/room3d/placements.json'), 'utf8'));

const readManifest = (dir) => (dir && existsSync(resolve(dir, 'manifest.json'))
  ? JSON.parse(readFileSync(resolve(dir, 'manifest.json'), 'utf8')) : { models: {} });
const hardware = readManifest(args.hardware);
const room = readManifest(args.room);
const cat = readManifest(args.cat);
const toys = readManifest(args.toys);
const season = readManifest(args.season);

/** 大面積材質要切細，AO 與烘焙光才有足夠的頂點可存。 */
const MAX_EDGE = { brick: 0.32, concrete: 0.3, wood: 0.42, darkwood: 0.5, fabric: 0.25, cork: 0.2 };
/** 這些角色會自己動、自己發光或貼動態畫面，各自獨立成一個網格。 */
const SEPARATE_ROLES = /(^|_)(led|lamp|screen|poster|vending|hex|neon|bulb|marquee|glass|rgb)(_|\d|$)/;

const hex = (c) => { const n = parseInt(c.replace('#', '').slice(0, 6), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const toMeters = ([x, y, z]) => [x / 1000, z / 1000, -y / 1000];

/** @type {Array<{key:string, role:string|null, finish:string, color:number[], soup:Float32Array}>} */
const pieces = [];
/** 玩的時候會放大到整個畫面的機器：各自成一組，座標精度才夠細。 */
const CLOSE_UP = new Set(['gb', 'gg']);
/** 由網頁重複擺放的小物，保留自己的座標。 */
const isProp = (id) => /^(can|bottle)_/.test(id);
/** 由網頁自己擺放、各部位可以分開動的東西（扭蛋、貓、圖釘）：每個部位各存一份，座標以自己的原點為準。 */
const isFigure = (id) => /^(capsule|cat|pin$)/.test(id);
/** 櫃子空格裡的書和雜物：以後那一格要放卡帶時可以整格收起來。 */
const isFiller = (id) => /^filler_/.test(id);
const anchors = {};

/**
 * 會動的部位：從模型裡挑出既有的零件，各自成組（形狀不變，只是分開存）。座標是房間座標（公尺）。
 * pick(這一塊的範圍, 檔名) 決定整塊要不要動；above 用在連成一體的零件，只取這個高度以上的面。
 */
const inside = (box, min, max) => box.min.every((v, a) => v >= min[a] - 0.004) && box.max.every((v, a) => v <= max[a] + 0.004);
const MOVING = [
  { id: 'chair', owner: 'desk', pivot: [-4.42, 0, 1.48], pick: (box, file) => /chair/.test(file) || (/black/.test(file) && inside(box, [-4.73, 0, 1.13], [-4.09, 0.72, 1.85])), above: 0.3 },
  { id: 'flap', owner: 'vending', pivot: [4.972, 0.407, 0.97], pick: (box, file) => /trim|metal/.test(file) && inside(box, [4.964, 0.229, 0.699], [4.998, 0.412, 1.245]) },
];
/** 模型自己標了角色的活動零件：角色 → 代號與轉軸的來源。 */
const MOVING_ROLES = {
  gacha_dial: ['dial', (a) => a.dial.pivot], gacha_flap: ['outlet', (a) => a.flap.pivot],
  clock_hour: ['hour', (a) => a.center], clock_minute: ['minute', (a) => a.center], clock_second: ['second', (a) => a.center],
};
const movingPivots = {};
/** 扭蛋機裡那堆蛋：轉的時候一起抖動。 */
const isPile = (id, file) => id === 'gacha' && /capsule_/.test(file);
function takeMoving(owner, file, soup, role, model) {
  const named = MOVING_ROLES[role];
  if (named) { movingPivots[named[0]] = toMeters(named[1](model.anchors)); return [{ soup, moving: named[0] }]; }
  if (isPile(owner, file)) { movingPivots.pile = [0, 0, 0]; return [{ soup, moving: 'pile' }]; }
  const rules = MOVING.filter((rule) => rule.owner === owner);
  if (!rules.length) return [{ soup, moving: null }];
  const out = [], rest = [];
  for (const piece of splitPieces(soup)) {
    const rule = rules.find((item) => item.pick(bounds(piece), file));
    if (!rule) { rest.push(piece); continue; }
    const up = [], down = [];
    for (let i = 0; i < piece.length; i += 9) {
      const lowest = Math.min(piece[i + 1], piece[i + 4], piece[i + 7]);
      (rule.above === undefined || lowest >= rule.above ? up : down).push(...piece.subarray(i, i + 9));
    }
    if (up.length) out.push({ soup: Float32Array.from(up), moving: rule.id });
    if (down.length) rest.push(Float32Array.from(down));
  }
  if (rest.length) {
    const all = new Float32Array(rest.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of rest) { all.set(part, at); at += part.length; }
    out.push({ soup: all, moving: null });
  }
  return out;
}

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

function simplify(mesh, ratio, error = 0.02) {
  const target = Math.floor(mesh.index.length / 3 * ratio) * 3;
  const [index] = MeshoptSimplifier.simplify(mesh.index, mesh.positions, 3, target, error);
  const soup = new Float32Array(index.length * 3);
  index.forEach((v, i) => soup.set(mesh.positions.subarray(v * 3, v * 3 + 3), i * 3));
  return soup;
}

function mapAnchors(source, apply, scale) {
  if (Array.isArray(source)) {
    if (source.length === 3 && source.every((v) => typeof v === 'number')) return apply(toMeters(source));
    return source.map((item) => mapAnchors(item, apply, scale));
  }
  if (source && typeof source === 'object') {
    const out = {};
    for (const [key, value] of Object.entries(source)) {
      const isLength = typeof value === 'number' && !/deg|count|rows|cols|bays|index|cells/i.test(key);
      out[key] = isLength ? value / 1000 * scale : mapAnchors(value, apply, scale);
    }
    return out;
  }
  return source;
}

/** 螢幕開口後面到機身後板還有多深（公尺）；網頁用它決定弧面玻璃能彎多少。 */
function roomBehind(soup, screen, rotYDeg) {
  const tilt = (screen.tiltDeg || 0) * Math.PI / 180, turn = rotYDeg * Math.PI / 180;
  const rotate = ([x, y, z]) => {
    const y1 = y * Math.cos(tilt) + z * Math.sin(tilt), z1 = -y * Math.sin(tilt) + z * Math.cos(tilt);
    return [x * Math.cos(turn) + z1 * Math.sin(turn), y1, -x * Math.sin(turn) + z1 * Math.cos(turn)];
  };
  const dir = rotate([0, 0, -1]);
  let nearest = 0.2;
  for (const u of [-0.92, 0, 0.92]) for (const v of [-0.92, 0, 0.92]) {
    const o = rotate([u * screen.w / 2, v * screen.h / 2, 0]).map((n, a) => n + screen.center[a]);
    for (let t = 0; t < soup.length; t += 9) {
      const e1 = [soup[t + 3] - soup[t], soup[t + 4] - soup[t + 1], soup[t + 5] - soup[t + 2]];
      const e2 = [soup[t + 6] - soup[t], soup[t + 7] - soup[t + 1], soup[t + 8] - soup[t + 2]];
      const h = [dir[1] * e2[2] - dir[2] * e2[1], dir[2] * e2[0] - dir[0] * e2[2], dir[0] * e2[1] - dir[1] * e2[0]];
      const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
      if (Math.abs(det) < 1e-12) continue;
      const q = [o[0] - soup[t], o[1] - soup[t + 1], o[2] - soup[t + 2]];
      const a = (q[0] * h[0] + q[1] * h[1] + q[2] * h[2]) / det;
      if (a < 0 || a > 1) continue;
      const k = [q[1] * e1[2] - q[2] * e1[1], q[2] * e1[0] - q[0] * e1[2], q[0] * e1[1] - q[1] * e1[0]];
      const b = (dir[0] * k[0] + dir[1] * k[1] + dir[2] * k[2]) / det;
      if (b < 0 || a + b > 1) continue;
      const far = (e2[0] * k[0] + e2[1] * k[1] + e2[2] * k[2]) / det;
      if (far > 1e-4 && far < nearest) nearest = far;
    }
  }
  return Math.round(nearest * 1e4) / 1e4;
}

function addModel(id, dir, model, place) {
  const soups = model.parts.map((part) => readStl(resolve(dir, part.file)));
  const all = new Float32Array(soups.reduce((sum, s) => sum + s.length, 0));
  let at = 0;
  for (const s of soups) { all.set(s, at); at += s.length; }
  const box = bounds(all);
  const { scale = 1, rotY = 0 } = place;
  const spin = makeTransform({ scale, rotY });
  const corners = [];
  for (const x of [box.min[0], box.max[0]]) for (const z of [box.min[2], box.max[2]]) corners.push(spin([x, 0, z]));
  const minX = Math.min(...corners.map((c) => c[0])), maxX = Math.max(...corners.map((c) => c[0]));
  const minZ = Math.min(...corners.map((c) => c[2])), maxZ = Math.max(...corners.map((c) => c[2]));
  const t = [
    place.backX !== undefined ? place.backX - maxX : place.x - (minX + maxX) / 2,
    place.y - box.min[1] * scale,
    place.backZ !== undefined ? place.backZ - minZ : place.z - (minZ + maxZ) / 2,
  ];
  const fn = makeTransform({ scale, rotY, t });
  model.parts.forEach((part, i) => {
    let soup = soups[i];
    if (place.simplify) soup = simplify(toIndexed(soup), place.simplify);
    const tinted = place.tint && /side|panel|body|cabinet|art/i.test(part.file) ? place.tint : part.color;
    pieces.push({ key: `${id}/${part.file.split('/').pop().replace(/\.stl$/, '')}`, role: part.role || null, finish: part.finish || 'plastic', color: hex(tinted), soup: transformSoup(soup, fn), owner: id });
  });
  const world = bounds(transformSoup(all, fn));
  anchors[id] = { ...mapAnchors(model.anchors || {}, fn, scale), rotY, scale, box: { min: world.min, max: world.max } };
  const { screen } = anchors[id];
  if (screen) screen.depthBehind = roomBehind(transformSoup(all, fn), screen, rotY);
}

for (const [id, place] of Object.entries(placements.models)) {
  if (hardware.models[id]) addModel(id, args.hardware, hardware.models[id], place);
  else console.warn(`尚未匯出：${id}`);
}
for (const place of placements.arcades) {
  if (hardware.models.arcade) addModel(place.id, args.hardware, hardware.models.arcade, place);
}
for (const [id, model] of Object.entries(room.models)) {
  if (isProp(id) || isFigure(id)) continue;
  for (const part of model.parts) {
    // 地毯的花紋畫在貼圖上；凸起的花紋零件只會在邊緣留下黑線。
    if (/rug_pattern/.test(part.file)) continue;
    let soup = readStl(resolve(args.room, part.file));
    if (MAX_EDGE[part.finish] && !SEPARATE_ROLES.test(part.role || '')) soup = tessellate(soup, MAX_EDGE[part.finish]);
    for (const piece of takeMoving(id, part.file, soup, part.role, model)) {
      pieces.push({ key: `${id}/${part.file.split('/').pop().replace(/\.stl$/, '')}`, role: isFiller(id) ? id : part.role || null, finish: isFiller(id) ? 'plastic' : part.finish || 'plastic', color: hex(part.color || '#888888'), soup: piece.soup, owner: id, moving: piece.moving });
    }
  }
  anchors[id] = mapAnchors(model.anchors || {}, (p) => p, 1);
}

// ---------- 銲接 ----------
for (const piece of pieces) Object.assign(piece, toIndexed(piece.soup, piece.moving === 'pile' ? 62 : piece.finish === 'leather' || piece.finish === 'fabric' ? 50 : 36));

// ---------- 環境遮蔽 ----------
/** 替每個頂點算出被 blockers 擋住多少天光，存在 list 各自的 ao。 */
async function shade(list, blockers, maxDist, threads) {
  const total = blockers.reduce((sum, soup) => sum + soup.length, 0);
  const tris = new Float32Array(total);
  { let at = 0; for (const soup of blockers) { tris.set(soup, at); at += soup.length; } }
  const started = Date.now();
  const { nodes, order } = buildBvh(tris);
  const pointCount = list.reduce((sum, p) => sum + p.positions.length / 3, 0);
  const points = new Float32Array(pointCount * 3), normals = new Float32Array(pointCount * 3);
  { let at = 0; for (const p of list) { points.set(p.positions, at); normals.set(p.normals, at); at += p.positions.length; } }
  const chunk = Math.ceil(pointCount / threads);
  const parts = await Promise.all(Array.from({ length: threads }, (_, i) => new Promise((done, fail) => {
    const from = i * chunk, to = Math.min(pointCount, from + chunk);
    if (from >= to) return done(new Uint8Array(0));
    const worker = new Worker(new URL('./ao-worker.mjs', import.meta.url), { workerData: { tris, bvh: nodes, order, points, normals, from, to, rays, maxDist } });
    worker.once('message', done); worker.once('error', fail);
  })));
  { const ao = Buffer.concat(parts); let at = 0; for (const p of list) { const n = p.positions.length / 3; p.ao = ao.subarray(at, at + n); at += n; } }
  console.log(`AO：${pointCount} 頂點、${total / 9} 三角形，${((Date.now() - started) / 1000).toFixed(1)} 秒`);
}
await shade(pieces, pieces.filter((p) => p.finish !== 'glass' && p.owner !== 'ladder' && !/^neon|(^|_)led/.test(p.role || '')).map((p) => p.soup), 1.4, 6);

// ---------- 合併與壓縮 ----------
const chunks = [];
let byteLength = 0;
const store = (bytes) => { const at = byteLength; chunks.push(Buffer.from(bytes)); byteLength += bytes.length; const pad = (4 - byteLength % 4) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); byteLength += pad; } return [at, bytes.length]; };

/** @param extra 每個頂點另外 16 位元組的資料（貓的毛）；頂點重新排序時跟著一起排，並多存一份遠看用的粗略網格。 */
function encode(list, extra = null) {
  const vertexCount = list.reduce((sum, p) => sum + p.positions.length / 3, 0);
  const stride = 16;
  const data = new Uint8Array(vertexCount * stride);
  const view = new DataView(data.buffer);
  const index = new Uint32Array(list.reduce((sum, p) => sum + p.index.length, 0));
  const merged = new Float32Array(vertexCount * 3);
  { let at = 0; for (const p of list) { merged.set(p.positions, at); at += p.positions.length; } }
  const box = bounds(merged);
  const extent = Math.max(...box.size, 1e-4);
  let v = 0, i = 0;
  for (const p of list) {
    for (const k of p.index) index[i++] = k + v;
    for (let n = 0; n < p.positions.length / 3; n++, v++) {
      for (let a = 0; a < 3; a++) {
        view.setUint16(v * stride + a * 2, Math.round((p.positions[n * 3 + a] - box.min[a]) / extent * 65535), true);
        view.setInt8(v * stride + 8 + a, Math.round(p.normals[n * 3 + a] * 127));
        data[v * stride + 12 + a] = p.color[a];
      }
      data[v * stride + 15] = p.ao ? p.ao[n] : 255;
    }
  }
  const [remap, unique] = MeshoptEncoder.reorderMesh(index, true, false);
  const ordered = new Uint8Array(unique * stride);
  for (let n = 0; n < vertexCount; n++) if (remap[n] !== 0xffffffff) ordered.set(data.subarray(n * stride, n * stride + stride), remap[n] * stride);
  const fur = {};
  if (extra) {
    const sorted = new Uint8Array(unique * 16);
    for (let n = 0; n < vertexCount; n++) if (remap[n] !== 0xffffffff) sorted.set(extra.subarray(n * 16, n * 16 + 16), remap[n] * 16);
    const at = new Float32Array(unique * 3);
    for (let n = 0; n < vertexCount; n++) if (remap[n] !== 0xffffffff) at.set(merged.subarray(n * 3, n * 3 + 3), remap[n] * 3);
    const [far] = MeshoptSimplifier.simplify(index, at, 3, Math.floor(index.length * 0.36 / 3) * 3, 0.02);
    fur.f = store(MeshoptEncoder.encodeVertexBuffer(sorted, unique, 16));
    fur.far = store(MeshoptEncoder.encodeIndexBuffer(new Uint8Array(far.buffer, far.byteOffset, far.byteLength), far.length, 4));
    fur.farIndices = far.length;
  }
  return {
    ...fur,
    v: store(MeshoptEncoder.encodeVertexBuffer(ordered, unique, stride)), vertices: unique,
    i: store(MeshoptEncoder.encodeIndexBuffer(new Uint8Array(index.buffer), index.length, 4)), indices: index.length,
    min: box.min, extent,
  };
}

const isSeparate = (piece) => !piece.moving && (SEPARATE_ROLES.test(piece.role || '') || piece.finish === 'glass' || piece.finish === 'emissive' || piece.finish === 'picture' || piece.owner === 'ladder');
const output = { version: 1, meshes: [], carts: {}, props: {}, figures: {}, anchors };
const buckets = new Map();
for (const piece of pieces) {
  if (isSeparate(piece)) continue;
  const key = piece.moving ? `move:${piece.moving}:${piece.finish}` : isFiller(piece.owner) ? piece.owner : CLOSE_UP.has(piece.owner) ? `${piece.owner}:${piece.finish}` : piece.finish;
  const list = buckets.get(key);
  if (list) list.push(piece); else buckets.set(key, [piece]);
}
for (const [key, list] of buckets) {
  const { moving, finish, owner } = list[0];
  if (isFiller(owner)) { output.meshes.push({ name: `static:${key}`, role: owner, finish, ...encode(list) }); continue; }
  output.meshes.push(moving ? { name: key, role: `move:${moving}`, finish, ...encode(list) } : { name: `static:${key}`, finish, ...encode(list) });
}
anchors.moving = Object.fromEntries([...MOVING.map((rule) => [rule.id, { pivot: rule.pivot }]), ...Object.entries(movingPivots).map(([id, pivot]) => [id, { pivot }])]);
for (const piece of pieces) {
  if (!isSeparate(piece)) continue;
  output.meshes.push({ name: piece.key, role: piece.role || (piece.owner === 'ladder' ? 'ladder' : piece.finish), owner: piece.owner, finish: piece.finish, color: piece.color, ...encode([piece]) });
}
for (const [id, model] of Object.entries(hardware.models)) {
  if (!id.startsWith('cart_')) continue;
  const list = model.parts.map((part) => {
    const mesh = toIndexed(readStl(resolve(args.hardware, part.file)), 40);
    return { ...mesh, color: hex(part.color || '#888888'), role: part.role || null };
  });
  const box = bounds(Float32Array.from(list.flatMap((p) => Array.from(p.positions))));
  output.carts[id.slice(5)] = { ...encode(list), box, anchors: mapAnchors(model.anchors || {}, (p) => p, 1) };
}

for (const [id, model] of Object.entries(room.models)) {
  if (!isProp(id)) continue;
  // 顏色只用來分辨瓶蓋（黑）與容器（白），實際顏色由網頁印上去。
  const list = model.parts.map((part) => ({ ...toIndexed(readStl(resolve(args.room, part.file)), 40), color: /cap/i.test(part.file + (part.role || '')) ? [0, 0, 0] : [255, 255, 255] }));
  const box = bounds(Float32Array.from(list.flatMap((p) => Array.from(p.positions))));
  output.props[id] = { ...encode(list), box, anchors: mapAnchors(model.anchors || {}, (p) => p, 1) };
}

for (const [dir, source] of [[args.room, room], [args.cat, cat]]) {
  for (const [id, model] of Object.entries(source.models)) {
    if (!isFigure(id)) continue;
    const list = model.parts.map((part) => {
      const soup = readStl(resolve(dir, part.file));
      return { soup, ...toIndexed(soup, part.finish === 'fur' ? 180 : id === 'capsule' ? 60 : 40), color: hex(part.color || '#888888'), role: part.role || id, finish: part.finish || 'plastic' };
    });
    const box = bounds(Float32Array.from(list.flatMap((p) => Array.from(p.positions))));
    // 貓坐在東西上面：腳邊與肚子下方要有接觸的暗影，所以底下墊一片看不見的地板一起算。
    if (id.startsWith('cat')) await shade(list, [...list.map((p) => p.soup), Float32Array.from([-1, 0, -1, -1, 0, 1, 1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0, -1])], 0.16, 4);
    const coat = model.coat && JSON.parse(readFileSync(resolve(dir, model.coat), 'utf8'));
    output.figures[id] = { box, anchors: mapAnchors(model.anchors || {}, (p) => p, 1), parts: list.map((part) => ({ role: part.role, finish: part.finish, color: part.color, ...encode([part], coat && part.finish === 'fur' ? catCoat(coat, part.positions, part.normals) : null) })) };
  }
}

mkdirSync(outDir, { recursive: true });
/** 把目前累積的內容存成一組 json＋bin，然後從頭累積下一組。 */
function save(name, data) {
  writeFileSync(resolve(outDir, `${name}.bin`), Buffer.concat(chunks));
  writeFileSync(resolve(outDir, `${name}.json`), JSON.stringify(data));
  console.log(`${name}.bin ${(byteLength / 1024).toFixed(0)} KB、${name}.json ${(JSON.stringify(data).length / 1024).toFixed(0)} KB`);
  chunks.length = byteLength = 0;
}
const triangles = [...output.meshes].reduce((sum, m) => sum + m.indices / 3, 0);
console.log(`${output.meshes.length} 個網格、${Math.round(triangles)} 三角形`);
save('models', output);

/** 同一個角色、同一種材質的零件合成一個網格；顏色在頂點上。 */
function grouped(list) {
  const groups = new Map();
  for (const part of list) {
    const key = `${part.role ?? ''}|${part.finish}`;
    if (groups.has(key)) groups.get(key).push(part); else groups.set(key, [part]);
  }
  return [...groups.values()];
}

// ---------- 收藏扭蛋的玩具 ----------
if (Object.keys(toys.models).length) {
  const pack = { version: 1, meshes: [], carts: {}, figures: {}, anchors: {} };
  for (const [id, model] of Object.entries(toys.models)) {
    const list = model.parts.map((part) => {
      const soup = readStl(resolve(args.toys, part.file));
      return { soup, ...toIndexed(soup, part.crease ?? 42), color: hex(part.color || '#888888'), role: part.role || null, finish: part.finish || 'plastic' };
    });
    const box = bounds(Float32Array.from(list.flatMap((p) => Array.from(p.positions))));
    // 腳下墊一片看不見的板子，站在底座上才有接觸的暗影。
    await shade(list, [...list.filter((p) => p.finish !== 'glass').map((p) => p.soup), Float32Array.from([-1, 0, -1, -1, 0, 1, 1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0, -1])], 0.12, 4);
    pack.figures[id] = { box, name: model.name ?? id, anchors: mapAnchors(model.anchors || {}, (p) => p, 1), parts: grouped(list).map((parts) => ({ role: parts[0].role ?? 'body', finish: parts[0].finish, color: parts[0].color, ...encode(parts) })) };
  }
  save('toys', pack);
}

// ---------- 節日擺飾 ----------
for (const [id, model] of Object.entries(season.models)) {
  const list = model.parts.map((part) => {
    const soup = readStl(resolve(args.season, part.file));
    return { soup, ...toIndexed(soup, part.crease ?? (part.finish === 'leaf' ? 60 : 42)), color: hex(part.color || '#888888'), role: part.role || null, finish: part.finish || 'plastic' };
  });
  const solid = pieces.filter((p) => p.finish !== 'glass' && p.owner !== 'ladder' && !/^neon|(^|_)led/.test(p.role || '')).map((p) => p.soup);
  await shade(list, [...solid, ...list.filter((p) => p.finish !== 'emissive').map((p) => p.soup)], 0.9, 6);
  save(`season-${id}`, {
    version: 1, carts: {}, anchors: { [id]: mapAnchors(model.anchors || {}, (p) => p, 1) },
    meshes: grouped(list).map((parts) => ({ name: `${id}:${parts[0].role ?? parts[0].finish}`, role: parts[0].role, owner: id, finish: parts[0].finish, color: parts[0].color, ...encode(parts) })),
  });
}
