/**
 * 卡帶牆：每台主機一批 instancing（卡匣 + 標籤各一次繪製），標籤由封面即時合成到圖集。
 */
import * as THREE from 'three';
import type { RomInfo, SystemKey } from '../app/types';
import { getRomCoverUrl, getRomDisplayName } from '../catalog/machines';
import { getRomMagazineMeta } from '../data/rom-metadata';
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
  arcade: ['#26282f', '#3a2430', '#22303d', '#2e2e24'],
};

const LABEL_ACCENT: Record<SystemKey, string> = {
  nes: '#b3202e', gb: '#5a2a6a', gg: '#137f7a', sms: '#137f7a', genesis: '#23262e', snes: '#4b3f96', n64: '#1c4fa8', arcade: '#c2491a',
};

const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';

export interface CoverArt { image: ImageBitmap | HTMLImageElement; sx: number; sy: number; sw: number; sh: number; tone: string }

let probe: CanvasRenderingContext2D | null = null;

/** 封面圖四周有米色補邊，找出真正的圖面範圍與平均色。 */
export function trimCover(image: ImageBitmap | HTMLImageElement): CoverArt {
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
function drawTitle(c: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, h: number, maxSize: number, maxLines: number): void {
  // 字寬與字級成正比：每個詞只量一次，之後換字級直接按比例算（兩百多張標籤逐級重量會拖慢進場）。
  c.font = `800 100px ${FONT}`;
  const tokens = (text.match(/[A-Za-z0-9'.!?:&-]+\s*|\s+|./gu) ?? []).map((token) => ({ token, width: c.measureText(token).width / 100 }));
  for (let size = maxSize; size >= maxSize * 0.42; size *= 0.92) {
    const lines: Array<{ text: string; width: number }> = [];
    let line = { text: '', width: 0 };
    for (const { token, width } of tokens) {
      if (line.text && (line.width + width) * size > w) { lines.push(line); line = { text: token.trimStart(), width }; } else { line.text += token; line.width += width; }
    }
    if (line.text.trim()) lines.push(line);
    const pitch = size * 1.18;
    const tooWide = lines.some((l) => l.width * size > w);
    if ((lines.length > maxLines || lines.length * pitch > h || tooWide) && size * 0.92 >= maxSize * 0.42) continue;
    c.font = `800 ${size}px ${FONT}`;
    lines.slice(0, maxLines).forEach((l, i) => c.fillText(l.text.trim(), x, y + (h - Math.min(lines.length, maxLines) * pitch) / 2 + pitch * (i + 0.5), w));
    return;
  }
}

/** 一張卡帶標籤：橫式封面滿版加標題帶；直式封面在左、標題在右。 */
export function drawLabel(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, rom: RomInfo, system: SystemKey, art: CoverArt | null): void {
  const title = getRomDisplayName(rom).replace(/\s*[(（][^)）]*[)）]\s*$/, '');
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
    const band = h * 0.25;
    c.fillStyle = 'rgba(12,10,16,.86)';
    c.fillRect(x, y + h - band, w, band);
    c.fillStyle = accent;
    c.fillRect(x, y + h - band, w, Math.max(1, h * 0.018));
    c.fillStyle = '#fff';
    c.textAlign = 'center';
    drawTitle(c, title, x + w / 2, y + h - band, w * 0.94, band, band * 0.72, 1);
  } else {
    const aw = art ? Math.min(w * 0.56, h * (art.sw / art.sh)) : 0;
    if (art) drawCover(c, art, x, y, aw, h);
    const px = x + aw + w * 0.035, pw = w - aw - w * 0.07;
    const meta = getRomMagazineMeta(rom);
    c.fillStyle = 'rgba(255,255,255,.14)';
    c.fillRect(x + aw, y, w - aw, h * 0.17);
    c.textAlign = 'left';
    c.fillStyle = 'rgba(255,255,255,.88)';
    c.font = `700 ${h * 0.1}px ${FONT}`;
    c.fillText(/^\d/.test(meta.year) ? meta.year : 'ARCHIVE', px, y + h * 0.09, pw);
    c.fillStyle = '#fff';
    drawTitle(c, title, px, y + h * 0.2, pw, h * 0.76, h * 0.2, 4);
  }
  c.strokeStyle = 'rgba(0,0,0,.35)';
  c.lineWidth = Math.max(1, h * 0.012);
  c.strokeRect(x, y, w, h);
  c.restore();
}

const covers = new Map<string, Promise<CoverArt | null>>();

export function loadCover(rom: RomInfo): Promise<CoverArt | null> {
  const url = getRomCoverUrl(rom);
  if (!url) return Promise.resolve(null);
  let task = covers.get(url);
  if (!task) {
    task = new Promise((resolve) => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => { try { resolve(trimCover(image)); } catch { resolve(null); } };
      image.onerror = () => resolve(null);
      image.src = url;
    });
    covers.set(url, task);
  }
  return task;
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
let contacts: THREE.CanvasTexture | null = null;
function contactTexture(): THREE.CanvasTexture {
  if (contacts) return contacts;
  const [canvas, c] = makeCanvas(1024, 96);
  c.fillStyle = '#14110f';
  c.fillRect(0, 0, 1024, 96);
  c.fillStyle = '#1d4a35';
  c.fillRect(26, 26, 972, 44);
  for (let i = 0; i < 30; i++) {
    const gold = c.createLinearGradient(0, 28, 0, 68);
    gold.addColorStop(0, '#f6d987'); gold.addColorStop(0.5, '#d3a23f'); gold.addColorStop(1, '#8f6420');
    c.fillStyle = gold;
    c.fillRect(40 + i * 31.8, 28, 21, 40);
  }
  contacts = new THREE.CanvasTexture(canvas);
  contacts.colorSpace = THREE.SRGBColorSpace;
  contacts.anisotropy = 8;
  return contacts;
}

export interface HeroCart {
  group: THREE.Group;
  size: THREE.Vector3;
  dispose(): void;
}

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

function patchAtlasUv(material: THREE.MeshStandardMaterial): void {
  patchBakedLight(material, WALL_GLOSS, CEILING);
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    base.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aRect;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n\tvMapUv = aRect.xy + uv * aRect.zw;');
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

export class CartridgeWall {
  readonly group = new THREE.Group();
  readonly batches = new Map<SystemKey, Batch>();
  private readonly lift = new Map<string, { batch: Batch; index: number; value: number; target: number }>();
  private readonly hidden = new Set<string>();
  private readonly matrix = new THREE.Matrix4();
  private pending = 0;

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
  }

  private build(zone: ShelfZone, roms: RomInfo[], model: CartModel, maxTexture: number): Batch {
    const { system, slots } = zone;
    const slotWidth = Math.min(...slots.map((slot) => slot.width));
    const scale = Math.min(cartScale(system), slotWidth * 0.95 / model.size[0], (SHELF.rowPitch - 0.045) / model.size[1]);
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

  /** 換情境燈後，重新計算每張卡帶收到的層板燈與霓虹光。 */
  relight(): void {
    const color = new THREE.Color();
    const led = this.lighting.mood.groups.led * 0.5;
    for (const batch of this.batches.values()) {
      const bake = batch.body.geometry.getAttribute('aBake') as THREE.InstancedBufferAttribute;
      batch.zone.slots.forEach((slot, i) => {
        this.lighting.sample(slot.x, slot.y + 0.08, slot.z + 0.05, 0, 0.1, 0.99, color);
        // 每層上緣的層板燈，讓每一張標籤都讀得清楚。
        bake.setXYZW(i, color.r + led * 0.95, color.g + led * 0.8, color.b + led * 0.66, 0.9);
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

  createHero(system: SystemKey, rom: RomInfo): HeroCart {
    const batch = this.batches.get(system) ?? [...this.batches.values()][0];
    const { model } = batch;
    const group = new THREE.Group();
    const constant = (count: number, light: number) => {
      const data = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) data.set([light, light * 0.94, light * 0.88, 0.95], i * 4);
      return new THREE.BufferAttribute(data, 4);
    };
    const bodyGeometry = whiteGeometry(model.geometry);
    bodyGeometry.setAttribute('aBake', constant(bodyGeometry.getAttribute('position').count, 0.75));
    const bodyMaterial = new THREE.MeshStandardMaterial({ color: shellColor(rom, system), roughness: 0.55 });
    patchBakedLight(bodyMaterial, HERO_GLOSS, CEILING);
    const labelGeometry = new THREE.PlaneGeometry(model.label.w, model.label.h);
    labelGeometry.translate(model.label.center[0], model.label.center[1], model.label.center[2] + 0.0006);
    labelGeometry.setAttribute('aBake', constant(4, 0.8));
    const width = 768, height = Math.round(width / (model.label.w / model.label.h));
    const [canvas, context] = makeCanvas(width, height);
    drawLabel(context, 0, 0, width, height, rom, system, null);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    const labelMaterial = new THREE.MeshStandardMaterial({ map, roughness: 0.85 });
    patchBakedLight(labelMaterial, HERO_GLOSS, CEILING);
    void loadCover(rom).then((art) => {
      if (!art) return;
      drawLabel(context, 0, 0, width, height, rom, system, art);
      map.needsUpdate = true;
    });
    const inner = new THREE.Group();
    inner.add(new THREE.Mesh(bodyGeometry, bodyMaterial), new THREE.Mesh(labelGeometry, labelMaterial));
    const floor = connectorFloor(bodyGeometry, model.min[1]);
    const extras: Array<{ dispose(): void }> = [];
    if (floor) {
      const edge = new THREE.PlaneGeometry(floor.x1 - floor.x0, floor.z1 - floor.z0).rotateX(Math.PI / 2);
      edge.translate((floor.x0 + floor.x1) / 2, floor.y - 0.0004, (floor.z0 + floor.z1) / 2);
      edge.setAttribute('aBake', constant(4, 0.8));
      const gold = new THREE.MeshStandardMaterial({ map: contactTexture(), roughness: 0.85 });
      patchBakedLight(gold, HERO_GLOSS, CEILING);
      inner.add(new THREE.Mesh(edge, gold));
      extras.push(edge, gold);
    }
    // 以底部中心為原點，插進卡槽時直接對齊。
    inner.position.set(0, -model.min[1], 0);
    group.add(inner);
    return {
      group,
      size: new THREE.Vector3(...model.size),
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
  }
}
