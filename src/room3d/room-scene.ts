/**
 * 把 3D Builds 的模型組成收藏室：配材質、貼海報與螢幕圖片、打光。
 * 這裡不建造任何造型，只有平面圖片和光。
 */
import * as THREE from 'three';
import type { SystemKey } from '../app/types';
import { EMITTERS, type LightCorner, type Mood, RoomLighting } from './lighting';
import { createFinishes } from './materials';
import { displayTexture, Drinks, priceTexture, signTexture, writeDisplay } from './drinks';
import { gachaCard, gachaPrice, gachaSign } from './gacha-art';
import { addHandheldPrints } from './handheld-prints';
import { addFacingUv, addWorldUv, type FacingAnchor, type ModelAnchors, type RoomMesh, type RoomModels, type Vec3 } from './models';
import { CART_MODEL } from './cartridges';
import { MonitorScreen } from './monitor';
import type { OverlayScreen } from './pipeline';
import { roomPrints } from './prints';
import type { QualityProfile } from './quality';
import { FloorReflection } from './reflection';
import { CrtScreen, type LcdLook } from './screen';
import type { Dressing } from './seasons';
import { Skyline } from './skyline';
import type { Surfaces } from './surfaces';
import { changeMarquee, marqueeTexture, POSTER_COUNT, posterTexture } from './textures';

/** 可以點的東西；system 有值時代表那台主機，其餘看 id。 */
export interface Pickable { system: SystemKey | null; id: string; box: THREE.Box3 }

type Mover = 'chair' | 'flap' | 'dial' | 'outlet' | 'pile' | 'hour' | 'minute' | 'second';
const box3 = (min: Vec3, max: Vec3) => new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
/** 主機、電視以外可以互動的東西（公尺）。 */
const PROPS: Array<[string, THREE.Box3]> = [
  ['monitor', box3([-5.52, 0.88, 1.08], [-5.38, 1.29, 1.92])],
  ['pc', box3([-5.75, 0.74, 2.08], [-5.2, 1.26, 2.38])],
  ['chair', box3([-4.8, 0.05, 1.09], [-4.05, 1.3, 1.95])],
  ['vending', box3([4.92, 0, 0.6], [5.72, 1.86, 1.6])],
  ['sofa', box3([-4.0, 0, -0.18], [-1.7, 0.8, 0.8])],
  ['neonA', box3([-4.2, 2.46, -4], [-1.5, 2.84, -3.9])],
  ['neonB', box3([-3.32, 1.9, -4], [-2.38, 2.36, -3.9])],
  ['neonC', box3([5.66, 2.36, -1.72], [5.76, 3.1, -0.38])],
  ['lounge', box3([-3.62, 2.3, -1.16], [-2.08, 2.75, -0.84])],
  ['cabinet', box3([5.38, 0, 2.06], [5.76, 1.06, 3.54])],
  ['board', box3([5.6, 1.18, 2.02], [5.76, 2.5, 3.58])],
];

/** 電視光的基準強度；凍結與即時兩種畫法共用。 */
export const TV_LIGHT = 8;
/** 玩掌機時的閱讀燈。 */
export const LAMP_LIGHT = 2.2;

const LCD: Record<string, LcdLook> = {
  gb: { panel: '#8d9a63', ink: '#1f2a16', back: '#8d9a63' },
  gg: { panel: '#1b2027', ink: '#8fe3ff', back: '#0a1024' },
};

type Facing = 'z' | '-x' | 'x';

function facingOf(geometry: THREE.BufferGeometry): Facing {
  const n = geometry.getAttribute('normal');
  let x = 0, z = 0;
  for (let i = 0; i < n.count; i++) { x += n.getX(i); z += n.getZ(i); }
  // 封閉薄板的法線會互相抵銷，改看哪個方向最薄。
  if (Math.hypot(x, z) < n.count * 0.05) {
    geometry.computeBoundingBox();
    const size = geometry.boundingBox!.getSize(new THREE.Vector3());
    if (size.z <= size.x) return 'z';
    return geometry.boundingBox!.min.x > 0 ? '-x' : 'x';
  }
  return Math.abs(z) >= Math.abs(x) ? 'z' : x < 0 ? '-x' : 'x';
}

function sliceUv(geometry: THREE.BufferGeometry, u0: number, v0: number, du: number, dv: number): void {
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * du, v0 + uv.getY(i) * dv);
}

