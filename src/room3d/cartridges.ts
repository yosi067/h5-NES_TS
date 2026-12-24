/**
 * 卡帶牆：每台主機一批 instancing（卡匣 + 標籤各一次繪製），標籤由封面即時合成到圖集。
 */
import * as THREE from 'three';
import type { RomInfo, SystemKey } from '../app/types';
import { getRomCoverUrl, getRomDisplayName } from '../catalog/machines';
import { paintContacts, SlotFace } from './cart-blow';
import type { RoomLighting } from './lighting';
import { patchBakedLight } from './materials';
import type { CartModel } from './models';
import placements from './placements.json';
import type { QualityProfile } from './quality';
import { SHELF, type ShelfZone } from './shelf-layout';
import { makeCanvas } from './textures';

export const CART_MODEL: Record<SystemKey, string> = { nes: 'fc', gb: 'gb', gg: 'gg', sms: 'gg', genesis: 'md', snes: 'sfc', n64: 'n64', arcade: 'arcade' };

const SHELL_COLORS: Record<SystemKey, string[]> = {
  nes: ['#d8a21c', '#c42b34', '#1f5fb8', '#e8e2d2', '#238a57', '#23242a', '#e06a1f', '#7a3b98', '#38a6c4', '#d9d9dc'],
  gb: ['#b9b6ab', '#b9b6ab', '#c23440', '#2f63b5', '#e0b62c'],
  gg: ['#26272c'],
  sms: ['#26272c'],
  genesis: ['#1f2024'],
  snes: ['#b9b9c2', '#b2b2bc', '#c0c0c8'],
  n64: ['#7e8088', '#7e8088', '#d0a52c', '#53555e'],
  arcade: ['#4b5061', '#70394b', '#38566f', '#5f5a3a'],
};

const LABEL_ACCENT: Record<SystemKey, string> = {
  nes: '#b3202e', gb: '#5a2a6a', gg: '#137f7a', sms: '#137f7a', genesis: '#23262e', snes: '#4b3f96', n64: '#1c4fa8', arcade: '#c2491a',
};

const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';

export interface CoverArt { image: ImageBitmap; sx: number; sy: number; sw: number; sh: number; tone: string }

let probe: CanvasRenderingContext2D | null = null;

/** 封面圖四周有米色補邊，找出真正的圖面範圍與平均色。 */
export function trimCover(image: ImageBitmap): CoverArt {
  const w = 60, h = 80;
  if (!probe) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    probe = canvas.getContext('2d', { willReadFrequently: true })!;
  }
  probe.drawImage(image, 0, 0, w, h);
  const data = probe.getImageData(0, 0, w, h).data;
  const isPad = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) < 26;
  };
  const rowPad = (y: number) => { for (let x = 0; x < w; x++) if (!isPad(x, y)) return false; return true; };
  const colPad = (x: number) => { for (let y = 0; y < h; y++) if (!isPad(x, y)) return false; return true; };
  let top = 0, bottom = h - 1, left = 0, right = w - 1;
  while (top < h * 0.45 && rowPad(top)) top++;
  while (bottom > h * 0.55 && rowPad(bottom)) bottom--;
  while (left < w * 0.45 && colPad(left)) left++;
  while (right > w * 0.55 && colPad(right)) right--;
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = top; y <= bottom; y += 3) for (let x = left; x <= right; x += 3) {
    const i = (y * w + x) * 4;
    r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
  }
  const dark = 0.42 / Math.max(1, n);
  const kx = image.width / w, ky = image.height / h;
  const inset = 0.6;
  return {
    image, tone: `rgb(${Math.round(r * dark)},${Math.round(g * dark)},${Math.round(b * dark)})`,
    sx: (left + (left ? inset : 0)) * kx, sy: (top + (top ? inset : 0)) * ky,
    sw: (right - left + 1 - (left ? inset * 2 : 0)) * kx, sh: (bottom - top + 1 - (top ? inset * 2 : 0)) * ky,
  };
}

function drawCover(c: CanvasRenderingContext2D, art: CoverArt, x: number, y: number, w: number, h: number): void {
  const scale = Math.max(w / art.sw, h / art.sh);
  const sw = w / scale, sh = h / scale;
  c.drawImage(art.image, art.sx + (art.sw - sw) / 2, art.sy + (art.sh - sh) * 0.3, sw, sh, x, y, w, h);
}

