/**
 * 卡帶牆：每台主機一批 instancing（卡匣 + 標籤各一次繪製），標籤由封面即時合成到圖集。
 */
import * as THREE from 'three';
import type { RomInfo, SystemKey } from '../app/types';
import { getRomCoverUrl, getRomDisplayName } from '../catalog/machines';
import { paintContacts, SlotFace } from './cart-blow';
import { largeCover } from './covers';
import { BOARD, type Cut, type LabelText, type PrintJob } from './labels';
import { LabelPress } from './label-press';
import type { RoomLighting } from './lighting';
import { patchBakedLight } from './materials';
import type { CartModel } from './models';
import placements from './placements.json';
import type { QualityProfile } from './quality';
import { SHELF, type ShelfSlot, type ShelfZone } from './shelf-layout';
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

/** 每台主機印刷品的主色：標籤、盒子和說明書。 */
export const LABEL_ACCENT: Record<SystemKey, string> = {
  nes: '#b3202e', gb: '#5a2a6a', gg: '#137f7a', sms: '#137f7a', genesis: '#23262e', snes: '#4b3f96', n64: '#1c4fa8', arcade: '#c2491a',
};

/** 卡帶與架子上顯示的名稱：去掉後面括號裡的版本註記。 */
export const shortTitle = (rom: RomInfo) => getRomDisplayName(rom).replace(/\s*[(（][^)）]*[)）]\s*$/, '');

const textOf = (rom: RomInfo, system: SystemKey): LabelText => ({ title: shortTitle(rom), accent: LABEL_ACCENT[system] });

const coverOf = (rom: RomInfo) => ({ url: absolute(getRomCoverUrl(rom)), padded: true });
/** 背景執行緒不知道網頁在哪裡，要給完整的網址。 */
const absolute = (url: string) => url && new URL(url, document.baseURI).href;

/** 用現成的像素做貼圖。送進顯示卡以後，主記憶體這一份就丟掉。 */
function pixelTexture(pixels: ArrayBuffer, width: number, height: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array(pixels), width, height);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  texture.onUpdate = () => { texture.image.data = null; };
  return texture;
}

/** 一張貼圖集：很多張標籤或牌子拼在一起，一次畫完。 */
interface Sheet {
  texture: THREE.DataTexture;
  /** 有新貼上的，遠看用的縮小版還沒跟上。 */
  stale: boolean;
}

/** @param color 還沒貼上東西的地方是什麼顏色（#rrggbb） */
function makeSheet(width: number, height: number, color: string): Sheet {
  const hex = parseInt(color.slice(1), 16), blank = new Uint32Array(width * height).fill(0xff000000 + ((hex & 0xff) << 16) + (hex & 0xff00) + (hex >> 16));
  return { texture: pixelTexture(blank.buffer, width, height), stale: false };
}

/** 排隊等著印的一份，以及印好要貼在哪裡。 */
interface Order { sheet: Sheet; x: number; y: number; job: PrintJob; system: SystemKey | null; file: string }

interface Batch {
  system: SystemKey;
  zone: ShelfZone;
  roms: RomInfo[];
  model: CartModel;
  scale: number;
  body: THREE.InstancedMesh;
  label: THREE.InstancedMesh;
  sheet: Sheet;
  columns: number;
  cellW: number;
  cellH: number;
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
  readonly sheet: Sheet;
  /** 一排一排寫上片名。 */
  readonly orders: Order[] = [];
  private readonly material: THREE.MeshBasicMaterial;
  /** 每台主機的第一塊牌子是第幾塊。 */
  private readonly start = new Map<SystemKey, number>();
  private readonly matrix = new THREE.Matrix4();

