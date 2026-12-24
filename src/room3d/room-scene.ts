/**
 * 把 3D Builds 的模型組成收藏室：配材質、貼海報與螢幕圖片、打光。
 * 這裡不建造任何造型，只有平面圖片（窗外夜景）和光。
 */
import * as THREE from 'three';
import type { SystemKey } from '../app/types';
import { EMITTERS, type Mood, RoomLighting } from './lighting';
import { createFinishes } from './materials';
import { displayTexture, Drinks, priceTexture, signTexture, writeDisplay } from './drinks';
import { gachaCard, gachaPrice, gachaSign } from './gacha-art';
import { addHandheldPrints } from './handheld-prints';
import { addFacingUv, addWorldUv, type FacingAnchor, type ModelAnchors, type RoomMesh, type RoomModels, type Vec3 } from './models';
import { CART_MODEL } from './cartridges';
import { MonitorScreen } from './monitor';
import type { OverlayScreen } from './pipeline';
import type { QualityProfile } from './quality';
import { FloorReflection } from './reflection';
import { CrtScreen, type LcdLook } from './screen';
import { cityTexture, MARQUEE_COUNT, marqueeTexture, POSTER_COUNT, posterTexture } from './textures';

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

export class RoomScene {
  readonly scene = new THREE.Scene();
  readonly lighting: RoomLighting;
  readonly anchors: Record<string, ModelAnchors>;
  readonly tv: CrtScreen;
  readonly arcade: CrtScreen | null;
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
  private readonly city = new THREE.MeshBasicMaterial();
  private readonly movers = new Map<string, THREE.Group>();

  constructor(private readonly renderer: THREE.WebGLRenderer, models: RoomModels, private readonly quality: QualityProfile) {
    this.anchors = models.anchors;
    this.lighting = new RoomLighting(quality);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    // 先放一張全黑的反射環境：有沒有環境會產生不同的著色器，這樣取景前後就能共用同一批。
    this.blank = this.pmrem.fromScene(new THREE.Scene(), 0, 0.1, 30, { size: 128 });
    this.scene.environment = this.blank.texture;
    this.scene.background = new THREE.Color('#05040a');
    this.scene.add(this.lighting.group);

    const finishOf = createFinishes(quality);
    let poster = 0;
    for (const mesh of models.meshes) this.scene.add(this.buildMesh(mesh, finishOf, () => poster++));

    const skyline = new THREE.Mesh(new THREE.PlaneGeometry(19, 9.5), this.city);
    skyline.position.set(-10.5, 2.4, 0.2);
    skyline.rotation.y = Math.PI / 2;
    this.scene.add(skyline);

    this.tv = this.addScreen(this.anchors.tv);
    this.arcade = this.anchors.arcade?.screen ? this.addScreen(this.anchors.arcade) : null;
    for (const id of ['arcade_b', 'arcade_c']) {
      if (!this.anchors[id]?.screen) continue;
      const screen = this.addScreen(this.anchors[id]);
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
    anchor.rails?.forEach((rail) => this.hang(rail, 'vend-price', 'vend_price', (ratio) => priceTexture(size, ratio)));
    const facing = anchor.window?.facing ?? [-1, 0, 0];
    this.drinks = new Drinks(models.props, anchor.drinks ?? [], Math.atan2(facing[0], facing[2]), size >= 1024 ? 256 : 160);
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
    sliceUv(geometry, 0, 1 - (row + 1) / MARQUEE_COUNT, 1, 1 / MARQUEE_COUNT);
    const material = new THREE.MeshBasicMaterial({ map: this.picture('marquee', () => marqueeTexture(this.quality.textureSize)) });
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
        sliceUv(geometry, 0, 1 - (row + 1) / MARQUEE_COUNT, 1, 1 / MARQUEE_COUNT);
        material.map = this.picture('marquee', () => marqueeTexture(size));
      }
      // 六角燈有兩種顏色，直接沿用模型上的配色。
      const tint = emitter === 'hex' && source.color ? new THREE.Color().setRGB(source.color[0] / 255, source.color[1] / 255, source.color[2] / 255, THREE.SRGBColorSpace) : null;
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

  /** 販賣機投幣口旁的金額。 */
  setVendingDisplay(text: string): void {
    const texture = this.textures.get('vend-display');
    if (texture) writeDisplay(texture, text);
  }

  setMood(mood: Mood): void {
    this.lighting.apply(mood);
    for (const { material, role, tint } of this.emitters) {
      const emitter = EMITTERS[role] ?? EMITTERS.led_strip;
      material.color.set(role === 'rgb' ? mood.deskTint ?? emitter.color : tint ?? emitter.color).multiplyScalar(Math.max(0.05, emitter.intensity * mood.groups[emitter.group]));
    }
    const size = this.quality.textureSize;
    this.city.map = this.picture(`city-${mood.sky}`, () => cityTexture(size, mood.sky));
    this.city.color.setScalar({ day: 1.9, dusk: 1.15, night: 0.35 + 1.25 * mood.groups.window }[mood.sky]);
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
    this.drinks?.dispose();
    this.monitor?.dispose();
    this.reflection?.dispose();
    this.environment?.dispose();
    this.blank.dispose();
    this.pmrem.dispose();
  }
}
