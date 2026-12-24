/**
 * 收藏室的貓：一隻蜷著睡覺的橘虎斑。身體是 3D Builds 雕出來的一整張皮，這裡負責毛、呼吸、抖耳朵、甩尾巴尖與換地方。
 * 牠只在沒有人看著的時候換位置：玩完一場遊戲回來，或轉頭看別的地方一陣子，牠可能就睡到別處去了。
 */
import * as THREE from 'three';
import { catFace } from './cat-face';
import { COAT, FACE, STRIPES } from './cat-look';
import { furMaterial, type FurUniforms } from './fur';
import type { RoomLighting } from './lighting';
import { patchBakedLight } from './materials';
import type { FigureModel, Vec3 } from './models';
import type { QualityTier } from './quality';
import { sfx } from './sfx';
import { makeCanvas } from './textures';

export interface Perch { id: string; at: Vec3; /** 面向哪裡（度）；0 是面向房間這一側。 */ turn: number; /** 手機橫放時會被下排的主機列蓋住。 */ low?: boolean }

/** 牠喜歡睡的地方；每一處都放得下整隻貓。第一個是一進門就看得到的老位置。 */
export const PERCHES: Perch[] = [
  { id: 'rug', at: [-1.44, 0.013, -1.3], turn: 18, low: true },
  { id: 'sofa', at: [-2.14, 0.462, 0.1], turn: 160, low: true },
  { id: 'media', at: [-1.87, 0.64, -3.68], turn: 6 },
  { id: 'arcade', at: [5.33, 1.732, -1.05], turn: -72 },
];
/** 至少離開視線這麼多秒，才會換地方。 */
const AWAY = 25;
/** 毛最多疊幾層；離得越遠用得越少。 */
const SHELLS: Record<QualityTier, number> = { high: 32, medium: 18, low: 12 };
const STEPS = [8, 12, 18, 24, 32];
/** 身上的毛大約多長（公尺），用來估計一根毛在畫面上有幾個像素。 */
const HAIR = 0.013;

interface Host {
  scene: THREE.Scene;
  lighting: RoomLighting;
  camera: THREE.PerspectiveCamera;
  tween(seconds: number, step: (t: number) => void): Promise<void>;
  moved(): void;
}

interface Anchors {
  /** 頭的位置與三個軸：往左耳、往後腦、往頭頂。 */
  head: { at: Vec3; x: Vec3; y: Vec3; z: Vec3 };
  neck: Vec3; ears: { l: Vec3; r: Vec3 }; tail: { pivot: Vec3; tip: Vec3 }; chest: Vec3;
}

const { clamp, smoothstep } = THREE.MathUtils;
const vec = (p: Vec3) => new THREE.Vector3(...p);
const UP = new THREE.Vector3(0, 1, 0);
const shift = new THREE.Matrix4();
/** 把矩陣設成「繞著某一點轉」。 */
function turnAbout(m: THREE.Matrix4, pivot: THREE.Vector3, axis: THREE.Vector3, angle: number): THREE.Matrix4 {
  const moved = pivot.clone().applyMatrix4(m.makeRotationAxis(axis, angle));
  return m.setPosition(pivot.x - moved.x, pivot.y - moved.y, pivot.z - moved.z);
}

export class RoomCat {
  /** 點得到的範圍，跟著牠走。 */
  readonly box = new THREE.Box3();
  perch: Perch;
  private readonly root = new THREE.Group();
  private readonly size: Vec3;
  private readonly fur: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardMaterial>;
  private readonly uniforms: FurUniforms;
  private readonly whiskers: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  private readonly marker: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly shade: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly lit: Array<{ geometry: THREE.BufferGeometry; open: Float32Array }> = [];
  private readonly joints: { neck: THREE.Vector3; nod: THREE.Vector3; roll: THREE.Vector3; ears: THREE.Vector3[]; tail: THREE.Vector3; chest: THREE.Vector3 };
  private away = 0;
  private short = false;
  private visible = false;
  private time = 0;
  private nextTwitch = 3;
  private twitch = { at: 9, left: true };
  private nextFlick = 6;
  private flick = 9;
  /** 被摸了之後還有幾秒是開心的；cuddle 是頭實際抬起的程度，會慢慢跟上。 */
  private happy = 0;
  private cuddle = 0;
  private pets: number[] = [];

