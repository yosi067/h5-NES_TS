/** 接觸陰影：一次算一排像素。由 trace-contact.mjs 以多執行緒呼叫。 */
import { parentPort, workerData } from 'node:worker_threads';
import { tracer } from './geometry.mjs';

const { tris, bvh, order, patch, lights, out, width, row, rays } = workerData;
const { normal, level, min, max, at: [left, top, w, h] } = patch, hit = tracer(tris, bvh, order), golden = Math.PI * (3 - Math.sqrt(5));
/** 遮蔽算到多遠：和 build-models.mjs 的頂點版本相同，兩者接得起來。 */
const REACH = 1.4;
/** 靠近燈具這一段不算遮擋，燈罩才不會擋住自己。 */
const CLEAR = 0.35;
const LIFT = 0.004;
const side = normal[0] === '-' ? -1 : 1, height = level + LIFT * side;
const [N, T1, T2] = { x: [[side, 0, 0], [0, 0, 1], [0, 1, 0]], y: [[0, side, 0], [1, 0, 0], [0, 0, 1]], z: [[0, 0, side], [1, 0, 0], [0, 1, 0]] }[normal[1]];
const spot = (u, v) => ({ x: [height, v, u], y: [u, height, v], z: [u, v, height] })[normal[1]];
const fade = (d2) => Math.max(0, 1 - d2 / 36) ** 2;

for (let y; (y = Atomics.add(row, 0, 1)) < h;) for (let x = 0; x < w; x++) {
  const P = spot(min[0] + (max[0] - min[0]) * (x + 0.5) / w, min[1] + (max[1] - min[1]) * (y + 0.5) / h), spin = (x * 12.9898 + y * 78.233) % 6.283, slot = ((top + y) * width + left + x) * 3;
  let open = 0;
  for (let r = 0; r < rays; r++) {
    const u = (r + 0.5) / rays, radius = Math.sqrt(u), up = Math.sqrt(1 - u), phi = r * golden + spin, a = Math.cos(phi) * radius, b = Math.sin(phi) * radius;
    const d = hit(P[0], P[1], P[2], T1[0] * a + T2[0] * b + N[0] * up, T1[1] * a + T2[1] * b + N[1] * up, T1[2] * a + T2[2] * b + N[2] * up, REACH);
    open += Math.min(1, (d / REACH) ** 0.55);
  }
  out[slot] = 255 * open / rays;
  // 每一盞燈在這裡有多亮（算法和 lighting.ts 相同），再乘上看得到它的比例。
  const near = lights.map(({ p, soft, night, day }) => {
    const [dx, dy, dz] = [p[0] - P[0], p[1] - P[1], p[2] - P[2]], d2 = dx * dx + dy * dy + dz * dz;
    const e = Math.max(0, (dx * N[0] + dy * N[1] + dz * N[2]) / Math.sqrt(d2 + 1e-6) * 0.78 + 0.22) / (d2 + soft * soft) * fade(d2);
    return { p, soft, night: night * e, day: day * e };
  });
  const whole = [near.reduce((sum, l) => sum + l.night, 0), near.reduce((sum, l) => sum + l.day, 0)], seen = [0, 0];
  for (const { p, soft, night, day } of near) {
    if (night < whole[0] * 0.015 && day < whole[1] * 0.015) { seen[0] += night; seen[1] += day; continue; }
    const n = 9;
    let clear = 0;
    for (let r = 0; r < n; r++) {
      // 在燈的範圍裡平均取點，陰影邊緣自然柔和。
      const t = ((r + 0.5) / n + spin) % 1, up = 1 - 2 * t, flat = Math.sqrt(1 - up * up), phi = r * golden * 2 + spin * 3, size = soft * 0.75;
      const [dx, dy, dz] = [p[0] + Math.cos(phi) * flat * size - P[0], p[1] + up * size - P[1], p[2] + Math.sin(phi) * flat * size - P[2]], d = Math.hypot(dx, dy, dz), far = d - CLEAR;
      if (far <= 0 || hit(P[0], P[1], P[2], dx / d, dy / d, dz / d, far) >= far) clear++;
    }
    seen[0] += night * clear / n;
    seen[1] += day * clear / n;
  }
  for (const k of [0, 1]) out[slot + 1 + k] = whole[k] > 0 ? 255 * seen[k] / whole[k] : 255;
}
parentPort.close();
