/**
 * 卡帶扭蛋機：投幣、轉旋鈕、掉出一顆蛋，打開來是架上的某一片卡帶。
 * 機台、旋鈕、取物門與蛋殼都是 3D Builds 的零件，這裡只負責動作與聲音。
 */
import * as THREE from 'three';
import { patchBakedLight } from './materials';
import type { FacingAnchor, FigureModel, Vec3 } from './models';
import { thump } from './room-pad';
import type { RoomScene } from './room-scene';
import { sfx } from './sfx';

const SHELLS = ['#f5b81c', '#2b7fd4', '#2fae6a', '#e2467c', '#e8622a'];
const SPARKS = 46;
const ease = (t: number) => t * t * (3 - 2 * t);
const easeOut = (t: number) => 1 - (1 - t) ** 3;

interface Anchors { outlet: { rest: Vec3 }; window: FacingAnchor }
interface Host {
  room: RoomScene;
  camera: THREE.PerspectiveCamera;
  tween(seconds: number, step: (t: number) => void): Promise<void>;
  moved(): void;
}

export class GachaMachine {
  busy = false;
  private readonly capsule = new THREE.Group();
  private readonly lower = new THREE.Group();
  private readonly upper = new THREE.Group();
  private readonly shell: THREE.MeshStandardMaterial;
  private readonly glass: THREE.MeshStandardMaterial;
  private readonly sparks: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly speed = new Float32Array(SPARKS * 3);
  private life = 0;
  private readonly rest: THREE.Vector3;
  private readonly middle: number;

  /** 沒有扭蛋機的模型檔就不出現。 */
  static create(host: Host, figures: Record<string, FigureModel>): GachaMachine | null {
    const anchors = host.room.anchors.gacha as unknown as Anchors | undefined;
    return anchors?.outlet && figures.capsule ? new GachaMachine(host, figures.capsule, anchors) : null;
  }

