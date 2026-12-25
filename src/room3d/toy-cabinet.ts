/**
 * 收藏角的展示櫃：十八格，一格一件玩具。收集到的是彩色的，還沒有的只看得到影子。
 * 玩具與櫃子都是 3D Builds 的零件；放在櫃子裡時合成幾個網格一次畫完，拿到手上的那件另外組起來。
 */
import * as THREE from 'three';
import { TOYS } from './coins';
import type { RoomLighting } from './lighting';
import { patchBakedLight } from './materials';
import { breathe, type FigureModel, loadRoomModels, type PlaneAnchor, type Vec3 } from './models';
import { refine } from './refine';
import { sfx } from './sfx';
import { makeCanvas, SOLID } from './textures';

interface Bay { center: Vec3; label: { center: Vec3; w: number; h: number; tiltDeg: number } }
interface Joint { pivot: Vec3; axis: Vec3; rangeDeg: [number, number] }
type Look = 'solid' | 'metal' | 'glow' | 'glass';

const LOOKS: Look[] = ['solid', 'metal', 'glow', 'glass'];
const lookOf = (finish: string): Look => (finish === 'metal' ? 'metal' : finish === 'emissive' ? 'glow' : finish === 'glass' ? 'glass' : 'solid');
/** 擺在櫃子裡比原本的尺寸大一點，站遠了也認得出來。 */
export const SHELF_SIZE = 1.18;
const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
/** 一次替多少個頂點算光。 */
const LIGHT_AT_ONCE = 12_000;
const ease = (t: number) => t * t * (3 - 2 * t);

/** 每一件稍微轉一點角度，看起來像人放上去的；正面朝房間內側（-x）。 */
const turnOf = (bay: number) => -Math.PI / 2 + Math.sin(bay * 12.9898 + 1.7) * 0.16;

function materials(studio: THREE.Texture | null): Record<Look, THREE.Material> {
  // 和房間裡的塑膠、金屬同一組設定，顯示卡就能共用已經準備好的著色器。
  const make = (parameters: THREE.MeshStandardMaterialParameters) => {
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, ...(studio ? { envMap: studio, envMapIntensity: 0.9 } : {}), ...parameters });
    patchBakedLight(material, 1, 1);
    return material;
  };
  return {
    solid: make({ roughness: studio ? 0.3 : 0.36 }),
    metal: make({ metalness: 0.85, roughness: 0.3 }),
    glow: new THREE.MeshBasicMaterial({ vertexColors: true }),
    glass: make({ roughness: 0.08, transparent: true, opacity: 0.3, depthWrite: false }),
  };
}

export class ToyCabinet {
  readonly group = new THREE.Group();
  ready = false;
  private figures: Record<string, FigureModel> = {};
  private readonly chunks: Array<{ bay: number; look: Look; index: Uint32Array }> = [];
  private readonly meshes = new Map<Look | 'ghost' | 'label' | 'blob', THREE.Mesh>();
  private readonly looks = materials(null);
  private readonly ghost = this.looks.solid.clone() as THREE.MeshStandardMaterial;
  private handLooks: Record<Look, THREE.Material> | null = null;
  private readonly textures: THREE.Texture[] = [];
  private labels: CanvasRenderingContext2D | null = null;
  private owned = new Set<string>();

  constructor(private readonly bays: Bay[], private readonly lighting: RoomLighting) {
    patchBakedLight(this.ghost, 1, 1);
    this.ghost.color.setScalar(0.03);
    this.ghost.roughness = 0.9;
  }

  async load(): Promise<void> {
    const { figures } = await loadRoomModels(undefined, 'toys');
    this.figures = figures;
    await breathe();
    await this.build();
    await breathe();
    this.buildPlates();
    this.ready = true;
  }

