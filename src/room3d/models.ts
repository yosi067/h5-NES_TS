/**
 * 讀取 3D Builds 匯出、由 tools/room3d/build-models.mjs 編譯的模型。
 */
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { getPublicAssetUrl } from '../app/assets';

export type Vec3 = [number, number, number];

/** 讓出一幀：大段的準備工作拆開做，畫面才不會頓一下。 */
export const breathe = () => new Promise<void>((resolve) => { setTimeout(resolve); });

interface EncodedMesh {
  v: [number, number];
  vertices: number;
  i: [number, number];
  indices: number;
  min: Vec3;
  extent: number;
  /** 有毛的模型才有：每個頂點的毛流、毛長、花紋與會動的部位（見 tools/room3d/cat-coat.mjs）。 */
  f?: [number, number];
  /** 遠看用的粗略網格，和原本的網格共用頂點。 */
  far?: [number, number];
  farIndices?: number;
}

export interface PlaneAnchor { center: Vec3; w: number; h: number; tiltDeg?: number; cornerRadius?: number; depthBehind?: number }

export interface FacingAnchor { center: Vec3; width: number; height: number; facing: Vec3; tiltDeg?: number }
export interface PrintAnchor { id: string; center: Vec3; tiltDeg?: number; spinDeg?: number }

export interface ModelAnchors {
  slot?: { pos: Vec3; tiltDeg?: number; maxLift?: number };
  led?: Vec3;
  screen?: PlaneAnchor;
  marquee?: PlaneAnchor;
  label?: PlaneAnchor;
  lens?: PlaneAnchor;
  prints?: PrintAnchor[];
  rotY?: number;
  scale?: number;
  box?: { min: Vec3; max: Vec3 };
  [key: string]: unknown;
}

interface ModelsJson {
  version: number;
  meshes: Array<EncodedMesh & { name: string; role?: string; owner?: string; finish: string; color?: Vec3 }>;
  carts: Record<string, EncodedMesh & { box: { min: Vec3; max: Vec3; size: Vec3 }; anchors: ModelAnchors }>;
  props?: Record<string, EncodedMesh & { box: { min: Vec3; max: Vec3; size: Vec3 }; anchors: ModelAnchors }>;
  figures?: Record<string, { box: { min: Vec3; max: Vec3; size: Vec3 }; anchors: ModelAnchors; parts: Array<EncodedMesh & { role: string; finish: string; color: Vec3 }> }>;
  anchors: Record<string, ModelAnchors>;
}

export interface RoomMesh {
  name: string;
  role: string | null;
  owner: string | null;
  finish: string;
  /** 零件原色（sRGB 0–255）。 */
  color: Vec3 | null;
  geometry: THREE.BufferGeometry;
}

export interface CartModel {
  geometry: THREE.BufferGeometry;
  size: Vec3;
  min: Vec3;
  label: PlaneAnchor;
}

/** 重複擺放的小物（飲料）：以自己的原點為準。 */
export interface PropModel { geometry: THREE.BufferGeometry; size: Vec3; min: Vec3; anchors: ModelAnchors }

/** 各部位可以分開動的東西（扭蛋、貓）：以自己的原點為準，正面朝 +z。 */
export interface FigureModel { parts: Array<{ role: string; finish: string; geometry: THREE.BufferGeometry; /** 遠看用的索引。 */ far?: THREE.BufferAttribute }>; size: Vec3; min: Vec3; anchors: ModelAnchors }

export interface RoomModels {
  figures: Record<string, FigureModel>;
  meshes: RoomMesh[];
  carts: Record<string, CartModel>;
  props: Record<string, PropModel>;
  anchors: Record<string, ModelAnchors>;
}

const srgbToLinear = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  srgbToLinear[i] = Math.round((c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)) * 65535);
}

function decode(bin: Uint8Array, mesh: EncodedMesh): THREE.BufferGeometry {
  const stride = 16;
  const raw = new Uint8Array(mesh.vertices * stride);
  MeshoptDecoder.decodeVertexBuffer(raw, mesh.vertices, stride, bin.subarray(mesh.v[0], mesh.v[0] + mesh.v[1]));
  const indexBytes = new Uint8Array(mesh.indices * 4);
  MeshoptDecoder.decodeIndexBuffer(indexBytes, mesh.indices, 4, bin.subarray(mesh.i[0], mesh.i[0] + mesh.i[1]));

  const u16 = new Uint16Array(raw.buffer);
  const position = new Float32Array(mesh.vertices * 3);
  const normal = new Int8Array(mesh.vertices * 4);
  const color = new Uint16Array(mesh.vertices * 4);
  /** RGB = 烘焙的次要光源，A = 環境遮蔽。 */
  const bake = new Float32Array(mesh.vertices * 4);
  const scale = mesh.extent / 65535;
  const signed = new Int8Array(raw.buffer);
  for (let n = 0; n < mesh.vertices; n++) {
    for (let a = 0; a < 3; a++) {
      position[n * 3 + a] = u16[n * 8 + a] * scale + mesh.min[a];
      normal[n * 4 + a] = signed[n * stride + 8 + a];
      color[n * 4 + a] = srgbToLinear[raw[n * stride + 12 + a]];
    }
    color[n * 4 + 3] = 65535;
    bake[n * 4 + 3] = raw[n * stride + 15] / 255;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
  geometry.setAttribute('color', new THREE.BufferAttribute(color, 4, true));
  geometry.setAttribute('aBake', new THREE.BufferAttribute(bake, 4));
  if (mesh.f) {
    const fur = new Uint8Array(mesh.vertices * 16);
    MeshoptDecoder.decodeVertexBuffer(fur, mesh.vertices, 16, bin.subarray(mesh.f[0], mesh.f[0] + mesh.f[1]));
    const comb = new Int8Array(mesh.vertices * 4), phase = new Uint16Array(mesh.vertices * 2), coat = new Uint8Array(mesh.vertices * 4), bone = new Uint8Array(mesh.vertices * 4);
    const words = new Uint16Array(fur.buffer);
    for (let n = 0; n < mesh.vertices; n++) {
      for (let a = 0; a < 4; a++) { comb[n * 4 + a] = fur[n * 16 + a]; coat[n * 4 + a] = fur[n * 16 + 8 + a]; bone[n * 4 + a] = fur[n * 16 + 12 + a]; }
      phase[n * 2] = words[n * 8 + 2];
      phase[n * 2 + 1] = words[n * 8 + 3];
    }
    geometry.setAttribute('aComb', new THREE.BufferAttribute(comb, 4, true));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phase, 2, true));
    geometry.setAttribute('aCoat', new THREE.BufferAttribute(coat, 4, true));
    geometry.setAttribute('aBone', new THREE.BufferAttribute(bone, 4, true));
  }
  const index = new Uint32Array(indexBytes.buffer);
  geometry.setIndex(new THREE.BufferAttribute(mesh.vertices < 65536 ? Uint16Array.from(index) : index, 1));
  return geometry;
}

