/** 3D Builds 匯出的 STL → 帶平滑法線、可合併的網格。座標一律轉成公尺、Y 向上。 */
import { readFileSync } from 'node:fs';

/** 讀 STL（二進位或文字），回傳每三角形 9 個座標的陣列（公尺，x 右 / y 上 / z 朝觀眾）。 */
export function readStl(file) {
  const buffer = readFileSync(file);
  const triangles = buffer.length >= 84 ? buffer.readUInt32LE(80) : 0;
  const out = [];
  const push = (x, y, z) => out.push(x / 1000, z / 1000, -y / 1000);
  if (buffer.length === 84 + triangles * 50) {
    for (let i = 0; i < triangles; i++) {
      const at = 84 + i * 50 + 12;
      for (let v = 0; v < 3; v++) push(buffer.readFloatLE(at + v * 12), buffer.readFloatLE(at + v * 12 + 4), buffer.readFloatLE(at + v * 12 + 8));
    }
  } else {
    for (const m of buffer.toString('utf8').matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) push(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  return Float32Array.from(out);
}

export function bounds(soup) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < soup.length; i += 3) for (let a = 0; a < 3; a++) {
    if (soup[i + a] < min[a]) min[a] = soup[i + a];
    if (soup[i + a] > max[a]) max[a] = soup[i + a];
  }
  return { min, max, size: max.map((v, a) => v - min[a]), center: max.map((v, a) => (v + min[a]) / 2) };
}

/** 依相連的頂點把零件拆成一塊一塊。 */
export function splitPieces(soup) {
  const parent = new Map();
  const find = (a) => { while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a); } return a; };
  const count = soup.length / 9, first = new Array(count);
  for (let t = 0; t < count; t++) {
    let root = null;
    for (let v = 0; v < 3; v++) {
      const key = [0, 1, 2].map((a) => Math.round(soup[t * 9 + v * 3 + a] * 1e5)).join();
      if (!parent.has(key)) parent.set(key, key);
      const r = find(key);
      if (root === null) { root = r; first[t] = key; } else parent.set(r, root);
    }
  }
  const groups = new Map();
  for (let t = 0; t < count; t++) {
    const root = find(first[t]);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(t);
  }
  return [...groups.values()].map((list) => {
    const out = new Float32Array(list.length * 9);
    list.forEach((t, i) => out.set(soup.subarray(t * 9, t * 9 + 9), i * 9));
    return out;
  });
}

/** 縮放 → 繞 Y 旋轉 → 平移。 */
export function makeTransform({ scale = 1, rotY = 0, t = [0, 0, 0] }) {
  const c = Math.cos(rotY * Math.PI / 180);
  const s = Math.sin(rotY * Math.PI / 180);
  return ([x, y, z]) => [(x * c + z * s) * scale + t[0], y * scale + t[1], (-x * s + z * c) * scale + t[2]];
}

export function transformSoup(soup, fn) {
  const out = new Float32Array(soup.length);
  for (let i = 0; i < soup.length; i += 3) out.set(fn([soup[i], soup[i + 1], soup[i + 2]]), i);
  return out;
}

/** 把過長的邊切短（只看邊長，所以相鄰三角形不會裂開），讓大平面也存得下 AO 與烘焙光。 */
export function tessellate(soup, maxEdge) {
  let tris = [];
  for (let i = 0; i < soup.length; i += 9) tris.push(Array.from(soup.subarray(i, i + 9)));
  const limit = maxEdge * maxEdge;
  for (let pass = 0; pass < 10; pass++) {
    const next = [];
    let split = false;
    for (const t of tris) {
      const p = [t.slice(0, 3), t.slice(3, 6), t.slice(6, 9)];
      const cut = [0, 1, 2].map((e) => {
        const a = p[e], b = p[(e + 1) % 3];
        return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 > limit;
      });
      const n = cut.filter(Boolean).length;
      if (n === 0) { next.push(t); continue; }
      split = true;
      const mid = (e) => { const a = p[e], b = p[(e + 1) % 3]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]; };
      const add = (a, b, c) => next.push([...a, ...b, ...c]);
      if (n === 3) {
        const m0 = mid(0), m1 = mid(1), m2 = mid(2);
        add(p[0], m0, m2); add(m0, p[1], m1); add(m2, m1, p[2]); add(m0, m1, m2);
      } else if (n === 1) {
        const e = cut.indexOf(true), m = mid(e);
        add(p[e], m, p[(e + 2) % 3]); add(m, p[(e + 1) % 3], p[(e + 2) % 3]);
      } else {
        const keep = cut.indexOf(false), a = p[(keep + 1) % 3], b = p[(keep + 2) % 3], c = p[keep];
        const m1 = mid((keep + 1) % 3), m2 = mid((keep + 2) % 3);
        add(a, m1, c); add(m1, m2, c); add(m1, b, m2);
      }
    }
    tris = next;
    if (!split) break;
  }
  return Float32Array.from(tris.flat());
}

