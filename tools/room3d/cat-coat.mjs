/**
 * 貓的毛：照雕塑時用的同一組形狀（coat.json），算出每個頂點的毛流方向、毛長、虎斑位置、毛色區域，
 * 以及耳朵、頭、尾巴尖這些會輕輕動的部位各占多少。
 *
 * coat.json 的座標與 3D Builds 相同：公釐、z 朝上、臉朝 -y；頭部的形狀用頭自己的座標。
 *
 * 每個頂點 16 位元組：
 *   0–2 毛流方向（int8）　3 毛長（int8，127 = 25 mm）
 *   4–5 虎斑的位置（uint16，65535 = 2 m）　6–7 蓬鬆程度（uint16）
 *   8 虎斑多明顯　9 奶油色　10 粉紅的皮（耳內）　11 臉（改用臉部圖片上色）
 *   12 左耳　13 右耳　14 頭　15 尾巴尖
 */
export const FUR_MAX = 25, PHASE_MAX = 2000;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const add = (a, b, s = 1) => a.map((v, i) => v + b[i] * s);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const len = (a) => Math.hypot(...a);
const unit = (a) => { const l = len(a) || 1; return a.map((v) => v / l); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 先繞 x、再繞 y、再繞 z（度），和 3D Builds 的 turn 相同。 */
export function rotation([x, y, z]) {
  const [a, b, c] = [x, y, z].map((v) => v * Math.PI / 180), [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
  return [[cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa], [sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa], [-sb, cb * sa, cb * ca]];
}
const apply = (M, p) => M.map((r) => dot(r, p));
const undo = (M, p) => [0, 1, 2].map((i) => M[0][i] * p[0] + M[1][i] * p[1] + M[2][i] * p[2]);

function hash(i, j, k) { const t = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453; return (t - Math.floor(t)) * 2 - 1; }
function noise(x, y, z) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), u = smooth(0, 1, x - i), v = smooth(0, 1, y - j), w = smooth(0, 1, z - k), mix = (a, b, t) => a + (b - a) * t;
  return mix(mix(mix(hash(i, j, k), hash(i + 1, j, k), u), mix(hash(i, j + 1, k), hash(i + 1, j + 1, k), u), v),
    mix(mix(hash(i, j, k + 1), hash(i + 1, j, k + 1), u), mix(hash(i, j + 1, k + 1), hash(i + 1, j + 1, k + 1), u), v), w);
}

/** 沿著幾個點的平滑曲線，切成許多小段；每段記住粗細、走到哪裡與方向。 */
function curve(shape) {
  const { p } = shape, d = p.map((_, i) => { const v = Array.isArray(shape.d) ? shape.d[i] ?? shape.d.at(-1) : shape.d; return Array.isArray(v) ? v : [v, v, v]; });
  const g = (i) => (i < 0 ? add(p[0], sub(p[0], p[1])) : i >= p.length ? add(p.at(-1), sub(p.at(-1), p.at(-2))) : p[i]);
  const out = [];
  let walked = 0;
  for (let i = 0; i + 1 < p.length; i++) for (let s = 0; s < 10 || (i + 2 === p.length && s === 10); s++) {
    const t = s / 10, [a, b, c, e] = [g(i - 1), g(i), g(i + 1), g(i + 2)];
    const at = b.map((_, k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - e[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + e[k]) * t ** 3));
    if (out.length) walked += len(sub(at, out.at(-1).at));
    out.push({ at, r: d[i].map((v, k) => (v + (d[i + 1][k] - v) * t) / 2), u: walked });
  }
  out.forEach((q, i) => { q.dir = unit(sub(out[Math.min(out.length - 1, i + 1)].at, out[Math.max(0, i - 1)].at)); });
  return out;
}

function prepare(shape) {
  return shape.t === 'ball' ? { ...shape, half: shape.d.map((v) => v / 2), M: shape.turn ? rotation(shape.turn) : null } : { ...shape, line: curve(shape) };
}

/** 到形狀表面的大約距離（公釐）；線狀的一併回傳最近的那一段。 */
function reach(shape, p) {
  const one = (q, r) => { const e = q.map((v, i) => v / r[i]), k0 = len(e); if (k0 < 1e-5) return -Math.min(...r); return k0 * (k0 - 1) / len(e.map((v, i) => v / r[i])); };
  if (shape.t === 'ball') { let q = sub(shape.m ? [Math.abs(p[0]), p[1], p[2]] : p, shape.at); if (shape.M) q = undo(shape.M, q); return { d: one(q, shape.half) }; }
  let best = { d: 1e9 };
  for (const q of shape.line) { const d = one(sub(p, q.at), q.r); if (d < best.d) best = { d, q }; }
  return best;
}

