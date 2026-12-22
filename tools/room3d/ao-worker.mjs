/** 逐頂點環境遮蔽：以 BVH 對半球射線取樣。由 build-models.mjs 以多執行緒呼叫。 */
import { parentPort, workerData } from 'node:worker_threads';

const { tris, bvh, order, points, normals, from, to, rays, maxDist } = workerData;
const result = new Uint8Array(to - from);
const stack = new Int32Array(128);

function hit(ox, oy, oz, dx, dy, dz) {
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  let sp = 0;
  let best = maxDist;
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
}

const golden = Math.PI * (3 - Math.sqrt(5));
for (let p = from; p < to; p++) {
  const nx = normals[p * 3], ny = normals[p * 3 + 1], nz = normals[p * 3 + 2];
  const s = nz >= 0 ? 1 : -1, a = -1 / (s + nz), b = nx * ny * a;
  const t1x = 1 + s * nx * nx * a, t1y = s * b, t1z = -s * nx;
  const t2x = b, t2y = s + ny * ny * a, t2z = -ny;
  const ox = points[p * 3] + nx * 0.004, oy = points[p * 3 + 1] + ny * 0.004, oz = points[p * 3 + 2] + nz * 0.004;
  const spin = (p * 2.399) % 6.283;
  let open = 0;
  for (let r = 0; r < rays; r++) {
    const u = (r + 0.5) / rays;
    const radius = Math.sqrt(u), up = Math.sqrt(1 - u), phi = r * golden + spin;
    const lx = Math.cos(phi) * radius, ly = Math.sin(phi) * radius;
    const d = hit(ox, oy, oz, t1x * lx + t2x * ly + nx * up, t1y * lx + t2y * ly + ny * up, t1z * lx + t2z * ly + nz * up);
    open += Math.min(1, Math.pow(d / maxDist, 0.55));
  }
  result[p - from] = Math.round(255 * open / rays);
}
parentPort.postMessage(result, [result.buffer]);
