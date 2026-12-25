/**
 * 販賣機裡的飲料：罐身與瓶身是 3D Builds 的模型，這裡印上標籤並排到模型預留的位置。
 * 所有品項共用一張標籤圖集，三種容器各一次繪製。
 */
import * as THREE from 'three';
import type { PropModel, Vec3 } from './models';
import { limitBrightness } from './materials';
import { makeCanvas } from './textures';

interface Flavor { name: string; price: number; sub: string; base: string; band: string; ink: string; liquid?: string; cap?: string }

/** 虛構品項，只寫口味，不用任何品牌。 */
const FLAVORS: Record<string, Flavor[]> = {
  can_350: [
    { name: '可樂', price: 25, sub: 'COLA', base: '#b5121b', band: '#f4efe6', ink: '#b5121b' },
    { name: '檸檬汽水', price: 25, sub: 'LEMON SODA', base: '#f2c81e', band: '#ffffff', ink: '#1c7a3a' },
    { name: '葡萄汽水', price: 25, sub: 'GRAPE', base: '#5a2a86', band: '#e9dcf5', ink: '#4a1d72' },
    { name: '沙士', price: 20, sub: 'ROOT BEER', base: '#3a1f14', band: '#d9a441', ink: '#3a1f14' },
    { name: '蘇打水', price: 20, sub: 'CLUB SODA', base: '#dfe8ee', band: '#1f5fb8', ink: '#ffffff' },
  ],
  can_slim: [
    { name: '拿鐵', price: 30, sub: 'CAFE LATTE', base: '#c99a63', band: '#4a2a18', ink: '#f8ead2' },
    { name: '黑咖啡', price: 30, sub: 'BLACK COFFEE', base: '#17171a', band: '#c9a24a', ink: '#17171a' },
    { name: '奶茶', price: 25, sub: 'MILK TEA', base: '#e6cfae', band: '#a3352c', ink: '#fff6e6' },
    { name: '可可', price: 25, sub: 'COCOA', base: '#5d3524', band: '#f1e2cb', ink: '#5d3524' },
    { name: '能量飲', price: 35, sub: 'ENERGY', base: '#0d2c54', band: '#2fd3c9', ink: '#0d2c54' },
  ],
  bottle_pet: [
    { name: '綠茶', price: 25, sub: 'GREEN TEA', base: '#3f7f3a', band: '#f4f1df', ink: '#2d6229', liquid: '#a9b554', cap: '#ffffff' },
    { name: '烏龍茶', price: 25, sub: 'OOLONG TEA', base: '#5a3a1e', band: '#e8c68a', ink: '#5a2f14', liquid: '#a8641f', cap: '#d8b36a' },
    { name: '礦泉水', price: 20, sub: 'MINERAL WATER', base: '#2f86c9', band: '#ffffff', ink: '#1d62a3', liquid: '#cfe6f2', cap: '#2f86c9' },
    { name: '運動飲料', price: 30, sub: 'ION DRINK', base: '#1c56a8', band: '#ffffff', ink: '#1c56a8', liquid: '#e3ebee', cap: '#ffffff' },
    { name: '柳橙汁', price: 35, sub: 'ORANGE', base: '#f07d1a', band: '#fff3dc', ink: '#d65f06', liquid: '#f2a025', cap: '#f07d1a' },
  ],
};
const KINDS = Object.keys(FLAVORS);
/** 一瓶飲料的種類；存檔時只記這兩個值。 */
export interface DrinkId { kind: string; flavor: number }

/** 販賣機裡的一個出貨位置。 */
export interface DrinkSpot extends DrinkId { name: string; sub: string; price: number; position: THREE.Vector3; mesh: THREE.InstancedMesh; index: number }

export function isDrink(value: unknown): value is DrinkId {
  const item = value as DrinkId | null;
  return Boolean(item && FLAVORS[item.kind]?.[item.flavor]);
}

export const drinkName = (item: DrinkId): string => FLAVORS[item.kind][item.flavor].name;
const COLUMNS = 5;
/** 圖集每格最上面留一條瓶蓋的顏色。 */
const SIDE = 0.92;
const FONT = '"Arial Narrow", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';