/** 各區域：毛長（公釐）、虎斑、奶油色、蓬鬆。 */
const REGION = {
  body: [13, 1, 0, 0], belly: [15, 0.1, 0.7, 0.8], shoulder: [12, 0.8, 0.05, 0.1], haunch: [13, 0.95, 0, 0.05],
  leg: [7.5, 0.6, 0.2, 0], paw: [2.6, 0, 0.95, 0], tail: [13.5, 1, 0, 0],
  head: [6.5, 0, 0, 0], cheek: [9.5, 0, 0, 0.1], lid: [3.2, 0, 0, 0], bridge: [2.4, 0, 0, 0], muzzle: [3.8, 0, 0, 0], chin: [6, 0, 0, 0.3], nose: [0.4, 0, 0, 0],
};
const FACE_REGIONS = new Set(['head', 'cheek', 'lid', 'bridge', 'muzzle', 'chin', 'nose']);

/**
 * @param {object} spec coat.json
 * @param {ArrayLike<number>} positions 公尺、y 朝上（網頁座標）
 * @param {ArrayLike<number>} normals
 */
export function catCoat(spec, positions, normals) {
  const count = positions.length / 3, bytes = new Uint8Array(count * 16), view = new DataView(bytes.buffer);
  const body = spec.body.map(prepare), face = spec.face.map(prepare), turn = rotation(spec.head.turn), earTurn = rotation(spec.ear.turn);
  const spine = body.find((s) => s.n === 'spine'), tail = body.find((s) => s.n === 'tail');
  const spineEnd = spine.line.at(-1).u, tailEnd = tail.line.at(-1).u;
  const nose = spec.spots.nose;
  for (let i = 0; i < count; i++) {
    const p = [positions[i * 3] * 1000, -positions[i * 3 + 2] * 1000, positions[i * 3 + 1] * 1000], n = [normals[i * 3], -normals[i * 3 + 2], normals[i * 3 + 1]];
    const h = undo(turn, sub(p, spec.head.at)), hn = undo(turn, n), side = h[0] < 0 ? -1 : 1;
    const e = undo(earTurn, sub([Math.abs(h[0]), h[1], h[2]], spec.ear.at)), en = undo(earTurn, [hn[0] * side, hn[1], hn[2]]);

    // 離哪些形狀近，就混合哪些區域。
    const near = [];
    for (const s of body) near.push({ s, ...reach(s, p), k: 8 });
    for (const s of face) near.push({ s, ...reach(s, h), k: 3.2 });
    const min = Math.min(...near.map((o) => o.d));
    let sum = 0;
    for (const o of near) { o.w = Math.exp(-(o.d - min) / o.k); if (o.w < 0.01) o.w = 0; sum += o.w; }
    // 耳朵：從頭頂伸出去的那一片。
    const up = e[2] / spec.ear.h, ear = smooth(-0.02, 0.16, up) * smooth(26, 18, Math.abs(e[0]) - 6 * (1 - up)) * smooth(20, 14, Math.abs(e[1] - 3)) * smooth(0, 4, min + 6);

    let length = 0, stripe = 0, cream = 0, down = 0, phase = 0, onFace = 0, flow = [0, 0, 0];
    for (const { s, w, q } of near) {
      if (!w) continue;
      const a = w / sum, [l, st, cr, dn] = REGION[s.r];
      length += l * a; stripe += st * a; cream += cr * a; down += dn * a;
      let f, u;
      if (FACE_REGIONS.has(s.r)) {
        onFace += a;
        // 臉上的毛從鼻子往外長：額頭往後、兩頰往後下方。
        const g = unit(sub(h, nose));
        f = apply(turn, s.r === 'chin' ? unit([g[0], 0.6, -0.8]) : s.r === 'cheek' ? unit([g[0], g[1], g[2] - 0.35]) : g);
        u = -30 + h[1] * 0.4;
      } else if (s.n === 'spine') { f = add(q.dir, [0, 0, -0.5]); u = q.u; }
      else if (s.n === 'tail') { f = q.dir; u = spineEnd + 40 + q.u; }
      else if (s.r === 'haunch') { f = unit(sub(p, [104, 14, 128])); u = 330 + dot(sub(p, [122, 6, 100]), [-0.3, -0.5, -0.81]) * 1.05; }
      else if (s.r === 'shoulder') { f = add(unit(sub(p, [-96, -40, 108])), [0, 0, -0.4]); u = 70 + (92 - p[2]) * 0.6; }
      else if (s.r === 'belly') { f = [0.5, -0.3, -0.6]; u = 200 + p[0]; }
      else if (s.r === 'paw') { f = apply(rotation(s.turn), [1, 0, -0.1]); u = 150; }
      else if (q) { f = q.dir; u = 90 + q.u; }
      else { const c = spine.line.reduce((b, o) => { const d = len(sub(p, o.at)); return d < b.d ? { d, o } : b; }, { d: 1e9 }).o; f = add(c.dir, [0, 0, -0.5]); u = c.u; }
      flow = add(flow, unit(f), a);
      phase += u * a;
    }
    // 肚子底下與腿的內側顏色淺。
    cream = clamp(cream + (0.55 * smooth(-0.15, -0.75, n[2]) + 0.3 * smooth(62, 14, p[2]) * (1 - stripe * 0.6)) * (1 - onFace));
    // 每個人摸得出來的：毛有長有短，順向也不會完全一致。
    const [x, y, z] = p;
    const fluff = (1 - onFace) * (1 - ear);
    length *= 1 + 0.16 * fluff * noise(x / 21, y / 21, z / 21) + 0.12 * noise(x / 9, y / 9 + 4, z / 9);
    flow = add(flow, [noise(x / 34 + 4, y / 34, z / 34), noise(x / 34, y / 34 + 9, z / 34), noise(x / 34, y / 34, z / 34 + 5)], 0.3 * fluff + 0.08);
    flow = add(flow, [noise(x / 12 + 2, y / 12, z / 12), noise(x / 12, y / 12 + 7, z / 12), 0], 0.16 * fluff);
    // 靠近鼻子的毛最短；貼著地面的也收短。
    length *= 0.3 + 0.7 * smooth(3, 24, len(sub(h, nose)));

    let pink = 0;
    if (ear > 0.01) {
      const inside = smooth(0.1, 0.55, -en[1]) * smooth(24, 15, Math.abs(e[0]) + 10 * up) * smooth(-0.05, 0.12, up);
      const tuft = smooth(0.5, 0.02, up); // 耳根內側有一撮長毛
      const outer = 2.4 + 3.2 * smooth(0.35, 0, up);
      length = length * (1 - ear) + ear * (outer * (1 - inside) + inside * (0.9 + 7.5 * tuft));
      const f = unit(apply(turn, apply([[side, 0, 0], [0, 1, 0], [0, 0, 1]], apply(earTurn, inside > 0.4 ? [-0.35, -0.5, 0.8] : [0.05, 0.1, 1]))));
      flow = add(flow.map((v) => v * (1 - ear)), f, ear);
      pink = ear * inside;
      cream = cream * (1 - ear);
      stripe *= 1 - ear;
      onFace *= 1 - ear;
      down = down * (1 - ear) + pink * 0.6;
    }
    flow = unit(add(flow, n, -dot(flow, n)));

    const wHead = smooth(26, 2, Math.min(...near.filter((o) => FACE_REGIONS.has(o.s.r)).map((o) => o.d))) * smooth(2, 26, Math.min(...near.filter((o) => !FACE_REGIONS.has(o.s.r) && o.s.r !== 'paw').map((o) => o.d)) + 14);
    const tailAt = reach(tail, p), wTail = (near.find((o) => o.s === tail).w / sum) * smooth(0.5, 1, tailAt.q.u / tailEnd);

    const o = i * 16;
    // 存成網頁座標。
    [flow[0], flow[2], -flow[1]].forEach((v, k) => view.setInt8(o + k, Math.round(clamp(v, -1, 1) * 127)));
    view.setInt8(o + 3, Math.round(clamp(length / FUR_MAX) * 127));
    view.setUint16(o + 4, Math.round(clamp((phase + 100) / PHASE_MAX) * 65535), true);
    view.setUint16(o + 6, Math.round(clamp(down) * 65535), true);
    [stripe, cream, pink, onFace, side > 0 ? ear : 0, side < 0 ? ear : 0, Math.max(wHead, ear), wTail].forEach((v, k) => { bytes[o + 8 + k] = Math.round(clamp(v) * 255); });
  }
  return bytes;
}