  static create(host: Host, figures: Record<string, FigureModel>): RoomCat | null {
    return figures.cat_curl ? new RoomCat(host, figures.cat_curl) : null;
  }

  private constructor(private readonly host: Host, model: FigureModel) {
    const a = model.anchors as unknown as Anchors, { tier, samples } = host.lighting.quality;
    const skin = model.parts.find((part) => part.finish === 'fur')!;
    this.size = model.size;
    this.perch = PERCHES[0];
    const axis = { x: vec(a.head.x).normalize(), y: vec(a.head.y).normalize(), z: vec(a.head.z).normalize() };
    this.joints = { neck: vec(a.neck), nod: axis.x, roll: axis.y, ears: [vec(a.ears.l), vec(a.ears.r)], tail: vec(a.tail.pivot), chest: vec(a.chest) };

    const { material, uniforms } = furMaterial({ coat: COAT, face: catFace(tier === 'high' ? 1024 : 512, FACE), stripes: STRIPES, samples });
    this.uniforms = uniforms;
    uniforms.uHead.value.makeBasis(axis.x, axis.y, axis.z).setPosition(vec(a.head.at)).invert();
    uniforms.uChest.value.copy(this.joints.chest);
    const shells = new THREE.InstancedBufferGeometry();
    for (const [name, attribute] of Object.entries(skin.geometry.attributes)) shells.setAttribute(name, attribute);
    shells.setIndex(skin.geometry.index);
    skin.geometry.computeBoundingSphere();
    shells.boundingSphere = skin.geometry.boundingSphere!.clone();
    shells.boundingSphere.radius += 0.025;
    this.fur = new THREE.Mesh(shells, material);
    this.fur.receiveShadow = true;
    this.fur.renderOrder = 2;
    const near = skin.geometry.index, far = skin.far ?? near, view = new THREE.Vector4(), at = new THREE.Vector3();
    this.fur.onBeforeRender = (renderer, _scene, camera) => {
      renderer.getCurrentViewport(view);
      const distance = Math.max(0.05, at.copy(shells.boundingSphere!.center).applyMatrix4(this.fur.matrixWorld).distanceTo(camera.getWorldPosition(new THREE.Vector3())));
      const hair = HAIR * view.w * camera.projectionMatrix.elements[5] / (2 * distance), mirrored = camera !== host.camera;
      const count = mirrored ? STEPS[0] : Math.min(SHELLS[tier], STEPS.find((step) => step >= hair * 1.15) ?? STEPS[STEPS.length - 1]);
      shells.setIndex(mirrored || hair < 3.4 ? far : near);
      if (!mirrored && this.whiskers) this.whiskers.userData.hair = hair;
      shells.instanceCount = uniforms.uShells.value = count;
    };

    // 不畫顏色的一層皮：影子由它投射；同時把畫面的 alpha 填滿，映像管才知道牠擋在前面。
    this.marker = new THREE.Mesh(skin.geometry, new THREE.MeshBasicMaterial({
      depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor,
    }));
    this.marker.castShadow = true;
    this.marker.renderOrder = 1;

    const whiskers = model.parts.find((part) => part !== skin);
    if (whiskers) {
      const hairs = new THREE.MeshStandardMaterial({ color: '#efe6d8', roughness: 0.6, transparent: true, depthWrite: false });
      patchBakedLight(hairs, 0.3, 0.9);
      this.whiskers = new THREE.Mesh(whiskers.geometry, hairs);
      this.whiskers.matrixAutoUpdate = false;
      this.root.add(this.whiskers);
    }
    for (const { geometry } of model.parts) {
      const bake = geometry.getAttribute('aBake');
      this.lit.push({ geometry, open: Float32Array.from({ length: bake.count }, (_, i) => bake.getW(i)) });
    }

    // 身體底下的接觸陰影：一張柔邊的圖片。
    const [canvas, c] = makeCanvas(64, 64), soft = c.createRadialGradient(32, 32, 8, 32, 32, 32);
    soft.addColorStop(0, 'rgba(0,0,0,.7)'); soft.addColorStop(0.62, 'rgba(0,0,0,.46)'); soft.addColorStop(0.82, 'rgba(0,0,0,.14)'); soft.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = soft;
    c.fillRect(0, 0, 64, 64);
    this.shade = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false }));
    this.shade.position.set(model.min[0] + model.size[0] / 2, 0.0025, model.min[2] + model.size[2] / 2);
    this.shade.scale.set(model.size[0] + 0.05, 1, model.size[2] + 0.05);

    this.root.add(this.marker, this.fur, this.shade);
    host.scene.add(this.root);
    this.settle(PERCHES[0]);
  }

  /** 換燈光後，依現在的位置重新計算霓虹與燈泡照在身上的光。 */
  relight(): void {
    this.root.updateMatrixWorld(true);
    const world = this.root.matrixWorld, p = new THREE.Vector3(), n = new THREE.Vector3(), light = new THREE.Color();
    // 落在背上的光有一部分會在毛裡散開，背光的臉才不會是一團黑。
    const back = this.root.localToWorld(new THREE.Vector3(this.shade.position.x, this.size[1], this.shade.position.z)), glow = this.host.lighting.sample(back.x, back.y, back.z, 0, 1, 0, new THREE.Color()).multiplyScalar(0.3);
    // 睡在暗處時臉也要看得出來：不足的部分補一點柔光，越暗的情境補得越少。
    const face = this.root.localToWorld(new THREE.Vector3(this.shade.position.x, this.size[1] / 2, this.size[2] / 2)), front = new THREE.Vector3(0, 0.3, 0.95).transformDirection(world);
    const seen = this.host.lighting.sample(face.x, face.y, face.z, front.x, front.y, front.z, light), fill = Math.max(0, 0.3 * this.host.lighting.mood.environment - (seen.r * 0.3 + seen.g * 0.59 + seen.b * 0.11));
    glow.r += fill; glow.g += fill * 0.9; glow.b += fill * 0.8;
    for (const { geometry, open } of this.lit) {
      const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal'), bake = geometry.getAttribute('aBake') as THREE.BufferAttribute;
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i).applyMatrix4(world);
        n.fromBufferAttribute(normal, i).transformDirection(world);
        this.host.lighting.sample(p.x, p.y, p.z, n.x, n.y, n.z, light);
        const block = 0.25 + 0.75 * open[i];
        bake.setXYZW(i, light.r * block + glow.r * open[i], light.g * block + glow.g * open[i], light.b * block + glow.b * open[i], open[i]);
      }
      bake.needsUpdate = true;
    }
  }

  /** 睡到這個地方去。 */
  settle(perch: Perch): void {
    this.perch = perch;
    this.root.position.set(...perch.at);
    this.root.rotation.y = THREE.MathUtils.degToRad(perch.turn);
    this.away = this.happy = this.cuddle = 0;
    this.pose(0);
    this.relight();
    const middle = this.root.localToWorld(new THREE.Vector3(this.shade.position.x, this.size[1] / 2, this.shade.position.z));
    this.box.setFromCenterAndSize(middle, new THREE.Vector3(this.size[0] + 0.03, this.size[1] + 0.04, this.size[2] + 0.03));
    this.host.moved();
  }

  /** 畫面很矮的時候（手機橫放），低的地方會被下排的主機列蓋住，牠就只睡高的地方。 */
  fit(short: boolean): void {
    this.short = short;
    if (short && this.perch.low) this.settle(PERCHES.find((perch) => !perch.low)!);
  }

  /** 沒人看著的時候換個地方。random 可以指定，方便測試。 */
  wander(random: () => number = Math.random): void {
    const next = PERCHES.filter((perch) => perch.id !== this.perch.id && !(this.short && perch.low));
    this.settle(next[Math.min(next.length - 1, Math.floor(random() * next.length))]);
  }

  /** 摸摸牠。@returns 牠的反應，顯示在標籤上。 */
  pet(): string {
    this.pets = [...this.pets.filter((at) => this.time - at < 6), this.time];
    this.happy = 2.6;
    this.twitch = { at: 0, left: !this.twitch.left };
    if (this.pets.length < 3) { sfx.purr(); return this.pets.length > 1 ? '蹭蹭……呼嚕' : '呼嚕呼嚕……'; }
    this.pets = [];
    this.flick = 0;
    sfx.meow(0.92 + Math.random() * 0.16);
    return '喵嗚……（再睡一下）';
  }

  /**
   * @param watching 房間的畫面正在顯示（不是在玩遊戲）。
   * @returns 牠在畫面裡、而且正在動。
   */
  update(dt: number, watching: boolean): boolean {
    this.time += dt;
    this.visible = watching && this.inView();
    if (!this.visible) {
      // 沒有被看著的時間夠久，就去別的地方。
      this.away += dt;
      if (this.away > AWAY) this.wander();
      return false;
    }
    this.away = 0;
    this.pose(dt);
    return true;
  }

  private inView(): boolean {
    const p = this.box.getCenter(new THREE.Vector3()).project(this.host.camera);
    return p.z < 1 && Math.abs(p.x) < 1.15 && Math.abs(p.y) < 1.15;
  }

  private pose(dt: number): void {
    const { time, joints, uniforms } = this, bones = uniforms.uBones.value, breath = Math.sin(time / 3.9 * Math.PI * 2);
    uniforms.uBreath.value = 0.0016 + breath * 0.0028;

    // 耳朵偶爾抖一下；尾巴尖更久才甩一次。
    if (time > this.nextTwitch) { this.nextTwitch = time + 4 + Math.random() * 7; this.twitch = { at: 0, left: Math.random() < 0.5 }; }
    if (time > this.nextFlick) { this.nextFlick = time + 7 + Math.random() * 10; this.flick = 0; }
    this.twitch.at += dt;
    this.flick += dt;
    const quick = this.twitch.at < 0.42 ? Math.sin(this.twitch.at / 0.42 * Math.PI * 3) * (1 - this.twitch.at / 0.42) : 0;
    joints.ears.forEach((ear, i) => { turnAbout(bones[i], ear, joints.roll, (i === 0) === this.twitch.left ? quick * (i ? -0.2 : 0.2) : 0); });
    const wave = this.flick < 1.5 ? Math.sin(this.flick / 1.5 * Math.PI * 2) * Math.sin(this.flick / 1.5 * Math.PI) : 0;
    turnAbout(bones[3], joints.tail, UP, wave * 0.13);

    // 被摸的時候把頭湊上來蹭一蹭。
    this.happy = Math.max(0, this.happy - dt);
    this.cuddle += (Math.min(1, this.happy) - this.cuddle) * (1 - Math.exp(-dt * 5));
    const head = turnAbout(bones[2], joints.neck, joints.nod, this.cuddle * -0.07 + breath * 0.004);
    head.multiply(turnAbout(shift, joints.neck, joints.roll, Math.sin(time * 3.6) * this.cuddle * 0.055));
    if (this.whiskers) {
      this.whiskers.matrix.copy(head);
      this.whiskers.matrixWorldNeedsUpdate = true;
      const hair = (this.whiskers.userData.hair as number | undefined) ?? 0;
      // 遠看時鬍鬚比一個像素還細，會閃；沒有反鋸齒的裝置要更近才畫。
      const shown = this.uniforms.uHard.value > 0.5 ? smoothstep(hair, 14, 30) * 0.8 : smoothstep(hair, 7, 18);
      this.whiskers.material.opacity = clamp(shown, 0, 1);
      this.whiskers.visible = shown > 0.02;
    }
  }

  dispose(): void {
    this.uniforms.uFace.value.dispose();
    for (const mesh of [this.fur, this.marker, this.whiskers, this.shade]) { mesh?.material.dispose(); mesh?.geometry.dispose(); }
    this.shade.material.map?.dispose();
  }
}