function paintCell(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, kind: string, flavor: Flavor, label: [number, number]): void {
  c.save();
  c.beginPath(); c.rect(x, y, w, h); c.clip();
  c.fillStyle = flavor.cap ?? '#c9ced6';
  c.fillRect(x, y, w, h * (1 - SIDE) + 1);
  const top = y + h * (1 - SIDE), height = h * SIDE;
  // 容器本身：罐子是鋁色，寶特瓶看到的是裡面的飲料。
  const metal = c.createLinearGradient(x, top, x, top + height);
  if (flavor.liquid) { metal.addColorStop(0, '#eef4f6'); metal.addColorStop(0.14, flavor.liquid); metal.addColorStop(1, flavor.liquid); } else { metal.addColorStop(0, '#dfe3e8'); metal.addColorStop(1, '#a9afb8'); }
  c.fillStyle = metal;
  c.fillRect(x, top, w, height);
  const y1 = top + height * (1 - label[1]), y0 = top + height * (1 - label[0]), lh = y0 - y1;
  c.fillStyle = flavor.base;
  c.fillRect(x, y1, w, lh);
  const cx = x + w / 2;
  c.fillStyle = flavor.band;
  if (kind === 'can_350') {
    // 斜向色帶加圓形標。
    c.beginPath(); c.moveTo(x, y1 + lh * 0.72); c.lineTo(x + w, y1 + lh * 0.3); c.lineTo(x + w, y1 + lh * 0.66); c.lineTo(x, y1 + lh * 1.08); c.fill();
    c.beginPath(); c.ellipse(cx, y1 + lh * 0.46, w * 0.17, w * 0.17, 0, 0, Math.PI * 2); c.fill();
  } else if (kind === 'can_slim') {
    c.fillRect(x, y1 + lh * 0.24, w, lh * 0.44);
    c.globalAlpha = 0.5; c.fillRect(x, y1 + lh * 0.74, w, lh * 0.03); c.fillRect(x, y1 + lh * 0.16, w, lh * 0.03); c.globalAlpha = 1;
  } else {
    c.fillRect(x, y1 + lh * 0.14, w, lh * 0.6);
    c.beginPath(); c.moveTo(x, y1 + lh * 0.74); for (let i = 0; i <= 24; i++) c.lineTo(x + w * i / 24, y1 + lh * (0.8 + Math.sin(i / 24 * Math.PI * 4) * 0.05)); c.lineTo(x + w, y1 + lh * 0.7); c.lineTo(x, y1 + lh * 0.7); c.fill();
  }
  c.fillStyle = flavor.ink;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const middle = y1 + lh * (kind === 'can_350' ? 0.46 : kind === 'can_slim' ? 0.42 : 0.4);
  const fit = (text: string, size: number, weight: number, max: number) => { c.font = `${weight} ${size}px ${FONT}`; const k = Math.min(1, max / c.measureText(text).width); c.font = `${weight} ${size * k}px ${FONT}`; };
  fit(flavor.name, w * 0.15, 900, w * (kind === 'can_350' ? 0.29 : 0.34));
  c.fillText(flavor.name, cx, middle);
  fit(flavor.sub, w * 0.05, 700, w * 0.3);
  if (kind === 'can_350') { c.fillStyle = flavor.band; c.fillText(flavor.sub, cx, y1 + lh * 0.12); } else c.fillText(flavor.sub, cx, middle + w * 0.12);
  c.restore();
}

export class Drinks {
  readonly meshes: THREE.InstancedMesh[] = [];
  readonly spots: DrinkSpot[] = [];
  private readonly material: THREE.MeshStandardMaterial;
  private readonly texture: THREE.CanvasTexture;
  private readonly props: Record<string, PropModel>;
  private readonly pose = new THREE.Object3D();