  private constructor(private readonly host: Host, model: FigureModel, anchors: Anchors) {
    this.rest = new THREE.Vector3(...anchors.outlet.rest);
    this.middle = model.size[1] / 2;
    this.shell = new THREE.MeshStandardMaterial({ roughness: 0.28 });
    this.glass = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.12, transparent: true, opacity: 0.42, side: THREE.DoubleSide });
    for (const material of [this.shell, this.glass]) patchBakedLight(material, 0.6, 0.9);
    for (const { role, geometry } of model.parts) {
      // 顏色由每一顆蛋自己決定；烘焙光給固定亮度，拿到眼前才看得清楚。
      const light = geometry.getAttribute('aBake').array as Float32Array;
      for (let i = 0; i < light.length; i += 4) light.set([0.7, 0.68, 0.64], i);
      geometry.translate(0, -this.middle - model.min[1], 0);
      const top = role === 'capsule_upper';
      const mesh = new THREE.Mesh(geometry, top ? this.glass : this.shell);
      mesh.castShadow = !top;
      (top ? this.upper : this.lower).add(mesh);
    }
    this.capsule.add(this.lower, this.upper);
    this.capsule.visible = false;
    const geometry = new THREE.BufferGeometry();
    const color = new Float32Array(SPARKS * 3), tint = new THREE.Color();
    for (let i = 0; i < SPARKS; i++) tint.set(SHELLS[i % SHELLS.length]).multiplyScalar(1.6).toArray(color, i * 3);
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPARKS * 3), 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
    this.sparks = new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.011, vertexColors: true, transparent: true, opacity: 0, depthWrite: false }));
    this.sparks.frustumCulled = false;
    host.room.scene.add(this.capsule, this.sparks);
  }

  /** 投幣到蛋打開；打開的那一刻呼叫 open，讓卡帶從裡面出來。 */
  async turn(open: (at: THREE.Vector3) => void): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const { host: { room, camera, tween, moved }, capsule, rest } = this;
    const dial = room.mover('dial'), door = room.mover('outlet'), pile = room.mover('pile');
    this.shell.color.set(SHELLS[Math.floor(Math.random() * SHELLS.length)]);
    sfx.coin();
    await tween(0.45, () => undefined);
    // 旋鈕分四格喀啦喀啦轉一圈，裡面的蛋跟著晃。
    let notch = -1;
    await tween(1.25, (t) => {
      const step = t * 4, at = Math.floor(step), inside = step - at;
      if (at !== notch && at < 4) { notch = at; sfx.ratchet(); thump(9); }
      if (dial) dial.rotation.z = -(at + ease(Math.min(1, inside * 1.7))) * Math.PI / 2;
      if (pile) pile.position.set(Math.sin(t * 71) * 0.0009, Math.abs(Math.sin(t * 53)) * 0.0012, 0).multiplyScalar(t < 1 ? 1 : 0);
    });
    if (dial) dial.rotation.z = 0;

    // 掉進取物口：彈兩下停住。
    this.lower.position.set(0, 0, 0);
    this.upper.position.set(0, 0, 0);
    this.upper.rotation.set(0, 0, 0);
    this.lower.visible = this.upper.visible = capsule.visible = true;
    capsule.scale.setScalar(1);
    const floor = rest.y + this.middle;
    await tween(0.24, (t) => { capsule.position.set(rest.x + 0.05 * (1 - t), floor + 0.13 * (1 - t * t), rest.z - 0.03); capsule.rotation.set(2.6 * t, 0.3, -0.5); });
    sfx.capsule();
    thump(30);
    await tween(0.34, (t) => {
      capsule.position.set(rest.x, floor + Math.abs(Math.sin(t * Math.PI * 2)) * 0.022 * (1 - t), rest.z - 0.03 + 0.03 * ease(t));
      capsule.rotation.set(2.6 + 0.5 * easeOut(t), 0.3, -0.5 + 0.3 * t);
    });
    moved();

    // 推開門，拿到眼前。
    sfx.flap();
    await tween(0.22, (t) => { if (door) door.rotation.x = -1.25 * ease(t); });
    const from = capsule.position.clone(), out = from.clone().add(new THREE.Vector3(0, 0.02, 0.16)), turn = capsule.quaternion.clone();
    const hold = this.hold(camera), facing = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, camera.rotation.y, 0));
    sfx.pick();
    await tween(0.75, (t) => {
      const e = ease(t);
      capsule.position.copy(from).multiplyScalar((1 - e) ** 2).addScaledVector(out, 2 * e * (1 - e)).addScaledVector(hold, e * e);
      capsule.quaternion.slerpQuaternions(turn, facing, e);
      if (door) door.rotation.x = -1.25 * (1 - ease(Math.max(0, t * 1.6 - 0.6)));
    });
    moved();

    // 搖三下，再打開。
    await tween(0.72, (t) => {
      const beat = t * 3 % 1;
      capsule.rotation.set(0, camera.rotation.y, Math.sin(beat * Math.PI * 2) * 0.2 * (0.5 + t * 0.5));
      capsule.position.copy(hold).add(new THREE.Vector3(0, Math.sin(beat * Math.PI) * 0.004, 0));
    });
    sfx.reveal();
    thump(40);
    capsule.rotation.set(0, camera.rotation.y, 0);
    this.burst(hold);
    open(hold.clone());
    void tween(0.6, (t) => {
      const e = easeOut(t);
      this.upper.position.set(-0.05 * e, 0.12 * e, 0.02 * e);
      this.upper.rotation.set(-1.6 * e, 0, 0.7 * e);
      this.lower.position.set(0.02 * e, -0.16 * e * e, 0);
      capsule.scale.setScalar(Math.max(0.001, 1 - ease(Math.max(0, t * 2 - 1))));
    }).then(() => { capsule.visible = false; });
    this.busy = false;
  }

  /** 拿在眼前的位置：蛋的直徑約佔畫面短邊的四分之一。 */
  private hold(camera: THREE.PerspectiveCamera): THREE.Vector3 {
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    return camera.position.clone().addScaledVector(forward, this.middle / (half * 0.27));
  }

  private burst(center: THREE.Vector3): void {
    const p = this.sparks.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < SPARKS; i++) {
      p.setXYZ(i, center.x, center.y, center.z);
      const angle = i / SPARKS * Math.PI * 2 + Math.random(), fast = 0.25 + Math.random() * 0.5;
      this.speed.set([Math.cos(angle) * fast, Math.sin(angle) * fast + 0.2, (Math.random() - 0.3) * 0.4], i * 3);
    }
    p.needsUpdate = true;
    this.life = 1;
  }

  /** @returns 彩帶還在飛。 */
  update(dt: number): boolean {
    if (this.life <= 0) return false;
    this.life = Math.max(0, this.life - dt / 1.1);
    const p = this.sparks.geometry.getAttribute('position') as THREE.BufferAttribute, array = p.array as Float32Array, slow = Math.exp(-dt * 1.8);
    for (let i = 0; i < SPARKS; i++) {
      for (let a = 0; a < 3; a++) { this.speed[i * 3 + a] *= slow; array[i * 3 + a] += this.speed[i * 3 + a] * dt; }
      this.speed[i * 3 + 1] -= dt * 0.9;
    }
    p.needsUpdate = true;
    this.sparks.material.opacity = Math.min(1, this.life * 2);
    return true;
  }

  dispose(): void {
    this.sparks.geometry.dispose();
    this.sparks.material.dispose();
    this.shell.dispose();
    this.glass.dispose();
  }
}