/** 銲接頂點並依折角產生平滑法線：小於 crease 度的相鄰面共用法線，其餘保留銳邊。 */
export function toIndexed(soup, creaseDeg = 36) {
  const triCount = soup.length / 9;
  const faceNormal = new Float32Array(triCount * 3);
  const keep = [];
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const ux = soup[o + 3] - soup[o], uy = soup[o + 4] - soup[o + 1], uz = soup[o + 5] - soup[o + 2];
    const vx = soup[o + 6] - soup[o], vy = soup[o + 7] - soup[o + 1], vz = soup[o + 8] - soup[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (Math.hypot(nx, ny, nz) < 1e-12) continue;
    faceNormal.set([nx, ny, nz], t * 3);
    keep.push(t);
  }
  const corners = new Map();
  const keyOf = (i) => `${Math.round(soup[i] * 2e4)},${Math.round(soup[i + 1] * 2e4)},${Math.round(soup[i + 2] * 2e4)}`;
  for (const t of keep) for (let v = 0; v < 3; v++) {
    const k = keyOf(t * 9 + v * 3);
    const list = corners.get(k);
    if (list) list.push(t); else corners.set(k, [t]);
  }
  const cos = Math.cos(creaseDeg * Math.PI / 180);
  const positions = [], normals = [], index = [];
  const unique = new Map();
  for (const t of keep) {
    const n = faceNormal.subarray(t * 3, t * 3 + 3);
    const nl = Math.hypot(n[0], n[1], n[2]);
    for (let v = 0; v < 3; v++) {
      const i = t * 9 + v * 3;
      const k = keyOf(i);
      let x = 0, y = 0, z = 0;
      for (const other of corners.get(k)) {
        const m = faceNormal.subarray(other * 3, other * 3 + 3);
        const ml = Math.hypot(m[0], m[1], m[2]);
        if ((n[0] * m[0] + n[1] * m[1] + n[2] * m[2]) / (nl * ml) >= cos) { x += m[0]; y += m[1]; z += m[2]; }
      }
      const l = Math.hypot(x, y, z) || 1;
      x /= l; y /= l; z /= l;
      const id = `${k}|${Math.round(x * 60)},${Math.round(y * 60)},${Math.round(z * 60)}`;
      let at = unique.get(id);
      if (at === undefined) {
        at = positions.length / 3;
        unique.set(id, at);
        positions.push(soup[i], soup[i + 1], soup[i + 2]);
        normals.push(x, y, z);
      }
      index.push(at);
    }
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), index: Uint32Array.from(index) };
}

/** 三角形的包圍盒樹：每個節點 8 個數（最小、最大、起點、數量），數量 0 代表還有兩個子節點。 */
export function buildBvh(tris) {
  const count = tris.length / 9;
  const order = new Uint32Array(count).map((_, i) => i);
  const c = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) for (let a = 0; a < 3; a++) c[i * 3 + a] = (tris[i * 9 + a] + tris[i * 9 + 3 + a] + tris[i * 9 + 6 + a]) / 3;
  const nodes = [];
  const build = (from, to) => {
    const id = nodes.length / 8;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], clo = [...lo], chi = [...hi];
    for (let i = from; i < to; i++) {
      const o = order[i];
      for (let a = 0; a < 3; a++) {
        for (let v = 0; v < 3; v++) { const p = tris[o * 9 + v * 3 + a]; if (p < lo[a]) lo[a] = p; if (p > hi[a]) hi[a] = p; }
        const q = c[o * 3 + a]; if (q < clo[a]) clo[a] = q; if (q > chi[a]) chi[a] = q;
      }
    }
    nodes.push(lo[0] - 1e-5, lo[1] - 1e-5, lo[2] - 1e-5, hi[0] + 1e-5, hi[1] + 1e-5, hi[2] + 1e-5, from, to - from);
    if (to - from <= 6) return id;
    const axis = [0, 1, 2].sort((a, b) => (chi[b] - clo[b]) - (chi[a] - clo[a]))[0];
    order.subarray(from, to).sort((a, b) => c[a * 3 + axis] - c[b * 3 + axis]);
    const mid = (from + to) >> 1;
    build(from, mid);
    nodes[id * 8 + 6] = build(mid, to);
    nodes[id * 8 + 7] = 0;
    return id;
  };
  if (count > 0) build(0, count);
  return { nodes: Float64Array.from(nodes), order };
}

/** 從一點往某個方向看出去，多遠會碰到東西；limit 之內沒有就回傳 limit。 */
export function tracer(tris, bvh, order) {
  const stack = new Int32Array(128);
  return (ox, oy, oz, dx, dy, dz, limit) => {
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    let sp = 0;
    let best = limit;
    stack[sp++] = 0;
    while (sp > 0) {
      const n = stack[--sp] * 8;
      const t1 = (bvh[n] - ox) * ix, t2 = (bvh[n + 3] - ox) * ix;
      const t3 = (bvh[n + 1] - oy) * iy, t4 = (bvh[n + 4] - oy) * iy;
      const t5 = (bvh[n + 2] - oz) * iz, t6 = (bvh[n + 5] - oz) * iz;
      const near = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
      const far = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));
      if (far < Math.max(near, 0) || near > best) continue;
      const a = bvh[n + 6], count = bvh[n + 7];
      if (count === 0) { stack[sp++] = n / 8 + 1; stack[sp++] = a; continue; }
      for (let i = a; i < a + count; i++) {
        const o = order[i] * 9;
        const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
        const e1x = tris[o + 3] - ax, e1y = tris[o + 4] - ay, e1z = tris[o + 5] - az;
        const e2x = tris[o + 6] - ax, e2y = tris[o + 7] - ay, e2z = tris[o + 8] - az;
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const tx = ox - ax, ty = oy - ay, tz = oz - az;
        const u = (tx * px + ty * py + tz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (t > 1e-4 && t < best) best = t;
      }
    }
    return best;
  };
}