/** 燈籠紙：正對著看最亮，越靠邊緣越暗，才有圓鼓鼓、燈在裡面的感覺。 */
function glowThrough(material: THREE.MeshBasicMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vOut;\nvarying vec3 vEye;').replace('#include <project_vertex>', '#include <project_vertex>\n\tvOut = normalMatrix * normal;\n\tvEye = - mvPosition.xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vOut;\nvarying vec3 vEye;').replace('#include <opaque_fragment>', `	float facing = abs( dot( normalize( vOut ), normalize( vEye ) ) );
	outgoingLight *= mix( vec3( 0.3, 0.16, 0.2 ), vec3( 1.0, 1.5, 1.6 ), facing * facing );
#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'room3d-lantern';
}

export class RoomScene {
  readonly scene = new THREE.Scene();
  readonly lighting: RoomLighting;
  readonly anchors: Record<string, ModelAnchors>;
  readonly tv: CrtScreen;
  readonly arcade: CrtScreen | null;
  /** 三台街機；第一台是真的可以插卡玩的。 */
  readonly arcades: Array<{ id: string; screen: CrtScreen }> = [];
  /** 掌機自己的液晶螢幕。 */
  readonly handhelds = new Map<string, CrtScreen>();
  readonly screens: CrtScreen[] = [];
  readonly pickables: Pickable[] = [];
  readonly reflection: FloorReflection | null;
  monitor: MonitorScreen | null = null;
  drinks: Drinks | null = null;

  private readonly ladder: THREE.Mesh[] = [];
  private readonly emitters: Array<{ material: THREE.MeshBasicMaterial; role: string; tint: THREE.Color | null }> = [];
  private readonly leds = new Map<string, THREE.MeshBasicMaterial>();
  private readonly textures = new Map<string, THREE.Texture>();
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly blank: THREE.WebGLRenderTarget;
  private environment: THREE.WebGLRenderTarget | THREE.WebGLCubeRenderTarget | null = null;
  readonly skyline: Skyline;
  private studioMap: THREE.WebGLRenderTarget | null = null;
  private readonly movers = new Map<string, THREE.Group>();
  private readonly finishOf: ReturnType<typeof createFinishes>;
  /** 接觸陰影要用夜裡的燈還是白天的天光。 */
  private readonly daylight = { value: 0 };
  /** 節日擺飾；下載好就組起來，掛不掛另外決定。 */
  private festive: { group: THREE.Group; geometries: THREE.BufferGeometry[]; lights: LightCorner[]; items: Pickable[]; on: boolean } | null = null;
  /** 架子空格裡的書和雜物，以那一格的「欄_列」為名。 */
  private readonly fillers = new Map<string, THREE.Mesh>();