function decodeFar(bin: Uint8Array, mesh: EncodedMesh): THREE.BufferAttribute | undefined {
  if (!mesh.far || !mesh.farIndices) return undefined;
  const bytes = new Uint8Array(mesh.farIndices * 4);
  MeshoptDecoder.decodeIndexBuffer(bytes, mesh.farIndices, 4, bin.subarray(mesh.far[0], mesh.far[0] + mesh.far[1]));
  return new THREE.BufferAttribute(Uint16Array.from(new Uint32Array(bytes.buffer)), 1);
}

/** 依面的朝向把世界座標投影成貼圖座標（公尺），磚牆與木紋才會是真實尺寸。 */
export function addWorldUv(geometry: THREE.BufferGeometry, metersPerTile: number): void {
  const p = geometry.getAttribute('position');
  const n = geometry.getAttribute('normal');
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    const u = ax > ay && ax > az ? p.getZ(i) : p.getX(i);
    const v = ay >= ax && ay >= az ? p.getZ(i) : p.getY(i);
    uv[i * 2] = u / metersPerTile;
    uv[i * 2 + 1] = v / metersPerTile;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/** 把平面零件（海報、螢幕、販賣機面板）攤平成 0–1 的貼圖座標；從房間內側看不會左右顛倒。 */
export function addFacingUv(geometry: THREE.BufferGeometry, facing: 'z' | '-x' | 'x'): void {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  const p = geometry.getAttribute('position');
  const uv = new Float32Array(p.count * 2);
  const span = box.getSize(new THREE.Vector3());
  for (let i = 0; i < p.count; i++) {
    const across = facing === 'z' ? (p.getX(i) - box.min.x) / span.x
      : facing === '-x' ? (p.getZ(i) - box.min.z) / span.z
        : 1 - (p.getZ(i) - box.min.z) / span.z;
    uv[i * 2] = across;
    uv[i * 2 + 1] = (p.getY(i) - box.min.y) / span.y;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/** 讀一組模型：整個房間（models），或另外下載的玩具包（toys）與節日包（season-…）。 */
export async function loadRoomModels(onProgress?: (ratio: number) => void, pack = 'models'): Promise<RoomModels> {
  const base = getPublicAssetUrl('assets/room3d/');
  // 網站更新後，瀏覽器可能還留著幾分鐘前的舊模型，配上新的程式會打不開；每次都先問伺服器有沒有新版。
  const fresh: RequestInit = { cache: 'no-cache' };
  const [json, response] = await Promise.all([
    fetch(`${base}${pack}.json`, fresh).then((r) => {
      if (!r.ok) throw new Error('找不到 3D 模型索引');
      return r.json() as Promise<ModelsJson>;
    }),
    fetch(`${base}${pack}.bin`, fresh),
    MeshoptDecoder.ready,
  ]);
  if (!response.ok) throw new Error('找不到 3D 模型檔');
  const bin = new Uint8Array(await response.arrayBuffer());
  onProgress?.(0.5);
  const meshes = json.meshes.map((mesh) => ({
    name: mesh.name, role: mesh.role ?? null, owner: mesh.owner ?? null, finish: mesh.finish, color: mesh.color ?? null, geometry: decode(bin, mesh),
  }));
  const carts: Record<string, CartModel> = {};
  for (const [id, cart] of Object.entries(json.carts)) {
    carts[id] = { geometry: decode(bin, cart), size: cart.box.size, min: cart.box.min, label: cart.anchors.label! };
  }
  const props: Record<string, PropModel> = {};
  for (const [id, prop] of Object.entries(json.props ?? {})) props[id] = { geometry: decode(bin, prop), size: prop.box.size, min: prop.box.min, anchors: prop.anchors };
  const figures: Record<string, FigureModel> = {};
  for (const [id, figure] of Object.entries(json.figures ?? {})) {
    figures[id] = { parts: figure.parts.map((part) => ({ role: part.role, finish: part.finish, geometry: decode(bin, part), far: decodeFar(bin, part) })), size: figure.box.size, min: figure.box.min, anchors: figure.anchors };
  }
  onProgress?.(1);
  return { meshes, carts, props, figures, anchors: json.anchors };
}