  constructor(batches: Iterable<Batch>, quality: QualityProfile) {
    let first = 0;
    const list = [...batches].flatMap((batch) => { this.start.set(batch.system, first); first += batch.roms.length; return batch.roms.map((rom, i) => ({ text: textOf(rom, batch.system), system: batch.system, slot: batch.zone.slots[i] })); });
    const cellW = quality.tier === 'low' ? 200 : 288, cellH = Math.round(cellW * TAG.h / TAG.w), columns = Math.floor(2048 / cellW), width = columns * cellW, height = Math.ceil(list.length / columns) * cellH;
    this.sheet = makeSheet(width, height, BOARD);
    const geometry = new THREE.PlaneGeometry(TAG.w, TAG.h);
    const rect = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 4), 4);
    geometry.setAttribute('aRect', rect);
    this.material = new THREE.MeshBasicMaterial({ map: this.sheet.texture });
    this.material.onBeforeCompile = instancedRect;
    this.material.customProgramCacheKey = () => 'room3d-tag';
    this.mesh = new THREE.InstancedMesh(geometry, this.material, list.length);
    this.mesh.frustumCulled = false;
    list.forEach(({ system, slot }, i) => {
      const x = i % columns * cellW, y = Math.floor(i / columns) * cellH;
      // 架子共用格的卡帶間隔很寬，牌子只留一般寬度。
      this.place(system, i - this.start.get(system)!, slot, 1);
      rect.setXYZW(i, (x + 0.5) / width, 1 - (y + cellH - 0.5) / height, (cellW - 1) / width, (cellH - 1) / height);
    });
    for (let i = 0; i < list.length; i += columns) {
      const items = Array.from({ length: columns }, (_, k) => list[i + k]?.text ?? { title: '', accent: BOARD });
      this.orders.push({ sheet: this.sheet, x: 0, y: i / columns * cellH, job: { kind: 'tags', w: cellW, h: cellH, items, covers: [] }, system: null, file: '' });
    }
  }

  /** @param open 牌子翻開多少；換位置時先闔上，到新的格子再翻開 */
  place(system: SystemKey, index: number, slot: ShelfSlot, open: number): void {
    this.matrix.makeScale(1, Math.max(0.001, open), 1).setPosition(slot.x, slot.y - TAG.h / 2 + 0.003, SHELF.front + 0.0015);
    this.mesh.setMatrixAt(this.start.get(system)! + index, this.matrix);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  set glow(value: number) { this.material.color.setScalar(value); }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.sheet.texture.dispose();
    this.mesh.dispose();
  }
}

export class CartridgeWall {
  readonly group = new THREE.Group();
  readonly batches = new Map<SystemKey, Batch>();
  private readonly lift = new Map<string, { batch: Batch; index: number; value: number; target: number }>();
  private readonly hidden = new Set<string>();
  /** 每張封面扣掉補邊後的範圍（佔整張圖的比例）與長寬比；資訊卡用。 */
  readonly crops = new Map<string, Cut>();
  private readonly matrix = new THREE.Matrix4();
  private readonly tags: ShelfTags;
  private readonly press = new LabelPress();
  /** 還沒印的，以及印好了等著貼上的。 */
  private orders: Order[] = [];
  private readonly prints: Array<{ order: Order; pixels: ArrayBuffer; done(): void }> = [];
  private readonly sheets: Sheet[];
  private nextShrink = 0;
  /** 拿在手上或放在桌上的卡帶剛換了清晰的標籤。 */
  private sharper = false;
  private browse = 0;
  /** 正在換格子的卡帶：各自從哪一格出發、晚多久動身。 */
  private flights: Array<{ batch: Batch; from: ShelfSlot[]; delay: number[]; clock: number }> = [];

  constructor(
    zones: ShelfZone[],
    romsBySystem: Map<SystemKey, RomInfo[]>,
    models: Record<string, CartModel>,
    private readonly quality: QualityProfile,
    private readonly lighting: RoomLighting,
    private readonly renderer: THREE.WebGLRenderer,
  ) {
    for (const zone of zones) {
      const roms = romsBySystem.get(zone.system) ?? [];
      const model = models[CART_MODEL[zone.system]] ?? models.fc;
      if (roms.length && model) this.batches.set(zone.system, this.build(zone, roms, model));
    }
    this.tags = new ShelfTags(this.batches.values(), quality);
    this.group.add(this.tags.mesh);
    this.sheets = [this.tags.sheet, ...[...this.batches.values()].map((batch) => batch.sheet)];
  }