  /** 十八件合成一份頂點，依材質各存一份索引；換收集狀態時只改索引。 */
  private async build(): Promise<void> {
    const list = TOYS.map(({ id }, bay) => ({ bay, figure: this.figures[id] })).filter(({ figure, bay }) => figure && this.bays[bay]);
    const total = list.reduce((sum, { figure }) => sum + figure.parts.reduce((n, part) => n + part.geometry.getAttribute('position').count, 0), 0);
    const position = new Float32Array(total * 3), normal = new Int8Array(total * 4), color = new Uint16Array(total * 4), bake = new Float32Array(total * 4);
    let at = 0;
    for (const { bay, figure } of list) {
      const [x0, y0, z0] = this.bays[bay].center, cos = Math.cos(turnOf(bay)), sin = Math.sin(turnOf(bay));
      for (const { geometry, finish } of figure.parts) {
        const p = geometry.getAttribute('position').array, n = geometry.getAttribute('normal').array, count = geometry.getAttribute('position').count;
        for (let i = 0; i < count; i++) {
          const x = p[i * 3] * SHELF_SIZE, z = p[i * 3 + 2] * SHELF_SIZE, nx = n[i * 4], nz = n[i * 4 + 2], o = at + i;
          position.set([x0 + x * cos + z * sin, y0 + p[i * 3 + 1] * SHELF_SIZE, z0 - x * sin + z * cos], o * 3);
          normal.set([nx * cos + nz * sin, n[i * 4 + 1], -nx * sin + nz * cos], o * 4);
        }
        color.set(geometry.getAttribute('color').array as Uint16Array, at * 4);
        bake.set(geometry.getAttribute('aBake').array as Float32Array, at * 4);
        const from = at;
        this.chunks.push({ bay, look: lookOf(finish), index: Uint32Array.from(geometry.getIndex()!.array, (v) => v + from) });
        at += count;
      }
      if (bay % 2) await breathe();
    }
    const shared = { position: new THREE.BufferAttribute(position, 3), normal: new THREE.BufferAttribute(normal, 4, true), color: new THREE.BufferAttribute(color, 4, true), aBake: new THREE.BufferAttribute(bake, 4) };
    for (const key of [...LOOKS, 'ghost'] as const) {
      const size = this.chunks.reduce((sum, chunk) => sum + (key === 'ghost' ? (chunk.look === 'glass' ? 0 : chunk.index.length) : chunk.look === key ? chunk.index.length : 0), 0);
      if (!size) continue;
      const geometry = new THREE.BufferGeometry();
      for (const [name, attribute] of Object.entries(shared)) geometry.setAttribute(name, attribute);
      geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(size), 1));
      const mesh = new THREE.Mesh(geometry, key === 'ghost' ? this.ghost : this.looks[key]);
      if (key === 'glass') mesh.renderOrder = 1;
      this.meshes.set(key, mesh);
      this.group.add(mesh);
    }
    const { geometry } = this.meshes.get('solid')!;
    this.lighting.register(geometry);
    for (let from = 0; from < total; from += LIGHT_AT_ONCE) { await breathe(); this.lighting.refresh(geometry, from, from + LIGHT_AT_ONCE); }
  }

  /** 每一格前面的名牌，以及腳下淡淡的影子。 */
  private buildPlates(): void {
    const quads = (corners: (bay: Bay) => Vec3[], normal: Vec3) => {
      const n = this.bays.length, position = new Float32Array(n * 12), uv = new Float32Array(n * 8), turned = new Int8Array(n * 16), bake = new Float32Array(n * 16), index: number[] = [];
      this.bays.forEach((bay, i) => {
        corners(bay).forEach((corner, k) => { position.set(corner, (i * 4 + k) * 3); turned.set(normal.map((v) => Math.round(v * 127)), (i * 4 + k) * 4); bake[(i * 4 + k) * 4 + 3] = 1; });
        const u = i % 6 / 6, v = 1 - Math.floor(i / 6) / 3;
        uv.set([u, v - 1 / 3, u + 1 / 6, v - 1 / 3, u + 1 / 6, v, u, v], i * 8);
        index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
      });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(turned, 4, true));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geometry.setAttribute('aBake', new THREE.BufferAttribute(bake, 4));
      geometry.setIndex(index);
      return geometry;
    };
    const texture = (canvas: HTMLCanvasElement) => { const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8; this.textures.push(map); return map; };

    const tilt = THREE.MathUtils.degToRad(this.bays[0].label.tiltDeg), out: Vec3 = [-Math.cos(tilt), Math.sin(tilt), 0], up: Vec3 = [Math.sin(tilt), Math.cos(tilt), 0];
    const [canvas, context] = makeCanvas(6 * 288, 3 * 72, SOLID);
    this.labels = context;
    const plate = new THREE.MeshStandardMaterial({ map: texture(canvas), roughness: 0.6 });
    patchBakedLight(plate, 0.4, 0.95);
    const label = new THREE.Mesh(quads(({ label: { center: [x, y, z], w, h } }) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]): Vec3 => [x + out[0] * 0.0008 + up[0] * b * h / 2, y + out[1] * 0.0008 + up[1] * b * h / 2, z + a * w / 2]), out), plate);
    this.lighting.register(label.geometry);

    const [shade, c] = makeCanvas(384, 192);
    for (let i = 0; i < 18; i++) {
      const x = (i % 6 + 0.5) * 64, y = (Math.floor(i / 6) + 0.5) * 64, glow = c.createRadialGradient(x, y, 6, x, y, 30);
      glow.addColorStop(0, 'rgba(0,0,0,.62)');
      glow.addColorStop(0.55, 'rgba(0,0,0,.3)');
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = glow;
      c.fillRect(x - 32, y - 32, 64, 64);
    }
    const blob = new THREE.Mesh(quads(({ center: [x, y, z] }) => [[1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, b]): Vec3 => [x + a * -0.088, y + 0.0009, z + b * 0.1]), [0, 1, 0]), new THREE.MeshBasicMaterial({ map: texture(shade), transparent: true, depthWrite: false }));
    this.meshes.set('label', label);
    this.meshes.set('blob', blob);
    this.group.add(blob, label);
    this.lighting.refresh(label.geometry);
  }

  /** 換成目前的收集狀態。 */
  arrange(owned: Iterable<string>, away = ''): void {
    this.owned = new Set(owned);
    if (!this.ready) return;
    for (const key of [...LOOKS, 'ghost'] as const) {
      const mesh = this.meshes.get(key);
      if (!mesh) continue;
      const index = mesh.geometry.getIndex()!, array = index.array as Uint32Array;
      let size = 0;
      for (const chunk of this.chunks) {
        const { id, secret } = TOYS[chunk.bay], mine = this.owned.has(id);
        if (key === 'ghost' ? mine || secret || chunk.look === 'glass' : chunk.look !== key || !mine || id === away) continue;
        array.set(chunk.index, size);
        size += chunk.index.length;
      }
      index.needsUpdate = true;
      mesh.geometry.setDrawRange(0, size);
      mesh.visible = size > 0;
    }
    this.writePlates();
  }

  private writePlates(): void {
    const c = this.labels!, w = 288, h = 72;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    TOYS.forEach(({ id, name, secret }, i) => {
      const x = i % 6 * w, y = Math.floor(i / 6) * h, mine = this.owned.has(id);
      c.fillStyle = mine ? '#e9dcc0' : '#4a4038';
      c.fillRect(x, y, w, h);
      c.fillStyle = mine ? '#2b2018' : '#a99c8b';
      const text = mine ? name : secret ? '？？？' : '？';
      c.font = `700 ${mine ? 42 : 46}px ${FONT}`;
      c.fillText(text, x + w / 2, y + h / 2 + 2, w * 0.92);
    });
    this.textures[0].needsUpdate = true;
  }

  /** 視線指到第幾格；沒有就 -1。 */
  aim(ray: THREE.Ray): number {
    let best = -1, nearest = Infinity;
    const box = new THREE.Box3(), at = new THREE.Vector3();
    this.bays.forEach(({ center: [x, y, z] }, i) => {
      box.min.set(x - 0.12, y - 0.035, z - 0.115);
      box.max.set(x + 0.09, y + 0.22, z + 0.115);
      const hit = ray.intersectBox(box, at), d = hit ? hit.distanceTo(ray.origin) : Infinity;
      if (d < nearest) { nearest = d; best = i; }
    });
    return best;
  }

  /** 第幾格的玩具站在哪裡、面向哪邊。 */
  place(bay: number): { center: THREE.Vector3; turn: number } {
    const [x, y, z] = this.bays[bay].center, { size } = this.figures[TOYS[bay].id];
    return { center: new THREE.Vector3(x, y + size[1] * SHELF_SIZE / 2, z), turn: turnOf(bay) };
  }

  /** 組一件拿在手上的。 */
  single(bay: number, studio: THREE.Texture): HeldToy {
    this.handLooks ??= materials(studio);
    return new HeldToy(TOYS[bay].id, this.figures[TOYS[bay].id], this.handLooks);
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const mesh of this.meshes.values()) { this.lighting.release(mesh.geometry); mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }
    for (const material of [this.ghost, ...Object.values(this.looks), ...Object.values(this.handLooks ?? {})]) material.dispose();
    for (const texture of this.textures) texture.dispose();
    for (const figure of Object.values(this.figures)) for (const { geometry } of figure.parts) geometry.dispose();
  }
}

