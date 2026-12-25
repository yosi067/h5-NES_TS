/**
 * 拿到眼前的東西要經得起細看：把每個三角形分成四個，新的點依兩端的法線落在圓弧上，圓的輪廓就不會有稜角。
 * 形狀仍是 3D Builds 的模型：平面還是平的，稜線也還在原來的位置。
 */
import * as THREE from 'three';

/** 新的點最多離開原本的邊多遠（邊長的比例）。 */
const MOST = 0.07;
/** 兩個三角形的夾角小於這個（約 0.5 度）算同一個平面。 */
const LEVEL = 0.99996;
/** 比相鄰的面大這麼多倍，就是原本的平面，旁邊那些小的才是圓角。 */
const BROAD = 4;

/** 這條邊的一側：弧面朝哪個方向（單位向量）、要凸出多少。 */
type Side = [x: number, y: number, z: number, out: number];

/** 找出同時符合每一側的最小位移（三元一次方程式）。 */
function bend(sides: Side[], length: number): [number, number, number] {
  let xx = 1e-3, yy = 1e-3, zz = 1e-3, xy = 0, xz = 0, yz = 0, u = 0, v = 0, w = 0;
  for (const [x, y, z, h] of sides) { xx += x * x; yy += y * y; zz += z * z; xy += x * y; xz += x * z; yz += y * z; u += x * h; v += y * h; w += z * h; }
  const a = yy * zz - yz * yz, b = xz * yz - xy * zz, c = xy * yz - xz * yy, det = xx * a + xy * b + xz * c;
  const out: [number, number, number] = [(u * a + v * b + w * c) / det, (u * b + v * (xx * zz - xz * xz) + w * (xy * xz - xx * yz)) / det, (u * c + v * (xy * xz - xx * yz) + w * (xx * yy - xy * xy)) / det];
  const far = Math.hypot(...out), most = length * MOST;
  return far > most ? [out[0] * most / far, out[1] * most / far, out[2] * most / far] : out;
}