  constructor(props: Record<string, PropModel>, places: Array<{ kind: string; pos: Vec3 }>, private readonly facing: number, cell: number) {
    this.props = props;
    const [canvas, c] = makeCanvas(cell * COLUMNS, cell * KINDS.length);
    KINDS.forEach((kind, row) => {
      const prop = props[kind];
      const height = prop?.size[1] ?? 1;
      const label = prop?.anchors.label as { zMin?: number; zMax?: number } | undefined;
      const band: [number, number] = [(label?.zMin ?? height * 0.12) / height, (label?.zMax ?? height * 0.86) / height];
      FLAVORS[kind].forEach((flavor, column) => paintCell(c, column * cell, row * cell, cell, cell, kind, flavor, band));
    });
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.material = new THREE.MeshStandardMaterial({ map: this.texture, emissive: '#ffffff', emissiveMap: this.texture, emissiveIntensity: 0.3, roughness: 0.3, metalness: 0.2 });
    this.material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace('#include <common>', 'attribute vec2 aCell;\n#include <common>')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv += aCell;\nvEmissiveMapUv = vMapUv;');
      limitBrightness(shader, '0.75');
    };
    this.material.customProgramCacheKey = () => 'room3d-drinks';

    KINDS.forEach((kind, row) => {
      const prop = props[kind];
      const spots = places.filter((place) => place.kind === kind);
      if (!prop || !spots.length) return;
      const { geometry } = prop;
      const p = geometry.getAttribute('position'), color = geometry.getAttribute('color');
      const uv = new Float32Array(p.count * 2);
      for (let i = 0; i < p.count; i++) {
        const cap = color.getX(i) < 0.5;
        uv[i * 2] = (Math.atan2(p.getX(i), p.getZ(i)) / (Math.PI * 2) + 0.5) / COLUMNS;
        uv[i * 2 + 1] = 1 - (row + 1) / KINDS.length + (cap ? 0.965 : THREE.MathUtils.clamp((p.getY(i) - prop.min[1]) / prop.size[1], 0.004, 0.996) * SIDE) / KINDS.length;
      }
      geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      const cells = new Float32Array(spots.length * 2);
      const mesh = new THREE.InstancedMesh(geometry, this.material, spots.length);
      // 相鄰兩格同口味，像真的販賣機一樣成對陳列。
      spots.forEach((spot, i) => {
        const flavor = Math.floor(i / 2) % COLUMNS;
        const { name, sub, price } = FLAVORS[kind][flavor];
        const place: DrinkSpot = { kind, flavor, name, sub, position: new THREE.Vector3(...spot.pos), mesh, index: i, price };
        this.spots.push(place);
        this.move(place, 0, 0);
        cells[i * 2] = flavor / COLUMNS;
      });
      geometry.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 2));
      mesh.computeBoundingSphere();
      this.meshes.push(mesh);
    });
  }

  /** 把陳列的飲料往前推、往下掉；scale 0 代表已經出貨。 */
  move(spot: DrinkSpot, forward: number, down: number, scale = 1): void {
    const { pose } = this;
    pose.position.copy(spot.position);
    pose.position.x -= forward;
    pose.position.y -= down;
    pose.rotation.y = this.facing + Math.sin(spot.index * 12.9898) * 0.05;
    pose.scale.setScalar(Math.max(1e-4, scale));
    pose.updateMatrix();
    spot.mesh.setMatrixAt(spot.index, pose.matrix);
    spot.mesh.instanceMatrix.needsUpdate = true;
  }

  height(kind: string): number { return this.props[kind].size[1]; }

  /** 某一層的價格牌：同一種飲料排在一起的共用一張，放在它們正下方。 */
  tags(shelf: number): Array<{ z: number; price: number }> {
    const row = this.spots.filter((spot) => Math.abs(spot.position.y - shelf) < 0.08).sort((a, b) => a.position.z - b.position.z);
    const groups: DrinkSpot[][] = [];
    for (const spot of row) {
      const last = groups[groups.length - 1];
      if (last && last[0].kind === spot.kind && last[0].flavor === spot.flavor) last.push(spot); else groups.push([spot]);
    }
    return groups.map((group) => ({ z: group.reduce((sum, spot) => sum + spot.position.z, 0) / group.length, price: group[0].price }));
  }

  /** 拿出來單獨擺放的一瓶。沿用同一個著色器，第一次出現時才不會卡頓。 */
  single({ kind, flavor }: DrinkId): THREE.InstancedMesh {
    const source = this.props[kind].geometry, geometry = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'color', 'uv']) geometry.setAttribute(name, source.getAttribute(name));
    geometry.setIndex(source.getIndex());
    geometry.setAttribute('aCell', new THREE.InstancedBufferAttribute(new Float32Array([flavor / COLUMNS, 0]), 2));
    const mesh = new THREE.InstancedMesh(geometry, this.material, 1);
    mesh.setMatrixAt(0, new THREE.Matrix4());
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    return mesh;
  }

  /** 櫃內燈管的亮度。 */
  setGlow(value: number): void { this.material.emissiveIntensity = 0.12 + value * 0.3; }

  dispose(): void { this.texture.dispose(); }
}

