/**
 * 貼在模型平面上的印刷圖案（盒子封面、春聯、機台側面、機身小字）。
 * 同一批圖案畫在一張大圖上，整批只要畫一次；和房間其他東西一樣接受烘焙光。
 */
import * as THREE from 'three';
import type { RoomLighting } from './lighting';
import { patchBakedLight } from './materials';
import { makeCanvas } from './textures';

type Ctx = CanvasRenderingContext2D;

export interface Print {
  center: THREE.Vector3;
  /** 圖案的右方與上方（世界座標，長度 1）。 */
  right: THREE.Vector3;
  up: THREE.Vector3;
  w: number;
  h: number;
  /** 在寬 w、高 h 像素的範圍裡畫出圖案，原點在左上角。 */
  draw(c: Ctx, w: number, h: number): void;
  /** 環境遮蔽：1 是完全敞開。 */
  open?: number;
  /** 只貼在這個形狀裡（0–1 的多邊形，y 往上）；省略就是整個長方形。 */
  outline?: Array<[number, number]>;
}

interface Options {
  /** 一公尺畫幾個像素。 */
  pixels: number;
  /** 離開表面多遠，避免和模型重疊。 */
  lift?: number;
  roughness?: number;
  /** 反光的比例。 */
  gloss?: number;
  transparent?: boolean;
}

/** 由高到矮一排一排放進大圖。 */
export function packSheet(sizes: Array<[number, number]>, width: number): { spots: Array<[number, number]>; height: number } {
  const spots: Array<[number, number]> = [], order = sizes.map((_, i) => i).sort((a, b) => sizes[b][1] - sizes[a][1]);
  let x = 0, y = 0, row = 0;
  for (const i of order) {
    const [w, h] = sizes[i];
    if (x + w > width && x > 0) { x = 0; y += row; row = 0; }
    spots[i] = [x, y];
    x += w;
    row = Math.max(row, h);
  }
  return { spots, height: y + row };
}

export function printSheet(prints: Print[], lighting: RoomLighting, { pixels, lift = 0.0012, roughness = 0.6, gloss = 0.6, transparent = false }: Options): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  const edge = 2, sizes = prints.map(({ w, h }): [number, number] => [Math.max(4, Math.round(w * pixels)) + edge * 2, Math.max(4, Math.round(h * pixels)) + edge * 2]);
  const width = Math.min(4096, Math.max(...sizes.map(([w]) => w), 2 ** Math.ceil(Math.log2(Math.sqrt(sizes.reduce((sum, [w, h]) => sum + w * h, 0)) * 1.05))));
  const { spots, height } = packSheet(sizes, width), [canvas, c] = makeCanvas(width, height);
  const position: number[] = [], normal: number[] = [], uv: number[] = [], bake: number[] = [], index: number[] = [], at = new THREE.Vector3(), out = new THREE.Vector3();
  prints.forEach((print, i) => {
    const [x, y] = spots[i], w = sizes[i][0] - edge * 2, h = sizes[i][1] - edge * 2;
    c.save();
    c.beginPath();
    c.rect(x, y, sizes[i][0], sizes[i][1]);
    c.clip();
    c.translate(x + edge, y + edge);
    print.draw(c, w, h);
    c.restore();
    out.crossVectors(print.right, print.up).normalize();
    const base = position.length / 3, corners = print.outline ?? [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (const [u, v] of corners) {
      at.copy(print.center).addScaledVector(print.right, (u - 0.5) * print.w).addScaledVector(print.up, (v - 0.5) * print.h).addScaledVector(out, lift);
      position.push(at.x, at.y, at.z);
      normal.push(Math.round(out.x * 127), Math.round(out.y * 127), Math.round(out.z * 127), 0);
      uv.push((x + edge + u * w) / width, 1 - (y + edge + (1 - v) * h) / height);
      bake.push(0, 0, 0, print.open ?? 1);
    }
    for (const face of print.outline ? THREE.ShapeUtils.triangulateShape(print.outline.map(([u, v]) => new THREE.Vector2(u, v)), []) : [[0, 1, 2], [0, 2, 3]]) index.push(...face.map((n) => base + n));
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(normal), 4, true));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  geometry.setAttribute('aBake', new THREE.BufferAttribute(new Float32Array(bake), 4));
  geometry.setIndex(index);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const material = new THREE.MeshStandardMaterial({ map, roughness, transparent, depthWrite: !transparent, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  patchBakedLight(material, gloss, 1);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  lighting.register(geometry);
  return mesh;
}