/** 依寬度換行；放不下時縮字，最多 maxLines 行。 */
function drawTitle(c: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, h: number, maxSize: number, maxLines: number, least = 0.42): void {
  // 字寬與字級成正比：每個詞只量一次，之後換字級直接按比例算（兩百多張標籤逐級重量會拖慢進場）。
  c.font = `800 100px ${FONT}`;
  const tokens = (text.match(/[A-Za-z0-9'.!?:&-]+\s*|\s+|./gu) ?? []).map((token) => ({ token, width: c.measureText(token).width / 100 }));
  for (let size = maxSize; size >= maxSize * least; size *= 0.92) {
    const lines: Array<{ text: string; width: number }> = [];
    let line = { text: '', width: 0 };
    for (const { token, width } of tokens) {
      if (line.text && (line.width + width) * size > w) { lines.push(line); line = { text: token.trimStart(), width }; } else { line.text += token; line.width += width; }
    }
    if (line.text.trim()) lines.push(line);
    const pitch = size * 1.18;
    const tooWide = lines.some((l) => l.width * size > w);
    if ((lines.length > maxLines || lines.length * pitch > h || tooWide) && size * 0.92 >= maxSize * least) continue;
    c.font = `800 ${size}px ${FONT}`;
    lines.slice(0, maxLines).forEach((l, i) => c.fillText(l.text.trim(), x, y + (h - Math.min(lines.length, maxLines) * pitch) / 2 + pitch * (i + 0.5), w));
    return;
  }
}

/** 卡帶與架子上顯示的名稱：去掉後面括號裡的版本註記。 */
export const shortTitle = (rom: RomInfo) => getRomDisplayName(rom).replace(/\s*[(（][^)）]*[)）]\s*$/, '');

/** 一張卡帶標籤：橫式封面整張滿版；直式封面在左、大字標題在右。片名另外寫在層板前緣的標示牌上。 */
export function drawLabel(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, rom: RomInfo, system: SystemKey, art: CoverArt | null): void {
  const accent = LABEL_ACCENT[system];
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  c.textBaseline = 'middle';
  c.fillStyle = art?.tone ?? accent;
  c.fillRect(x, y, w, h);
  if (art && art.sw / art.sh >= 1.12) {
    drawCover(c, art, x, y, w, h);
  } else {
    // 標籤很扁時，直式封面只取中段，人物與標誌才夠大。
    const aw = art ? Math.min(w * 0.54, h * Math.max(art.sw / art.sh, 1.06)) : 0;
    if (art) drawCover(c, art, x, y, aw, h);
    const pad = w * 0.03;
    c.fillStyle = accent;
    c.fillRect(x + aw, y, Math.max(2, w * 0.014), h);
    c.textAlign = 'center';
    c.fillStyle = '#fff';
    drawTitle(c, shortTitle(rom), x + (aw + w) / 2 + w * 0.007, y + h * 0.05, w - aw - pad * 2, h * 0.9, h * 0.36, 3);
  }
  c.strokeStyle = 'rgba(0,0,0,.35)';
  c.lineWidth = Math.max(1, h * 0.012);
  c.strokeRect(x, y, w, h);
  c.restore();
}

/**
 * 封面在背景解碼，畫的時候不佔主執行緒；用 <img> 的話，兩百多張會在剛進房間時一張一張解，畫面就會頓。
 * 解開的圖很佔記憶體，畫完要 close()。
 */
export async function loadCover(rom: RomInfo): Promise<CoverArt | null> {
  const url = getRomCoverUrl(rom);
  if (!url) return null;
  try {
    const response = await fetch(url);
    return response.ok ? trimCover(await createImageBitmap(await response.blob())) : null;
  } catch { return null; }
}

interface Batch {
  system: SystemKey;
  zone: ShelfZone;
  roms: RomInfo[];
  model: CartModel;
  scale: number;
  body: THREE.InstancedMesh;
  label: THREE.InstancedMesh;
  atlas: THREE.CanvasTexture;
  context: CanvasRenderingContext2D;
  columns: number;
  cellW: number;
  cellH: number;
  dirty: boolean;
}

/** 模型底部插卡口凹槽的底面範圍；找不到凹槽就回傳 null。 */
function connectorFloor(geometry: THREE.BufferGeometry, bottom: number): { x0: number; x1: number; z0: number; z1: number; y: number } | null {
  const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
  const floor = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, y: 0 };
  let count = 0;
  for (let i = 0; i < p.count; i++) {
    const deep = p.getY(i) - bottom;
    if (n.getY(i) > -0.95 || deep < 0.0012 || deep > 0.02) continue;
    floor.x0 = Math.min(floor.x0, p.getX(i)); floor.x1 = Math.max(floor.x1, p.getX(i));
    floor.z0 = Math.min(floor.z0, p.getZ(i)); floor.z1 = Math.max(floor.z1, p.getZ(i));
    floor.y = p.getY(i);
    count++;
  }
  return count > 2 && floor.x1 - floor.x0 > 0.01 ? floor : null;
}

/** 插卡口裡的電路板邊緣與金手指。 */
const CONTACT_PINS: Record<SystemKey, number> = { nes: 30, gb: 32, gg: 22, sms: 25, genesis: 32, snes: 31, n64: 25, arcade: 28 };
const contacts = new Map<number, THREE.CanvasTexture>();
function contactTexture(pins: number): THREE.CanvasTexture {
  let map = contacts.get(pins);
  if (map) return map;
  const [canvas, c] = makeCanvas(1536, 192);
  paintContacts(c, 1536, 192, pins);
  map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  contacts.set(pins, map);
  return map;
}

export interface HeroCart {
  group: THREE.Group;
  size: THREE.Vector3;
  /** 插卡口（以卡帶底部中心為原點）；沒有凹槽的卡帶是 null。 */
  slot: { face: SlotFace; x: number; z: number; width: number; height: number } | null;
  dispose(): void;
}

/** 標示牌的大小（公尺）：略高於層板的厚度。 */
const TAG = { w: 0.176, h: 0.032 };
/** 架上的卡帶可以比主機的比例再大一點，把格子填滿；拿去插卡時會縮回原本大小。 */
const SHELF_ENLARGE = 1.45;
const LEAN = -0.075;
/** 架上的卡帶一次看到上百片，反光會變成滿牆閃爍的亮點；只留一點點。拿在手上的那片多一些，才看得出塑膠質感。 */
const WALL_GLOSS = 0.1, HERO_GLOSS = 0.35;
/** 白色卡帶照到陽光也不能亮到看不清標籤。 */
const CEILING = 0.8;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function shellColor(rom: RomInfo, system: SystemKey): string {
  const palette = SHELL_COLORS[system];
  return palette[hash(rom.file) % palette.length];
}

/** 每個實例只取圖集裡屬於自己的那一格。 */
function instancedRect(shader: { vertexShader: string }): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec4 aRect;')
    .replace('#include <uv_vertex>', '#include <uv_vertex>\n\tvMapUv = aRect.xy + uv * aRect.zw;');
}