/** 販賣機招牌。 */
export function signTexture(size: number, ratio: number): THREE.CanvasTexture {
  const w = size, h = Math.max(32, Math.round(size / ratio));
  const [canvas, c] = makeCanvas(w, h);
  const g = c.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, '#0f4fa8'); g.addColorStop(0.55, '#1b7fd0'); g.addColorStop(1, '#35b6e6');
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
  for (const [alpha, lift, amp] of [[0.16, 0.62, 0.16], [0.22, 0.76, 0.12]] as const) {
    c.fillStyle = `rgba(255,255,255,${alpha})`;
    c.beginPath(); c.moveTo(0, h);
    for (let i = 0; i <= 60; i++) c.lineTo(w * i / 60, h * (lift + Math.sin(i / 60 * Math.PI * 3 + lift * 9) * amp));
    c.lineTo(w, h); c.fill();
  }
  c.fillStyle = '#ffffff';
  c.textBaseline = 'middle';
  c.textAlign = 'center';
  let fs = h * 0.52;
  c.font = `italic 900 ${fs}px ${FONT}`;
  fs *= Math.min(1, w * 0.8 / c.measureText('COLD DRINKS').width);
  c.font = `italic 900 ${fs}px ${FONT}`;
  c.fillText('COLD DRINKS', w / 2, h * 0.5);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** 每層飲料下方的價格條。@param tags at 是在條上由左到右的位置（0–1） */
export function priceTexture(size: number, ratio: number, tags: Array<{ at: number; price: number }>): THREE.CanvasTexture {
  const w = size, h = Math.max(24, Math.round(size / ratio));
  const [canvas, c] = makeCanvas(w, h);
  c.fillStyle = '#dfe5ea';
  c.fillRect(0, 0, w, h);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.font = `800 ${h * 0.66}px ${FONT}`;
  const wide = c.measureText('$88').width + h * 0.5;
  for (const { at, price } of tags) {
    const x = w * at;
    c.fillStyle = '#fbfdff';
    c.fillRect(x - wide / 2, h * 0.08, wide, h * 0.84);
    c.fillStyle = '#c4202c';
    c.fillRect(x - wide / 2, h * 0.08, Math.max(2, h * 0.09), h * 0.84);
    c.fillStyle = '#1d232c';
    c.fillText(`$${price}`, x + h * 0.04, h * 0.53);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** 投幣口旁的金額顯示。 */
export function displayTexture(): THREE.CanvasTexture {
  const [canvas] = makeCanvas(128, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  writeDisplay(texture, '25');
  return texture;
}

export function writeDisplay(texture: THREE.Texture, text: string): void {
  const canvas = texture.image as HTMLCanvasElement, c = canvas.getContext('2d')!;
  c.fillStyle = '#120406';
  c.fillRect(0, 0, 128, 64);
  c.fillStyle = '#ff3b2e';
  c.textAlign = 'right';
  c.textBaseline = 'middle';
  c.font = '700 44px Consolas, "Courier New", monospace';
  c.fillText(text, 112, 34);
  texture.needsUpdate = true;
}