/** 每一件點下去的反應。 */
const TRICKS: Record<string, { text: string; seconds: number }> = {
  toy_luckycat: { text: '揮揮手', seconds: 2.1 }, toy_robot: { text: '上發條', seconds: 2.6 }, toy_chest: { text: '打開', seconds: 0.7 }, toy_coin: { text: '轉一下', seconds: 1.7 }, toy_ufo: { text: '起飛', seconds: 2.2 },
};
const HOP = { text: '戳一下', seconds: 0.75 };

/** 拿在手上的玩具：中心在原點、正面朝 +z；手臂、發條、箱蓋可以動。 */
export class HeldToy {
  readonly group = new THREE.Group();
  readonly size: THREE.Vector3;
  private readonly body = new THREE.Group();
  private readonly joints = new Map<string, { group: THREE.Group; axis: THREE.Vector3; range: [number, number] }>();
  private readonly beam: THREE.Object3D[] = [];
  private readonly shapes: THREE.BufferGeometry[] = [];
  private clock = -1;
  private beat = 0;
  /** 箱蓋開了沒。 */
  private open = false;

  constructor(readonly id: string, model: FigureModel, looks: Record<Look, THREE.Material>) {
    this.size = new THREE.Vector3(...model.size);
    const middle = new THREE.Vector3(...model.min).addScaledVector(this.size, 0.5);
    this.body.position.copy(middle).negate();
    this.group.add(this.body);
    for (const { role, finish, geometry } of model.parts) {
      const light = geometry.getAttribute('aBake').array as Float32Array;
      if (!light[0]) for (let i = 0; i < light.length; i += 4) light.set([0.2, 0.19, 0.175], i);
      const mesh = new THREE.Mesh(refine(geometry), looks[lookOf(finish)]), anchor = model.anchors[role] as Joint | undefined;
      this.shapes.push(mesh.geometry);
      if (role === 'beam') this.beam.push(mesh);
      if (!anchor?.pivot || !anchor.axis) { this.body.add(mesh); continue; }
      let joint = this.joints.get(role);
      if (!joint) {
        joint = { group: new THREE.Group(), axis: new THREE.Vector3(...anchor.axis).normalize(), range: anchor.rangeDeg };
        joint.group.position.set(...anchor.pivot);
        this.joints.set(role, joint);
        this.body.add(joint.group);
      }
      mesh.position.set(-anchor.pivot[0], -anchor.pivot[1], -anchor.pivot[2]);
      joint.group.add(mesh);
    }
    this.addPictures(model.anchors as Record<string, PlaneAnchor | undefined>, Object.fromEntries(model.parts.map(({ role, geometry }) => [role, geometry])));
  }