function patchAtlasUv(material: THREE.MeshStandardMaterial): void {
  patchBakedLight(material, WALL_GLOSS, CEILING);
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    base.call(material, shader, renderer);
    instancedRect(shader);
  };
  material.customProgramCacheKey = () => 'room3d-label';
}

/** 卡匣幾何換成白色頂點色，實際顏色交給每一張卡帶自己決定。 */
function whiteGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', source.getAttribute('position'));
  geometry.setAttribute('normal', source.getAttribute('normal'));
  geometry.setIndex(source.getIndex());
  return geometry;
}

export function cartScale(system: SystemKey): number {
  return system === 'arcade' ? placements.arcadeCartScale : placements.hardwareScale;
}

/**
 * 層板前緣的電子標示牌：每張卡帶正下方一塊，寫片名。
 * 自己發光，所以不管房間多暗都看得清楚；全部的牌子合成一張圖、一次畫完。
 */
class ShelfTags {
  readonly mesh: THREE.InstancedMesh;
  private readonly texture: THREE.CanvasTexture;
  private readonly material: THREE.MeshBasicMaterial;
  /** 還沒寫上片名的牌子。 */
  private readonly blank: Array<() => void> = [];

  constructor(batches: Iterable<Batch>, quality: QualityProfile) {
    const list = [...batches].flatMap((batch) => batch.roms.map((rom, i) => ({ rom, system: batch.system, slot: batch.zone.slots[i] })));
    const cellW = quality.tier === 'low' ? 200 : 288, cellH = Math.round(cellW * TAG.h / TAG.w), columns = Math.floor(2048 / cellW);
    const [canvas, c] = makeCanvas(columns * cellW, Math.ceil(list.length / columns) * cellH);
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    const geometry = new THREE.PlaneGeometry(TAG.w, TAG.h);
    const rect = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 4), 4);
    geometry.setAttribute('aRect', rect);
    this.material = new THREE.MeshBasicMaterial({ map: this.texture });
    this.material.onBeforeCompile = instancedRect;
    this.material.customProgramCacheKey = () => 'room3d-tag';
    this.mesh = new THREE.InstancedMesh(geometry, this.material, list.length);
    this.mesh.frustumCulled = false;
    const matrix = new THREE.Matrix4();
    c.textBaseline = 'middle';
    c.textAlign = 'center';
    list.forEach(({ rom, system, slot }, i) => {
      const x = i % columns * cellW, y = Math.floor(i / columns) * cellH;
      // 架子共用格的卡帶間隔很寬，牌子只留一般寬度。
      this.mesh.setMatrixAt(i, matrix.makeTranslation(slot.x, slot.y - TAG.h / 2 + 0.003, SHELF.front + 0.0015));
      c.fillStyle = '#17131a';
      c.fillRect(x, y, cellW, cellH);
      c.fillStyle = LABEL_ACCENT[system];
      c.fillRect(x, y, cellW * 0.02, cellH);
      this.blank.push(() => {
        c.fillStyle = '#ffe9c9';
        drawTitle(c, shortTitle(rom), x + cellW * 0.51, y, cellW * 0.94, cellH, cellH * 0.7, 1, 0.64);
      });
      rect.setXYZW(i, (x + 0.5) / canvas.width, 1 - (y + cellH - 0.5) / canvas.height, (cellW - 1) / canvas.width, (cellH - 1) / canvas.height);
    });
  }

  /** 兩百多張牌子一次寫完會拖慢進場，所以進了房間再分批寫；全部寫好才換上去。 */
  write(milliseconds: number): boolean {
    if (!this.blank.length) return false;
    for (const until = performance.now() + milliseconds; this.blank.length && performance.now() < until;) this.blank.pop()!();
    return !this.blank.length && (this.texture.needsUpdate = true);
  }

  set glow(value: number) { this.material.color.setScalar(value); }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
    this.mesh.dispose();
  }
}