  private build(zone: ShelfZone, roms: RomInfo[], model: CartModel): Batch {
    const { system, slots } = zone;
    const slotWidth = Math.min(...slots.map((slot) => slot.width));
    const scale = Math.min(cartScale(system) * SHELF_ENLARGE, slotWidth * 0.94 / model.size[0], (SHELF.rowPitch - 0.055) / model.size[1]);
    const count = roms.length;

    const aspect = model.label.w / model.label.h;
    const limit = Math.min(this.renderer.capabilities.maxTextureSize, 4096);
    let cellW = this.quality.labelWidth;
    let cellH = Math.round(cellW / aspect);
    let columns = Math.min(count, Math.floor(limit / cellW));
    while (Math.ceil(count / columns) * cellH > limit) {
      cellW = Math.floor(cellW * 0.85);
      cellH = Math.round(cellW / aspect);
      columns = Math.min(count, Math.floor(limit / cellW));
    }
    const width = columns * cellW, height = Math.ceil(count / columns) * cellH, sheet = makeSheet(width, height, LABEL_ACCENT[system]);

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
    const labelMaterial = new THREE.MeshStandardMaterial({ map: sheet.texture, roughness: 0.95 });
    patchAtlasUv(labelMaterial);
    const body = new THREE.InstancedMesh(bodyGeometry, bodyMaterial, count);
    const label = new THREE.InstancedMesh(labelGeometry, labelMaterial, count);
    body.castShadow = true;
    body.receiveShadow = label.receiveShadow = true;
    body.frustumCulled = label.frustumCulled = false;
    this.group.add(body, label);

    const batch: Batch = { system, zone, roms, model, scale, body, label, sheet, columns, cellW, cellH };
    const color = new THREE.Color();
    const inset = 0.5;
    roms.forEach((rom, i) => {
      const column = i % columns, row = Math.floor(i / columns);
      body.setColorAt(i, color.set(shellColor(rom, system)));
      rect.setXYZW(i, (column * cellW + inset) / width, 1 - ((row + 1) * cellH - inset) / height, (cellW - inset * 2) / width, (cellH - inset * 2) / height);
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

  /** 換到新的格子：抽出來、飛過去、再推進去。slots 要先換好。@param from 每一片原本的格子 */
  fly(system: SystemKey, from: ShelfSlot[], instant: boolean): void {
    const batch = this.batches.get(system);
    if (!batch) return;
    const { slots } = batch.zone;
    this.flights = this.flights.filter((flight) => flight.batch !== batch);
    if (instant) from.forEach((_, i) => { this.place(batch, i, 0); this.tags.place(system, i, slots[i], 1); });
    // 由左上往右下，像一陣風掃過去。
    else this.flights.push({ batch, from, clock: 0, delay: from.map((slot, i) => (slot === slots[i] ? -1 : (slot.x - batch.zone.min[0]) * 0.12 + (batch.zone.max[1] - slot.y) * 0.13 + (hash(batch.roms[i].file) % 100) / 700)) });
    this.relight();
  }

  private stepFlights(dt: number): void {
    const long = 0.95, size = new THREE.Vector3();
    for (const flight of this.flights) {
      flight.clock += dt;
      const { batch, from, delay, clock } = flight, { slots } = batch.zone;
      let left = false;
      delay.forEach((wait, i) => {
        if (wait < 0) return;
        const t = Math.min(1, Math.max(0, (clock - wait) / long)), a = from[i], b = slots[i];
        if (t < 1) left = true;
        if (this.hidden.has(`${batch.system}:${i}`)) return;
        const go = Math.min(1, Math.max(0, (t - 0.18) / 0.64)), e = go * go * (3 - 2 * go), out = Math.sin(Math.min(1, t) * Math.PI) ** 0.7, s = batch.scale;
        const lane = 0.12 + (i * 37 % 10) * 0.018;
        this.matrix.makeRotationX(LEAN * (1 - out)).scale(size.setScalar(s)).setPosition(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e - batch.model.min[1] * s + out * 0.02, a.z + out * lane);
        batch.body.setMatrixAt(i, this.matrix);
        batch.label.setMatrixAt(i, this.matrix);
        this.tags.place(batch.system, i, t < 0.5 ? a : b, t >= 1 || t <= 0 ? 1 : Math.max(0, Math.abs(t - 0.5) * 4 - 1));
      });
      batch.body.instanceMatrix.needsUpdate = batch.label.instanceMatrix.needsUpdate = true;
      if (!left) { flight.clock = -1; delay.forEach((wait, i) => { if (wait >= 0) this.place(batch, i, 0); }); }
    }
    this.flights = this.flights.filter((flight) => flight.clock >= 0);
  }

  /** @returns 是否還有卡帶在動。 */
  update(dt: number): boolean {
    if (this.flights.length) { this.stepFlights(dt); if (!this.lift.size) return true; }
    for (const [key, item] of this.lift) {
      item.value += (item.target - item.value) * (1 - Math.exp(-dt * 16));
      if (item.target === 0 && item.value < 0.004) { item.value = 0; this.lift.delete(key); }
      this.place(item.batch, item.index, item.value);
    }
    return this.flights.length > 0 || [...this.lift.values()].some((item) => Math.abs(item.target - item.value) > 0.004);
  }

  /** 陸續印好片名牌和標籤；貼上的工作由 flush 分幀做。@returns 片名牌都印好了（標籤要下載封面，不等） */
  printLabels(): Promise<unknown> {
    this.orders = [...this.tags.orders, ...[...this.batches.values()].flatMap(({ roms, system, sheet, columns, cellW, cellH }) => roms.map((rom, i): Order => (
      { sheet, x: i % columns * cellW, y: Math.floor(i / columns) * cellH, job: { kind: 'label', w: cellW, h: cellH, items: [textOf(rom, system)], covers: [coverOf(rom)] }, system, file: rom.file }
    )))];
    let rows = this.tags.orders.length;
    return new Promise<void>((ready) => {
      const line = async () => {
        for (let order = this.orders.shift(); order; order = this.orders.shift()) {
          const print = await this.press.print(order.job), current = order;
          if (!order.system && !--rows) ready();
          if (!print) continue;
          if (print.cut) this.crops.set(order.file, print.cut);
          const pasted = new Promise<void>((done) => { this.prints.push({ order: current, pixels: print.pixels, done }); });
          // 標籤貼好了才印下一張：很佔記憶體，不要堆著等。
          if (order.system) await pasted;
        }
      };
      for (let i = 0; i < 12; i++) void line();
    });
  }

  /** 走到某一台主機的架子前：先印這一台的。 */
  hurry(system: SystemKey): void { this.orders.sort((a, b) => Number(b.system === system) - Number(a.system === system)); }

  /** 載入畫面還蓋著時，把已經印好的一次貼上。 */
  settle(): void {
    while (this.prints.length) this.paste(this.prints.shift()!);
    for (const sheet of this.sheets) if (sheet.stale) this.shrink(sheet);
  }

  /** 每一幀花幾毫秒，把印好的貼上去。@returns 架上或手上的標籤有沒有變 */
  flush(): boolean {
    const now = performance.now(), changed = this.sharper || this.prints.length > 0;
    this.sharper = false;
    while (this.prints.length && performance.now() < now + 3) this.paste(this.prints.shift()!);
    const waiting = now > this.nextShrink ? this.sheets.findIndex((sheet) => sheet.stale) : -1;
    if (waiting < 0) return changed;
    // 輪流來，不會只顧著最大的那一張。
    const [sheet] = this.sheets.splice(waiting, 1);
    this.sheets.push(sheet);
    this.shrink(sheet);
    this.nextShrink = now + 150;
    return true;
  }

  /** 只傳有變的那一塊進顯示卡；圖集一張十幾 MB，整張重傳畫面會頓一下。 */
  private paste({ order: { sheet, x, y, job }, pixels, done }: { order: Order; pixels: ArrayBuffer; done(): void }): void {
    const { texture } = sheet, piece = new THREE.DataTexture(new Uint8Array(pixels), job.w * job.items.length, job.h);
    this.renderer.initTexture(texture);
    texture.generateMipmaps = false;
    // 貼圖的原點在左下角。
    this.renderer.copyTextureToTexture(piece, texture, null, new THREE.Vector2(x, texture.image.height - y - job.h));
    texture.generateMipmaps = true;
    sheet.stale = true;
    done();
  }

  /** 重算遠看用的縮小版。整張都要算，所以不是每貼一格就算一次。 */
  private shrink(sheet: Sheet): void {
    const { renderer } = this, gl = renderer.getContext();
    renderer.state.bindTexture(gl.TEXTURE_2D, (renderer.properties.get(sheet.texture) as { __webglTexture: WebGLTexture }).__webglTexture);
    gl.generateMipmap(gl.TEXTURE_2D);
    renderer.state.unbindTexture();
    sheet.stale = false;
  }

  /**
   * @param light 烘焙光的亮度：放在桌上的跟著房間暗一點。
   * @param studio 拿在手上端詳時的攝影棚光；有它就只靠反射照亮，看得出塑膠的弧面。
   */
  createHero(system: SystemKey, rom: RomInfo, light = 0.78, studio: THREE.Texture | null = null): HeroCart {
    if (studio) light = 0.16;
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
    // 先用架上那張標籤，清晰的印好後再換。
    const width = 768, height = Math.round(width / (model.label.w / model.label.h));
    const labelMaterial = new THREE.MeshStandardMaterial({ map: batch.sheet.texture, roughness: 0.85 });
    patchBakedLight(labelMaterial, HERO_GLOSS, CEILING);
    const label = new THREE.Mesh(labelGeometry, labelMaterial), cell = batch.roms.indexOf(rom), rect = batch.label.geometry.getAttribute('aRect');
    const uv = labelGeometry.getAttribute('uv') as THREE.BufferAttribute, whole = uv.clone();
    label.visible = cell >= 0;
    if (label.visible) for (let i = 0; i < uv.count; i++) uv.setXY(i, rect.getX(cell) + uv.getX(i) * rect.getZ(cell), rect.getY(cell) + uv.getY(i) * rect.getW(cell));
    let sharp: THREE.DataTexture | null = null, gone = false;
    const large = largeCover(rom), covers = [...(large ? [{ url: absolute(large.url), padded: false }] : []), coverOf(rom)];
    void this.press.print({ kind: 'label', w: width, h: height, items: [textOf(rom, system)], covers }).then((print) => {
      if (!print || gone) return;
      labelMaterial.map = sharp = pixelTexture(print.pixels, width, height);
      uv.copy(whole).needsUpdate = true;
      label.visible = this.sharper = true;
    });
    if (studio) {
      for (const material of [bodyMaterial, labelMaterial]) { material.envMap = studio; material.envMapIntensity = 1; }
      bodyMaterial.roughness = 0.5;
      labelMaterial.roughness = 0.42;
    }
    const inner = new THREE.Group();
    inner.add(new THREE.Mesh(bodyGeometry, bodyMaterial), label);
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
        gone = true;
        group.removeFromParent();
        sharp?.dispose();
        for (const item of [bodyGeometry, labelGeometry, bodyMaterial, labelMaterial, ...extras]) item.dispose();
      },
    };
  }

  dispose(): void {
    this.press.close();
    for (const batch of this.batches.values()) {
      batch.body.geometry.dispose();
      batch.label.geometry.dispose();
      (batch.body.material as THREE.Material).dispose();
      (batch.label.material as THREE.Material).dispose();
      batch.sheet.texture.dispose();
      batch.body.dispose();
      batch.label.dispose();
    }
    this.batches.clear();
    this.tags.dispose();
  }
}
