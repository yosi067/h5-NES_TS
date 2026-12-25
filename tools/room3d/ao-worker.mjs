/** 逐頂點環境遮蔽：以 BVH 對半球射線取樣。由 build-models.mjs 以多執行緒呼叫。 */
import { parentPort, workerData } from 'node:worker_threads';
import { tracer } from './geometry.mjs';

const { tris, bvh, order, points, normals, from, to, rays, maxDist } = workerData;
const result = new Uint8Array(to - from);
const hit = tracer(tris, bvh, order);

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
    const d = hit(ox, oy, oz, t1x * lx + t2x * ly + nx * up, t1y * lx + t2y * ly + ny * up, t1z * lx + t2z * ly + nz * up, maxDist);
    open += Math.min(1, Math.pow(d / maxDist, 0.55));
  }
  result[p - from] = Math.round(255 * open / rays);
}
parentPort.postMessage(result, [result.buffer]);