export class CartridgeWall {
  readonly group = new THREE.Group();
  readonly batches = new Map<SystemKey, Batch>();
  private readonly lift = new Map<string, { batch: Batch; index: number; value: number; target: number }>();
  private readonly hidden = new Set<string>();
  private readonly matrix = new THREE.Matrix4();
  private readonly tags: ShelfTags;
  private pending = 0;
  private browse = 0;

  constructor(
    zones: ShelfZone[],
    romsBySystem: Map<SystemKey, RomInfo[]>,
    models: Record<string, CartModel>,
    private readonly quality: QualityProfile,
    private readonly lighting: RoomLighting,
    maxTexture: number,
  ) {
    for (const zone of zones) {
      const roms = romsBySystem.get(zone.system) ?? [];
      const model = models[CART_MODEL[zone.system]] ?? models.fc;
      if (roms.length && model) this.batches.set(zone.system, this.build(zone, roms, model, maxTexture));
    }
    this.tags = new ShelfTags(this.batches.values(), quality);
    this.group.add(this.tags.mesh);
  }

  private build(zone: ShelfZone, roms: RomInfo[], model: CartModel, maxTexture: number): Batch {
    const { system, slots } = zone;
    const slotWidth = Math.min(...slots.map((slot) => slot.width));
    const scale = Math.min(cartScale(system) * SHELF_ENLARGE, slotWidth * 0.94 / model.size[0], (SHELF.rowPitch - 0.055) / model.size[1]);
    const count = roms.length;

    const aspect = model.label.w / model.label.h;
    const limit = Math.min(maxTexture, 4096);
    let cellW = this.quality.labelWidth;
    let cellH = Math.round(cellW / aspect);
    let columns = Math.min(count, Math.floor(limit / cellW));
    while (Math.ceil(count / columns) * cellH > limit) {
      cellW = Math.floor(cellW * 0.85);
      cellH = Math.round(cellW / aspect);
      columns = Math.min(count, Math.floor(limit / cellW));
    }
    const [canvas, context] = makeCanvas(columns * cellW, Math.ceil(count / columns) * cellH);
    const atlas = new THREE.CanvasTexture(canvas);
    atlas.colorSpace = THREE.SRGBColorSpace;
    atlas.anisotropy = 8;

    const bodyGeometry = whiteGeometry(model.geometry);
    const labelGeometry = new THREE.PlaneGeometry(model.label.w, model.label.h);
    labelGeometry.translate(model.label.center[0], model.label.center[1], model.label.center[2] + 0.0006);
    const bake = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    const rect = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    bodyGeometry.setAttribute('aBake', bake);
    labelGeometry.setAttribute('aBake', bake);
    labelGeometry.setAttribute('aRect', rect);

    const bodyMaterial = new THREE.MeshStandardMaterial({ roughness: 0.85 });
    patchBakedLight(bodyMaterial, WALL_GLOSS, CEILING);
    const labelMaterial = new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.95 });
    patchAtlasUv(labelMaterial);
    const body = new THREE.InstancedMesh(bodyGeometry, bodyMaterial, count);
    const label = new THREE.InstancedMesh(labelGeometry, labelMaterial, count);
    body.castShadow = true;
    body.receiveShadow = label.receiveShadow = true;
    body.frustumCulled = label.frustumCulled = false;
    this.group.add(body, label);

    const batch: Batch = { system, zone, roms, model, scale, body, label, atlas, context, columns, cellW, cellH, dirty: true };
    const color = new THREE.Color();
    const inset = 0.5;
    roms.forEach((rom, i) => {
      const column = i % columns, row = Math.floor(i / columns);
      body.setColorAt(i, color.set(shellColor(rom, system)));
      drawLabel(context, column * cellW, row * cellH, cellW, cellH, rom, system, null);
      rect.setXYZW(i, (column * cellW + inset) / canvas.width, 1 - ((row + 1) * cellH - inset) / canvas.height, (cellW - inset * 2) / canvas.width, (cellH - inset * 2) / canvas.height);
      this.place(batch, i, 0);
    });
    return batch;
  }

  /** 站到架子前面時把卡帶打亮（0–1）：房間的情境不變，只有要挑的東西看得清楚。 */
  setBrowse(amount: number): void {
    if (Math.abs(amount - this.browse) < 0.004 && amount !== 0 && amount !== 1) return;
    this.browse = amount;
    this.relight();
  }

  /** 換情境燈後，重新計算每張卡帶收到的層板燈與霓虹光。 */
  relight(): void {
    const color = new THREE.Color();
    const led = this.lighting.mood.groups.led * 0.5;
    const dark = Math.max(0, 2.4 - this.lighting.mood.ambient * 0.75) * this.browse;
    this.tags.glow = THREE.MathUtils.lerp(0.32, 1, this.browse);
    for (const batch of this.batches.values()) {
      const bake = batch.body.geometry.getAttribute('aBake') as THREE.InstancedBufferAttribute;
      batch.zone.slots.forEach((slot, i) => {
        this.lighting.sample(slot.x, slot.y + 0.08, slot.z + 0.05, 0, 0.1, 0.99, color);
        // 每層上緣的層板燈，讓每一張標籤都讀得清楚。
        // 看架子時補上一層中性的光；霓虹的顏色留一半，封面才不會偏色。
        const keep = 1 - 0.5 * this.browse;
        bake.setXYZW(i, color.r * keep + led * 0.95 + dark, color.g * keep + led * 0.8 + dark * 0.95, color.b * keep + led * 0.66 + dark * 0.88, 0.9);
      });
      bake.needsUpdate = true;
    }
  }

  private place(batch: Batch, index: number, lift: number): void {
    const slot = batch.zone.slots[index];
    const s = this.hidden.has(`${batch.system}:${index}`) ? 0 : batch.scale * (1 + lift * 0.1);
    this.matrix.makeRotationX(LEAN * (1 - lift));
    this.matrix.scale(new THREE.Vector3(s, s, s));
    this.matrix.setPosition(slot.x, slot.y + lift * 0.012 - batch.model.min[1] * s, slot.z + lift * 0.075);
    batch.body.setMatrixAt(index, this.matrix);
    batch.label.setMatrixAt(index, this.matrix);
    batch.body.instanceMatrix.needsUpdate = batch.label.instanceMatrix.needsUpdate = true;
  }

  /** 架上某張卡帶的世界座標姿態，拿起與放回時用。 */
  slotTransform(system: SystemKey, index: number): { position: THREE.Vector3; quaternion: THREE.Quaternion; scale: number } {
    const batch = this.batches.get(system)!;
    const slot = batch.zone.slots[index];
    return {
      position: new THREE.Vector3(slot.x, slot.y - batch.model.min[1] * batch.scale + 0.012, slot.z + 0.075),
      quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0)),
      scale: batch.scale,
    };
  }

  setLifted(system: SystemKey, index: number | null): void {
    for (const item of this.lift.values()) item.target = 0;
    if (index === null || index < 0) return;
    const batch = this.batches.get(system);
    if (!batch) return;
    const key = `${system}:${index}`;
    const item = this.lift.get(key);
    if (item) item.target = 1; else this.lift.set(key, { batch, index, value: 0, target: 1 });
  }

  setHidden(system: SystemKey, index: number, hidden: boolean): void {
    const batch = this.batches.get(system);
    if (!batch) return;
    const key = `${system}:${index}`;
    if (hidden) this.hidden.add(key); else this.hidden.delete(key);
    this.place(batch, index, 0);
  }

  /** @returns 是否還有卡帶在動。 */
  update(dt: number): boolean {
    for (const [key, item] of this.lift) {
      item.value += (item.target - item.value) * (1 - Math.exp(-dt * 16));
      if (item.target === 0 && item.value < 0.004) { item.value = 0; this.lift.delete(key); }
      this.place(item.batch, item.index, item.value);
    }
    return [...this.lift.values()].some((item) => Math.abs(item.target - item.value) > 0.004);
  }

  /** 逐批載入封面並重畫標籤；分批上傳，避免一次卡住畫面。 */
  async loadCovers(onProgress: (done: number, total: number) => void, first?: SystemKey): Promise<void> {
    const jobs: Array<{ batch: Batch; index: number }> = [];
    const batches = [...this.batches.values()].sort((a, b) => Number(b.system === first) - Number(a.system === first));
    for (const batch of batches) batch.roms.forEach((_, index) => jobs.push({ batch, index }));
    const total = jobs.length;
    let done = 0;
    const worker = async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const { batch, index } = job;
        const art = await loadCover(batch.roms[index]);
        if (art) {
          drawLabel(batch.context, index % batch.columns * batch.cellW, Math.floor(index / batch.columns) * batch.cellH, batch.cellW, batch.cellH, batch.roms[index], batch.system, art);
          art.image.close();
          batch.dirty = true;
        }
        onProgress(++done, total);
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    this.flush(true);
  }

  /** 每次最多上傳一張圖集。 */
  flush(all = false): boolean {
    const now = performance.now();
    if (this.tags.write(3)) return true;
    if (!all && now < this.pending) return false;
    let uploaded = false;
    for (const batch of this.batches.values()) {
      if (!batch.dirty) continue;
      batch.dirty = false;
      batch.atlas.needsUpdate = true;
      uploaded = true;
      if (!all) break;
    }
    if (uploaded) this.pending = now + 350;
    return uploaded;
  }

  /** @param light 烘焙光的亮度：拿在手上要亮，放在桌上就跟著房間暗一點。 */
  createHero(system: SystemKey, rom: RomInfo, light = 0.78): HeroCart {
    const batch = this.batches.get(system) ?? [...this.batches.values()][0];
    const { model } = batch;
    const group = new THREE.Group();
    const constant = (count: number) => {
      const data = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) data.set([light, light * 0.94, light * 0.88, 0.95], i * 4);
      return new THREE.BufferAttribute(data, 4);
    };
    const bodyGeometry = whiteGeometry(model.geometry);
    bodyGeometry.setAttribute('aBake', constant(bodyGeometry.getAttribute('position').count));
    const bodyMaterial = new THREE.MeshStandardMaterial({ color: shellColor(rom, system), roughness: 0.55 });
    patchBakedLight(bodyMaterial, HERO_GLOSS, CEILING);
    const labelGeometry = new THREE.PlaneGeometry(model.label.w, model.label.h);
    labelGeometry.translate(model.label.center[0], model.label.center[1], model.label.center[2] + 0.0006);
    labelGeometry.setAttribute('aBake', constant(4));
    const width = 768, height = Math.round(width / (model.label.w / model.label.h));
    const [canvas, context] = makeCanvas(width, height);
    // 先放架上那張標籤，封面解開後再換成清晰的。
    const cell = batch.roms.indexOf(rom);
    if (cell >= 0 && batch.system === system) context.drawImage(batch.context.canvas, cell % batch.columns * batch.cellW, Math.floor(cell / batch.columns) * batch.cellH, batch.cellW, batch.cellH, 0, 0, width, height);
    else drawLabel(context, 0, 0, width, height, rom, system, null);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    const labelMaterial = new THREE.MeshStandardMaterial({ map, roughness: 0.85 });
    patchBakedLight(labelMaterial, HERO_GLOSS, CEILING);
    void loadCover(rom).then((art) => {
      if (!art) return;
      drawLabel(context, 0, 0, width, height, rom, system, art);
      art.image.close();
      map.needsUpdate = true;
    });
    const inner = new THREE.Group();
    inner.add(new THREE.Mesh(bodyGeometry, bodyMaterial), new THREE.Mesh(labelGeometry, labelMaterial));
    const floor = connectorFloor(bodyGeometry, model.min[1]);
    const extras: Array<{ dispose(): void }> = [];
    let slot: HeroCart['slot'] = null;
    if (floor) {
      const edge = new THREE.PlaneGeometry(floor.x1 - floor.x0, floor.z1 - floor.z0).rotateX(Math.PI / 2);
      edge.translate((floor.x0 + floor.x1) / 2, floor.y - 0.0004, (floor.z0 + floor.z1) / 2);
      edge.setAttribute('aBake', constant(4));
      const gold = new THREE.MeshStandardMaterial({ map: contactTexture(CONTACT_PINS[system]), roughness: 0.85 });
      patchBakedLight(gold, HERO_GLOSS, CEILING);
      const face = new SlotFace(light, CONTACT_PINS[system]);
      const film = new THREE.MeshBasicMaterial({ map: face.map, transparent: true, depthWrite: false });
      const front = new THREE.Mesh(edge, film);
      front.position.y = -0.0004;
      inner.add(new THREE.Mesh(edge, gold), front);
      extras.push(edge, gold, film, face);
      slot = { face, x: (floor.x0 + floor.x1) / 2, z: (floor.z0 + floor.z1) / 2, width: floor.x1 - floor.x0, height: floor.z1 - floor.z0 };
    }
    // 以底部中心為原點，插進卡槽時直接對齊。
    inner.position.set(0, -model.min[1], 0);
    group.add(inner);
    return {
      group,
      size: new THREE.Vector3(...model.size),
      slot,
      dispose() {
        group.removeFromParent();
        for (const item of [bodyGeometry, labelGeometry, bodyMaterial, labelMaterial, map, ...extras]) item.dispose();
      },
    };
  }

  dispose(): void {
    for (const batch of this.batches.values()) {
      batch.body.geometry.dispose();
      batch.label.geometry.dispose();
      (batch.body.material as THREE.Material).dispose();
      (batch.label.material as THREE.Material).dispose();
      batch.atlas.dispose();
      batch.body.dispose();
      batch.label.dispose();
    }
    this.batches.clear();
    this.tags.dispose();
  }
}