export function refine(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const index = source.getIndex()!, position = source.getAttribute('position'), normal = source.getAttribute('normal'), { count } = position, triangles = index.count / 3;
  const p = new Float32Array(count * 3), n = new Float32Array(count * 3), same = new Uint32Array(count), welded = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const at = [position.getX(i), position.getY(i), position.getZ(i)], key = at.join();
    p.set(at, i * 3);
    n.set([normal.getX(i), normal.getY(i), normal.getZ(i)], i * 3);
    // 同一個位置、法線不同的點（稜線兩側）要一起移動，才不會裂開。
    let id = welded.get(key);
    if (id === undefined) welded.set(key, id = welded.size);
    same[i] = id;
  }
  const base = welded.size, edge = (a: number, b: number) => (same[a] < same[b] ? same[a] * base + same[b] : same[b] * base + same[a]);

  // 每個三角形朝哪裡、多大，隔著每條邊的是誰。
  const facing = new Float32Array(triangles * 3), area = new Float32Array(triangles), around = new Map<number, number[]>();
  for (let t = 0; t < triangles; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => index.getX(t * 3 + k) * 3);
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z) || 1;
    facing.set([x / l, y / l, z / l], t * 3);
    area[t] = l;
    for (const id of [edge(a / 3, b / 3), edge(b / 3, c / 3), edge(c / 3, a / 3)]) { const list = around.get(id); if (list) list.push(t); else around.set(id, [t]); }
  }
  // 併成一片一片的平面，再看哪些是原本的平面、哪些是弧面上的一小格。
  const owner = Uint32Array.from({ length: triangles }, (_, t) => t);
  const find = (t: number): number => { let at = t; while (owner[at] !== at) at = owner[at] = owner[owner[at]]; return at; };
  const level = (s: number, t: number) => facing[s * 3] * facing[t * 3] + facing[s * 3 + 1] * facing[t * 3 + 1] + facing[s * 3 + 2] * facing[t * 3 + 2] > LEVEL;
  for (const [s, t] of around.values()) if (t !== undefined && level(s, t)) owner[find(s)] = find(t);
  const pieces = new Uint32Array(triangles), wide = new Float32Array(triangles), beside = new Float32Array(triangles), met = new Uint32Array(triangles);
  for (let t = 0; t < triangles; t++) { const o = find(t); pieces[o]++; wide[o] += area[t]; }
  for (const [s, t] of around.values()) {
    if (t === undefined) continue;
    const a = find(s), b = find(t);
    if (a !== b) { beside[a] += wide[b]; met[a]++; beside[b] += wide[a]; met[b]++; }
  }
  const flat = (t: number) => { const o = find(t); return pieces[o] > 2 || (met[o] > 0 && wide[o] > BROAD * beside[o] / met[o]); };

  // 每條邊的中點。
  const corners: Array<[number, number]> = [], halves = new Map<number, number>(), sides = new Map<number, Side[]>();
  const half = (a: number, b: number, t: number, still: boolean) => {
    const key = a < b ? a * count + b : b * count + a, id = edge(a, b);
    let at = halves.get(key);
    if (at === undefined) { halves.set(key, at = count + corners.length); corners.push([a, b]); }
    let side: Side = [facing[t * 3], facing[t * 3 + 1], facing[t * 3 + 2], 0];
    if (!still) {
      const x = n[a * 3] + n[b * 3], y = n[a * 3 + 1] + n[b * 3 + 1], z = n[a * 3 + 2] + n[b * 3 + 2], l = Math.hypot(x, y, z) || 1;
      let h = 0;
      for (let k = 0; k < 3; k++) h += (n[b * 3 + k] - n[a * 3 + k]) * (p[b * 3 + k] - p[a * 3 + k]) / 8;
      side = [x / l, y / l, z / l, h];
    }
    const list = sides.get(id);
    if (list) list.push(side); else sides.set(id, [side]);
    return at;
  };
  const faces = new Uint32Array(index.count * 4);
  for (let t = 0; t < triangles; t++) {
    const a = index.getX(t * 3), b = index.getX(t * 3 + 1), c = index.getX(t * 3 + 2), still = flat(t), ab = half(a, b, t, still), bc = half(b, c, t, still), ca = half(c, a, t, still);
    faces.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], t * 12);
  }
  const total = count + corners.length, out = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes) as Array<[string, THREE.BufferAttribute]>) {
    const { array, itemSize, normalized } = attribute, next = new (array.constructor as Float32ArrayConstructor)(total * itemSize);
    next.set(array);
    corners.forEach(([a, b], i) => { for (let k = 0; k < itemSize; k++) next[(count + i) * itemSize + k] = (array[a * itemSize + k] + array[b * itemSize + k]) / 2; });
    out.setAttribute(name, new THREE.BufferAttribute(next, itemSize, normalized));
  }
  const at = out.getAttribute('position'), toward = out.getAttribute('normal'), moves = new Map<number, [number, number, number]>();
  corners.forEach(([a, b], i) => {
    const id = edge(a, b);
    let move = moves.get(id);
    if (!move) moves.set(id, move = bend(sides.get(id)!, Math.hypot(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2])));
    at.setXYZ(count + i, (p[a * 3] + p[b * 3]) / 2 + move[0], (p[a * 3 + 1] + p[b * 3 + 1]) / 2 + move[1], (p[a * 3 + 2] + p[b * 3 + 2]) / 2 + move[2]);
    const x = n[a * 3] + n[b * 3], y = n[a * 3 + 1] + n[b * 3 + 1], z = n[a * 3 + 2] + n[b * 3 + 2], l = Math.hypot(x, y, z) || 1;
    toward.setXYZ(count + i, x / l, y / l, z / l);
  });
  out.setIndex(new THREE.BufferAttribute(total < 65536 ? Uint16Array.from(faces) : faces, 1));
  return out;
}
