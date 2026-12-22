/**
 * 掌機機身上的印刷小字（按鍵名稱、螢幕框標語）。位置由 3D Builds 的模型標出，這裡只是平面圖片。
 */
import * as THREE from 'three';
import type { ModelAnchors, Vec3 } from './models';
import { makeCanvas } from './textures';

const FONT = '"Arial Narrow", Arial, "Noto Sans TC", sans-serif';
interface Style { ink: string; lens: string; name: string; tagline: string }
const STYLES: Record<string, Style> = {
  gb: { ink: '#2b3568', lens: '#c9c6d2', name: 'H5 POCKET', tagline: 'DOT MATRIX  ·  STEREO SOUND' },
  gg: { ink: '#c4c8d2', lens: '#9aa2b4', name: 'H5 COLOR', tagline: 'COLOR LCD  ·  STEREO SOUND' },
};
/** 各種字的高度（公尺，原尺寸模型）。 */
const HEIGHT: Record<string, number> = { a: 0.0046, b: 0.0046, start: 0.0028, select: 0.0028, name: 0.0058, battery: 0.0019, tagline: 0.0022 };
const ROW = 64, WIDTH = 1024;

export function addHandheldPrints(id: string, anchor: ModelAnchors): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null {
  const style = STYLES[id];
  if (!style) return null;
  const items: Array<{ text: string; ink: string; key: string; center: Vec3; tilt: number; spin: number }> = [];
  for (const print of anchor.prints ?? []) {
    if (!HEIGHT[print.id]) continue;
    items.push({
      text: print.id === 'name' ? style.name : print.id.toUpperCase(), ink: print.id === 'battery' ? style.lens : style.ink,
      key: print.id, center: print.center, tilt: print.tiltDeg ?? 0, spin: print.spinDeg ?? 0,
    });
  }
  const { lens, screen } = anchor;
  if (lens && screen) {
    // 標語放在螢幕上緣與外框上緣的正中間。
    const tilt = THREE.MathUtils.degToRad(lens.tiltDeg ?? 0);
    const gap = ((lens.center[1] + lens.h / 2 * Math.cos(tilt)) + (screen.center[1] + screen.h / 2 * Math.cos(tilt))) / 2 - lens.center[1];
    items.push({ text: style.tagline, ink: style.lens, key: 'tagline', center: [screen.center[0], lens.center[1] + gap, lens.center[2] - gap * Math.tan(tilt)], tilt: lens.tiltDeg ?? 0, spin: 0 });
  }
  if (!items.length) return null;

  const [canvas, c] = makeCanvas(WIDTH, ROW * items.length);
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], index: number[] = [];
  const scale = anchor.scale ?? 1;
  items.forEach((item, row) => {
    c.font = `italic 800 ${ROW * 0.74}px ${FONT}`;
    if (item.key === 'tagline' || item.key === 'battery') c.font = `600 ${ROW * 0.7}px ${FONT}`;
    c.textBaseline = 'middle';
    c.fillStyle = item.ink;
    c.fillText(item.text, 8, ROW * (row + 0.53));
    const used = Math.min(WIDTH, c.measureText(item.text).width + 16);
    const h = HEIGHT[item.key] * scale * 1.35, w = h * used / ROW;
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(-THREE.MathUtils.degToRad(item.tilt), THREE.MathUtils.degToRad(anchor.rotY ?? 0), 0, 'YXZ'))
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(item.spin)));
    const out = new THREE.Vector3(0, 0, 1).applyQuaternion(turn);
    const base = positions.length / 3;
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = new THREE.Vector3(x * w / 2, y * h / 2, 0.00025).applyQuaternion(turn).add(new THREE.Vector3(...item.center));
      positions.push(p.x, p.y, p.z);
      normals.push(out.x, out.y, out.z);
      uvs.push(x < 0 ? 0 : used / WIDTH, 1 - (row + (y < 0 ? 1 : 0)) / items.length);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map, transparent: true, roughness: 0.6, metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
}