  constructor(private readonly renderer: THREE.WebGLRenderer, models: RoomModels, surfaces: Surfaces, private readonly quality: QualityProfile) {
    this.anchors = models.anchors;
    this.lighting = new RoomLighting(quality);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    // 先放一張全黑的反射環境：有沒有環境會產生不同的著色器，這樣取景前後就能共用同一批。
    this.blank = this.pmrem.fromScene(new THREE.Scene(), 0, 0.1, 30, { size: 128 });
    this.scene.environment = this.blank.texture;
    this.scene.background = new THREE.Color('#05040a');
    this.scene.add(this.lighting.group);
    // 手上的東西自己一層（見 pipeline 的 focus），燈光兩層都要照到。
    this.lighting.group.traverse((node) => node.layers.enable(1));

    const finishOf = this.finishOf = createFinishes(surfaces, this.daylight);
    let poster = 0;
    for (const mesh of models.meshes) this.scene.add(this.buildMesh(mesh, finishOf, () => poster++));

    this.skyline = new Skyline(quality.tier !== 'high');
    this.scene.add(this.skyline.group);

    this.tv = this.addScreen(this.anchors.tv);
    this.arcade = this.anchors.arcade?.screen ? this.addScreen(this.anchors.arcade) : null;
    if (this.arcade) this.arcades.push({ id: 'arcade', screen: this.arcade });
    for (const id of ['arcade_b', 'arcade_c']) {
      if (!this.anchors[id]?.screen) continue;
      const screen = this.addScreen(this.anchors[id]);
      this.arcades.push({ id, screen });
      screen.setPower(true, true);
      screen.setOsd('INSERT COIN', id === 'arcade_b' ? '1 PLAYER  /  2 PLAYERS' : 'CREDIT 00');
    }
    this.lighting.aimTv(this.tv.center, this.tv.normal);
    // 掌機放在最後：近看時會疊在電視前面。
    for (const [id, look] of Object.entries(LCD)) {
      if (!this.anchors[id]?.screen) continue;
      this.handhelds.set(id, this.addScreen(this.anchors[id], look));
      const prints = addHandheldPrints(id, this.anchors[id]);
      if (prints) { this.textures.set(`prints:${id}`, prints.material.map!); this.scene.add(prints); }
    }
    this.stockVending(models);
    this.printGacha();
    for (const print of roomPrints(this.anchors, this.lighting, quality.tier !== 'high')) this.scene.add(print);
    ['arcade', 'arcade_b', 'arcade_c'].forEach((id, row) => this.addMarquee(this.anchors[id], row));

    for (const [system, id] of Object.entries(CART_MODEL)) {
      if (system === 'sms') continue;
      for (const key of id === 'arcade' ? ['arcade', 'arcade_b', 'arcade_c'] : [id]) {
        const box = this.anchors[key]?.box;
        if (box) this.pickables.push({ system: system as SystemKey, id: key, box: new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max)).expandByScalar(0.02) });
      }
    }
    for (const [id, box] of PROPS) this.pickables.push({ system: null, id, box });
    const tvBox = this.anchors.tv?.box;
    if (tvBox) this.pickables.push({ system: null, id: 'tv', box: new THREE.Box3(new THREE.Vector3(...tvBox.min), new THREE.Vector3(...tvBox.max)) });

    this.reflection = quality.reflection > 0 ? new FloorReflection(renderer, quality.reflection, 11.5, 8.2) : null;
    if (this.reflection) {
      this.reflection.mesh.position.z = 0.1;
      this.scene.add(this.reflection.mesh);
    }
  }

  /** 所有要疊在成品上的螢幕。 */
  get overlays(): OverlayScreen[] { return this.monitor ? [...this.screens, this.monitor] : this.screens; }

  /** 遊戲要顯示在哪個螢幕：街機在機台、掌機在自己身上，其餘用電視。 */
  screenOf(console: string): CrtScreen {
    return (console === 'arcade' ? this.arcade : this.handhelds.get(console)) ?? this.tv;
  }

  /** 販賣機：招牌、價格條、金額顯示與陳列的飲料。 */
  private stockVending(models: RoomModels): void {
    const anchor = this.anchors.vending as { sign?: FacingAnchor; display?: FacingAnchor; window?: FacingAnchor; rails?: FacingAnchor[]; drinks?: Array<{ kind: string; pos: Vec3 }> } | undefined;
    if (!anchor) return;
    const size = this.quality.textureSize;
    this.hang(anchor.sign, 'vend-sign', 'vend_sign', (ratio) => signTexture(size, ratio));
    this.hang(anchor.display, 'vend-display', 'vend_sign', () => displayTexture());
    const facing = anchor.window?.facing ?? [-1, 0, 0];
    const drinks = this.drinks = new Drinks(models.props, anchor.drinks ?? [], Math.atan2(facing[0], facing[2]), size >= 1024 ? 256 : 160);
    anchor.rails?.forEach((rail, row) => {
      const tags = drinks.tags(rail.center[1]).map(({ z, price }) => ({ at: 0.5 + (z - rail.center[2]) / rail.width, price }));
      this.hang(rail, `vend-price-${row}`, 'vend_price', (ratio) => priceTexture(size, ratio, tags));
    });
    for (const mesh of this.drinks.meshes) this.scene.add(mesh);
  }

  /** 在模型預留的平面上貼一張會發光的圖片。 */
  private hang(plane: FacingAnchor | undefined, key: string, role: string, create: (ratio: number) => THREE.Texture): void {
    if (!plane) return;
    const material = new THREE.MeshBasicMaterial({ map: this.picture(key, () => create(plane.width / plane.height)) });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(plane.width, plane.height), material);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.set(-THREE.MathUtils.degToRad(plane.tiltDeg ?? 0), Math.atan2(plane.facing[0], plane.facing[2]), 0);
    mesh.position.set(...plane.center);
    mesh.updateMatrixWorld();
    mesh.position.addScaledVector(new THREE.Vector3(0, 0, 1).transformDirection(mesh.matrixWorld), 0.0015);
    this.emitters.push({ material, role, tint: null });
    this.scene.add(mesh);
  }

  /** 扭蛋機：招牌、窗子裡的卡片、價格牌，以及可以點的範圍。 */
  private printGacha(): void {
    const anchor = this.anchors.gacha as { sign?: FacingAnchor; card?: FacingAnchor; price?: FacingAnchor; box?: { min: Vec3; max: Vec3 } } | undefined;
    if (!anchor) return;
    const size = Math.min(1024, this.quality.textureSize);
    this.hang(anchor.sign, 'gacha-sign', 'gacha_sign', (ratio) => gachaSign(size, ratio));
    this.hang(anchor.card, 'gacha-card', 'gacha_card', (ratio) => gachaCard(size, ratio));
    this.hang(anchor.price, 'gacha-price', 'gacha_card', (ratio) => gachaPrice(size / 4, ratio));
    if (anchor.box) this.pickables.push({ system: null, id: 'gacha', box: new THREE.Box3().setFromPoints([new THREE.Vector3(...anchor.box.min), new THREE.Vector3(...anchor.box.max)]) });
  }

  private addScreen(anchor: ModelAnchors, lcd: LcdLook | null = null): CrtScreen {
    const screen = new CrtScreen(anchor, lcd);
    this.screens.push(screen);
    this.scene.add(screen.mesh);
    return screen;
  }

  /** 街機燈箱的圖片，貼在模型預留的位置。 */
  private addMarquee(anchor: ModelAnchors | undefined, row: number): void {
    const plane = anchor?.marquee;
    if (!anchor || !plane) return;
    const geometry = new THREE.PlaneGeometry(plane.w, plane.h);
    const material = new THREE.MeshBasicMaterial({ map: this.picture(`marquee:${row}`, () => marqueeTexture(this.quality.textureSize, row)) });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.set(-THREE.MathUtils.degToRad(plane.tiltDeg ?? 0), THREE.MathUtils.degToRad(anchor.rotY ?? 0), 0);
    mesh.position.set(...plane.center);
    mesh.updateMatrixWorld();
    mesh.position.addScaledVector(new THREE.Vector3(0, 0, 1).transformDirection(mesh.matrixWorld), 0.004);
    this.emitters.push({ material, role: 'marquee', tint: null });
    this.scene.add(mesh);
  }

  private picture(key: string, create: () => THREE.Texture): THREE.Texture {
    let texture = this.textures.get(key);
    if (!texture) { texture = create(); this.textures.set(key, texture); }
    return texture;
  }

  private buildMesh(source: RoomMesh, finishOf: ReturnType<typeof createFinishes>, nextPoster: () => number): THREE.Object3D {
    const { geometry, finish } = source;
    const role = source.role ?? '';
    const size = this.quality.textureSize;

    if (finish === 'glass') {
      const material = new THREE.MeshStandardMaterial({ color: '#b9c8e6', roughness: 0.06, metalness: 0.2, transparent: true, opacity: 0.09, depthWrite: false });
      const pane = new THREE.Mesh(geometry, material);
      return role.startsWith('move:') ? this.addMover(role.slice(5), pane) : pane;
    }
    if (/^led/.test(role)) {
      const material = new THREE.MeshBasicMaterial({ color: '#2a0705' });
      this.leds.set(source.owner ?? '', material);
      return new THREE.Mesh(geometry, material);
    }
    if (role === 'screen') {
      this.monitor = new MonitorScreen(geometry);
      return this.monitor.mesh;
    }
    if (/poster|picture/.test(role)) {
      addFacingUv(geometry, facingOf(geometry));
      sliceUv(geometry, nextPoster() % POSTER_COUNT / POSTER_COUNT, 0, 1 / POSTER_COUNT, 1);
      const info = finishOf('plastic').material;
      const material = info.clone();
      material.onBeforeCompile = info.onBeforeCompile;
      material.customProgramCacheKey = info.customProgramCacheKey;
      material.vertexColors = false;
      material.color.set('#ffffff');
      material.map = this.picture('poster', () => posterTexture(size));
      this.lighting.register(geometry);
      return new THREE.Mesh(geometry, material);
    }

    const emitter = EMITTERS[role] ? role : /marquee/.test(role) ? 'marquee' : /^(neon_[abc]|hex|bulb|rgb|shelf_led|media_led|track_lamp)/.exec(role)?.[1] ?? (finish === 'emissive' ? 'led_strip' : '');
    if (emitter) {
      const material = new THREE.MeshBasicMaterial();
      if (emitter === 'marquee') {
        addFacingUv(geometry, facingOf(geometry));
        const row = source.owner === 'arcade_b' ? 1 : source.owner === 'arcade_c' ? 2 : 0;
        material.map = this.picture(`marquee:${row}`, () => marqueeTexture(size, row));
      }
      // 六角燈有兩種顏色，直接沿用模型上的配色。
      const tint = emitter === 'hex' && source.color ? new THREE.Color().setRGB(source.color[0] / 255, source.color[1] / 255, source.color[2] / 255, THREE.SRGBColorSpace) : null;
      if (emitter === 'lantern') glowThrough(material);
      this.emitters.push({ material, role: emitter, tint });
      return new THREE.Mesh(geometry, material);
    }

    const info = finishOf(finish);
    if (info.meters) addWorldUv(geometry, info.meters);
    if (info.ownColor) (geometry.getAttribute('color').array as Uint16Array).fill(65535);
    this.lighting.register(geometry);
    const mesh = new THREE.Mesh(geometry, info.material);
    mesh.receiveShadow = true;
    // 磚牆要擋住窗外的光；地板與天花板不必投影。
    mesh.castShadow = finish !== 'concrete';
    if (role === 'ladder') this.ladder.push(mesh);
    if (role.startsWith('filler_')) this.fillers.set(role.slice(7), mesh);
    return role.startsWith('move:') ? this.addMover(role.slice(5), mesh) : mesh;
  }

  /** 會轉動的零件：以模型標示的軸心為中心。 */
  private addMover(id: string, mesh: THREE.Mesh): THREE.Group {
    const pivot = (this.anchors.moving as unknown as Record<string, { pivot: Vec3 }>)[id].pivot;
    let group = this.movers.get(id);
    if (!group) { group = new THREE.Group(); group.position.set(...pivot); this.movers.set(id, group); }
    mesh.position.set(-pivot[0], -pivot[1], -pivot[2]);
    group.add(mesh);
    return group;
  }

  mover(id: Mover): THREE.Group | null { return this.movers.get(id) ?? null; }

  /** 節日擺飾的模型到了：配好材質先收著。 */
  dress(models: RoomModels, { lights, boxes, prints }: Dressing): THREE.Group {
    const group = new THREE.Group(), geometries: THREE.BufferGeometry[] = [];
    for (const mesh of models.meshes) group.add(this.buildMesh(mesh, this.finishOf, () => 0));
    if (prints) group.add(prints(this.lighting));
    group.traverse((node) => { if (node instanceof THREE.Mesh && node.geometry.getAttribute('aBake')) geometries.push(node.geometry); });
    for (const geometry of geometries) this.lighting.release(geometry);
    this.festive = { group, geometries, lights, on: false, items: boxes.map(([min, max]) => ({ system: null, id: 'festive', box: box3(min, max) })) };
    return group;
  }

  /** 掛上或收起節日擺飾。之後要再 setMood 一次，光才會跟著變。@returns 有沒有改變 */
  decorate(on: boolean): boolean {
    const { festive } = this;
    if (!festive || festive.on === on) return false;
    festive.on = on;
    if (on) this.scene.add(festive.group); else this.scene.remove(festive.group);
    for (const geometry of festive.geometries) if (on) this.lighting.register(geometry); else this.lighting.release(geometry);
    this.lighting.decorate(on ? festive.lights : []);
    if (on) this.pickables.push(...festive.items); else for (const item of festive.items) this.pickables.splice(this.pickables.indexOf(item), 1);
    return true;
  }

  /** 節日擺飾下載好了沒有。 */
  get dressed(): boolean { return this.festive !== null; }

  /** 第幾台街機的燈箱換成這個名字。 */
  setMarquee(row: number, text: string, accent: string): void {
    const texture = this.textures.get(`marquee:${row}`);
    if (texture) changeMarquee(texture, text, accent);
  }

  /** 把畫好的圖案先送進顯示卡，走到那裡時才不會頓一下。 */
  preload(): void { for (const texture of this.textures.values()) this.renderer.initTexture(texture); }

  /** 架子上哪幾格有卡帶：放了卡帶的那一格就把書和雜物收走。 */
  clearShelf(taken: (column: number, row: number) => boolean): void {
    for (const [cell, mesh] of this.fillers) { const [column, row] = cell.split('_').map(Number); mesh.visible = !taken(column, row); }
  }

  /** 販賣機投幣口旁的金額。 */
  setVendingDisplay(text: string): void {
    const texture = this.textures.get('vend-display');
    if (texture) writeDisplay(texture, text);
  }

  setMood(mood: Mood): void {
    this.lighting.apply(mood);
    this.daylight.value = { day: 1, dusk: 0.5, night: 0 }[mood.sky];
    for (const { material, role, tint } of this.emitters) {
      const emitter = EMITTERS[role] ?? EMITTERS.led_strip;
      material.color.set(role === 'rgb' ? mood.deskTint ?? emitter.color : tint ?? emitter.color).multiplyScalar(Math.max(0.05, emitter.intensity * mood.groups[emitter.group]));
    }
    this.skyline.show(mood.sky, mood.groups.window);
    this.drinks?.setGlow(mood.groups.vending);
    for (const screen of this.handhelds.values()) screen.setAmbient(Math.min(1, 0.22 + mood.ambient * 0.35));
    this.renderer.shadowMap.needsUpdate = true;

    // 反射環境直接取自房間本身，金屬和塑膠上看得到真正的霓虹。
    this.scene.environment = this.blank.texture;
    if (this.reflection) this.reflection.mesh.visible = false;
    for (const screen of this.overlays) screen.setMode('live');
    const next = this.pmrem.fromScene(this.scene, 0.03, 0.1, 30, { size: 128, position: new THREE.Vector3(-0.9, 1.5, 0.4) });
    if (this.reflection) this.reflection.mesh.visible = true;
    this.environment?.dispose();
    this.environment = next;
    this.scene.environment = next.texture;
    this.scene.environmentIntensity = mood.environment * 1.6;
  }

  /** 拿在手上端詳時的攝影棚光：左上一片大柔光、右後方一道窄的冷光。只給手上的東西反射，房間不受影響。 */
  studio(): THREE.Texture {
    if (!this.studioMap) {
      const set = new THREE.Scene(), panels: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[] = [];
      const panel = (w: number, h: number, at: Vec3, color: string, power: number) => {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }));
        mesh.position.set(...at);
        mesh.lookAt(0, 0, 0);
        set.add(mesh);
        panels.push(mesh);
      };
      set.background = new THREE.Color(0.1, 0.09, 0.13);
      panel(5, 3.4, [-3.2, 3.6, 3.4], '#ffe9cf', 7.5);
      panel(1.1, 5, [4.6, 0.6, -0.4], '#8fb4ff', 9);
      panel(6, 1.2, [0, -3.6, 1.5], '#c8587e', 0.9);
      this.studioMap = this.pmrem.fromScene(set, 0.02, 0.1, 30, { size: 128 });
      for (const { geometry, material } of panels) { geometry.dispose(); material.dispose(); }
    }
    return this.studioMap.texture;
  }

  /** 梯子沿著滑軌左右移動（公尺，相對於原位）。 */
  get ladderX(): number { return this.ladder[0]?.position.x ?? 0; }
  set ladderX(x: number) {
    for (const mesh of this.ladder) mesh.position.x = x;
    this.renderer.shadowMap.needsUpdate = true;
  }

  setLed(id: string, on: boolean): void {
    // 掌機會貼近看，電源燈太亮會把旁邊的畫面染紅。
    this.leds.get(id)?.color.set(on ? '#ff2a18' : '#2a0705').multiplyScalar(!on ? 1 : this.handhelds.has(id) ? 2.2 : 6);
  }

  dispose(): void {
    const materials = new Set<THREE.Material>();
    this.scene.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      node.geometry.dispose();
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) materials.add(material);
    });
    for (const material of materials) {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose();
      material.dispose();
    }
    for (const texture of this.textures.values()) texture.dispose();
    for (const screen of this.screens) screen.dispose();
    this.skyline.dispose();
    this.studioMap?.dispose();
    this.drinks?.dispose();
    this.monitor?.dispose();
    this.reflection?.dispose();
    this.environment?.dispose();
    this.blank.dispose();
    this.pmrem.dispose();
  }
}