  /** 小街機和小掌機的螢幕上畫一點東西。 */
  private addPictures({ screen, marquee }: Record<string, PlaneAnchor | undefined>, panels: Record<string, THREE.BufferGeometry | undefined>): void {
    const paint = (anchor: PlaneAnchor | undefined, panel: THREE.BufferGeometry | undefined, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void) => {
      if (!anchor) return;
      const width = 160, height = Math.round(width * anchor.h / anchor.w), [canvas, c] = makeCanvas(width, height);
      draw(c, width, height);
      const map = new THREE.CanvasTexture(canvas);
      map.colorSpace = THREE.SRGBColorSpace;
      map.magFilter = THREE.NearestFilter;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(anchor.w * 0.94, anchor.h * 0.94), new THREE.MeshBasicMaterial({ map }));
      mesh.position.set(...anchor.center);
      mesh.rotation.x = -THREE.MathUtils.degToRad(anchor.tiltDeg ?? 0);
      // 貼在模型那一塊螢幕真正的表面上。
      const out = new THREE.Vector3(0, 0, 1).applyEuler(mesh.rotation), at = new THREE.Vector3(), p = panel?.getAttribute('position');
      let face = 0;
      for (let i = 0; p && i < p.count; i++) face = Math.max(face, at.fromBufferAttribute(p, i).sub(mesh.position).dot(out));
      mesh.position.addScaledVector(out, face + 0.0004);
      this.body.add(mesh);
      this.pictures.push(mesh);
    };
    const pixels = (c: CanvasRenderingContext2D, rows: string[], x: number, y: number, size: number, color: string) => { c.fillStyle = color; rows.forEach((row, j) => [...row].forEach((dot, i) => { if (dot === '#') c.fillRect(x + i * size, y + j * size, size, size); })); };
    const heart = ['.##.##.', '#######', '#######', '.#####.', '..###..', '...#...'], hero = ['.###.', '#####', '#.#.#', '#####', '.#.#.', '##.##'];
    if (this.id === 'toy_cabinet') {
      paint(screen, panels.screen, (c, w, h) => {
        const sky = c.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#1b1450');
        sky.addColorStop(1, '#c2438f');
        c.fillStyle = sky;
        c.fillRect(0, 0, w, h);
        c.fillStyle = '#ffd94a';
        for (let i = 0; i < 14; i++) c.fillRect(i * 47 % w, i * 29 % (h * 0.6), 2, 2);
        c.fillStyle = '#3ad07a';
        c.fillRect(0, h - 20, w, 20);
        c.fillStyle = '#1f7f4b';
        c.fillRect(0, h - 14, w, 14);
        pixels(c, hero, 34, h - 56, 6, '#ffffff');
        pixels(c, heart, 100, h - 70, 5, '#ff4a6a');
      });
      paint(marquee, panels.marquee, (c, w, h) => {
        c.fillStyle = '#2a1a78';
        c.fillRect(0, 0, w, h);
        c.fillStyle = '#ffd94a';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = `900 ${h * 0.62}px ${FONT}`;
        c.fillText('收藏室', w / 2, h / 2 + 2, w * 0.9);
      });
    } else if (this.id === 'toy_handheld') {
      paint(screen, panels.screen, (c, w, h) => { c.fillStyle = '#9fb23c'; c.fillRect(0, 0, w, h); c.fillStyle = '#4d6a22'; c.fillRect(0, h - 18, w, 18); pixels(c, hero, 28, h - 60, 7, '#2f4716'); pixels(c, heart, 92, 34, 6, '#4d6a22'); });
    }
  }
  private readonly pictures: Array<THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>> = [];

  get trick(): string { return this.id === 'toy_chest' && this.open ? '關上' : (TRICKS[this.id] ?? HOP).text; }

  /** 點一下：招手、上發條、打開、旋轉，或是跳一下。 */
  poke(): void {
    if (this.clock >= 0) return;
    this.clock = 0;
    this.beat = -1;
    if (this.id === 'toy_chest') { this.open = !this.open; sfx.flap(); } else if (this.id === 'toy_coin') sfx.coin(); else if (this.id === 'toy_ufo') sfx.reveal(); else if (this.id !== 'toy_robot') sfx.pick();
  }

  private bend(role: string, degrees: number): void {
    const joint = this.joints.get(role);
    joint?.group.quaternion.setFromAxisAngle(joint.axis, THREE.MathUtils.degToRad(degrees));
  }

  /** @returns 還在動 */
  update(dt: number): boolean {
    if (this.clock < 0) return false;
    const { seconds } = TRICKS[this.id] ?? HOP, { group } = this;
    this.clock += dt;
    const t = Math.min(1, this.clock / seconds), fade = Math.sin(t * Math.PI);
    if (this.id === 'toy_luckycat') {
      const [from, to] = this.joints.get('arm')?.range ?? [0, 0];
      this.bend('arm', THREE.MathUtils.lerp(from, to, 0.5 + 0.5 * Math.sin(t * Math.PI * 7 - Math.PI / 2)) * Math.min(1, fade * 2.4));
    } else if (this.id === 'toy_robot') {
      // 前半段轉發條，後半段自己左右搖擺地走。
      const wound = Math.min(1, t / 0.42), beat = Math.floor(wound * 5);
      if (beat !== this.beat && t < 0.42) { this.beat = beat; sfx.ratchet(); }
      this.bend('key', wound < 1 ? wound * 720 : 720 - (t - 0.42) / 0.58 * 720);
      const walk = Math.max(0, (t - 0.42) / 0.58), sway = Math.sin(walk * Math.PI) * Math.sin(walk * Math.PI * 10);
      group.userData.roll = sway * 0.1;
      group.userData.hop = Math.abs(Math.sin(walk * Math.PI * 10)) * Math.sin(walk * Math.PI) * 0.05;
    } else if (this.id === 'toy_chest') {
      const [, wide] = this.joints.get('lid')?.range ?? [0, 0];
      this.bend('lid', wide * (this.open ? ease(t) : 1 - ease(t)));
    } else if (this.id === 'toy_coin') group.userData.turn = (1 - (1 - t) ** 3) * Math.PI * 8;
    else if (this.id === 'toy_ufo') {
      group.userData.hop = fade * 0.16;
      group.userData.roll = Math.sin(t * Math.PI * 6) * fade * 0.07;
      for (const mesh of this.beam) mesh.visible = t >= 1 || Math.sin(t * 60) > -0.4;
    } else {
      group.userData.hop = Math.sin(Math.min(1, t * 1.25) * Math.PI) * 0.12;
      group.userData.squash = Math.sin(Math.max(0, t * 1.25 - 0.8) * Math.PI * 4) * (1 - t) * 0.35;
    }
    if (t >= 1) { this.clock = -1; Object.assign(group.userData, { roll: 0, hop: 0, turn: 0, squash: 0 }); }
    return true;
  }

  /** 零件的形狀和材質由展示櫃保管，這裡只拿掉自己畫的小螢幕。 */
  dispose(): void {
    this.group.removeFromParent();
    for (const shape of this.shapes) shape.dispose();
    for (const { geometry, material } of this.pictures) { geometry.dispose(); material.map?.dispose(); material.dispose(); }
  }
}
