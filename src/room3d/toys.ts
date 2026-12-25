/**
 * 房間裡可以動手玩的東西：會轉的椅子、真的能買飲料的販賣機、放在茶几上的飲料。
 * 造型全部是既有的 3D Builds 零件，這裡只移動它們。
 */
import * as THREE from 'three';
import { type DrinkId, type DrinkSpot, drinkName, isDrink } from './drinks';
import type { RoomScene } from './room-scene';
import { sfx } from './sfx';

const TABLE_KEY = 'h5emu.room3d-drinks.v1';
const TABLE_MAX = 8;
/** 茶几靠電視那一側的邊緣，不擋到手把與杯子；從正中間往兩旁排，直立的手機坐在沙發上也看得到。 */
const tablePlace = (i: number) => new THREE.Vector3(-2.85 + (i % 2 ? 1 : -1) * (0.068 + (i >> 1) * 0.136), 0.406, -1.235 + (i % 4 > 1 ? 0.035 : 0));
const ease = (t: number) => t * t * (3 - 2 * t);
/** 電腦椅原本的位置，以及讓開時往哪裡滑（x、z，公尺）。 */
const CHAIR = { home: [-4.42, 1.48], away: [0.38, 0.98] } as const;

interface Host {
  room: RoomScene;
  camera: THREE.PerspectiveCamera;
  tween(seconds: number, step: (t: number) => void): Promise<void>;
  /** 有東西移動過，影子要重畫。 */
  moved(): void;
}

export interface Held { id: DrinkId; mesh: THREE.InstancedMesh }

export class RoomToys {
  held: Held | null = null;
  /** 正在出貨或移動飲料，先不接受下一個動作。 */
  busy = false;
  private readonly table: Held[] = [];
  private spin = 0;
  /** 電腦椅滑開了多少（0 在桌前，1 讓到旁邊）。 */
  private aside = 0;
  private asideGoal = 0;

  constructor(private readonly host: Host) {
    if (!host.room.drinks) return;
    try {
      const saved = JSON.parse(localStorage.getItem(TABLE_KEY) ?? '[]') as unknown;
      if (Array.isArray(saved)) for (const id of saved.filter(isDrink).slice(0, TABLE_MAX)) this.setOnTable(this.take(id));
    } catch { /* 讀不到就從空的茶几開始 */ }
  }

  /** @returns 這一幀是否還在動。 */
  update(dt: number): boolean {
    if (!this.spin && this.aside === this.asideGoal) return false;
    const chair = this.host.room.mover('chair');
    if (!chair) return false;
    if (this.aside !== this.asideGoal) {
      const step = dt / 1.15;
      this.aside = this.asideGoal > this.aside ? Math.min(1, this.aside + step) : Math.max(0, this.aside - step);
      const t = ease(this.aside);
      const [x, z] = [CHAIR.home[0] + CHAIR.away[0] * t, CHAIR.home[1] + CHAIR.away[1] * t];
      chair.position.set(x, chair.position.y, z);
      // 可以點的範圍跟著椅子走。
      this.host.room.pickables.find((item) => item.id === 'chair')?.box.setFromCenterAndSize(new THREE.Vector3(x, 0.68, z), new THREE.Vector3(0.75, 1.26, 0.86));
    }
    chair.rotation.y += this.spin * dt;
    this.spin *= Math.exp(-dt * 1.15);
    if (Math.abs(this.spin) < 0.05) this.spin = 0;
    this.host.moved();
    return true;
  }

  /** 走到電腦桌前時，椅子帶著輪子滑到旁邊，不擋住螢幕；離開時再滑回去。 */
  rollChair(aside: boolean): void {
    const goal = aside ? 1 : 0;
    if (this.asideGoal === goal) return;
    this.asideGoal = goal;
    this.spin += aside ? 1.7 : -1.7;
    sfx.chair();
  }

  spinChair(): void {
    // 已經在轉就順著同方向再推一把。
    this.spin = Math.min(13, Math.abs(this.spin) + 7.5) * (this.spin < 0 ? -1 : 1);
    sfx.chair();
  }

  // ===== 販賣機 =====

  /** 視線最靠近的一瓶。 */
  aim(ray: THREE.Ray): DrinkSpot | null {
    let best: DrinkSpot | null = null, nearest = 0.075;
    const middle = new THREE.Vector3();
    for (const spot of this.host.room.drinks?.spots ?? []) {
      middle.copy(spot.position);
      middle.y += this.host.room.drinks!.height(spot.kind) / 2;
      const d = ray.distanceToPoint(middle);
      if (d < nearest) { nearest = d; best = spot; }
    }
    return best;
  }

  /** 鍵盤選飲料：往畫面的左右或上下找最近的一瓶。 */
  neighbour(from: DrinkSpot | null, right: number, up: number): DrinkSpot | null {
    const spots = this.host.room.drinks?.spots ?? [];
    if (!from) return spots[0] ?? null;
    let best = from, nearest = Infinity;
    for (const spot of spots) {
      const dx = spot.position.z - from.position.z, dy = spot.position.y - from.position.y;
      const along = dx * right + dy * up, side = Math.abs(dx * up + dy * right);
      if (along < 0.02) continue;
      const cost = along + side * 3;
      if (cost < nearest) { nearest = cost; best = spot; }
    }
    return best;
  }

  /** 選到的那瓶往前推一點。 */
  highlight(spot: DrinkSpot | null, previous: DrinkSpot | null): void {
    const { drinks } = this.host.room;
    if (previous && previous !== spot) drinks?.move(previous, 0, 0);
    if (spot) drinks?.move(spot, 0.022, 0);
  }

  /** 投幣 → 掉下來 → 開門 → 拿到手上。 */
  async buy(spot: DrinkSpot): Promise<boolean> {
    const { room, tween } = this.host, drinks = room.drinks;
    if (this.busy || this.held || !drinks) return false;
    this.busy = true;
    sfx.coin();
    room.setVendingDisplay('OK');
    await tween(0.5, () => {});
    sfx.motor();
    await tween(0.42, (t) => { drinks.move(spot, 0.022 + 0.05 * ease(t), 0); });
    const fall = spot.position.y - 0.5;
    await tween(Math.sqrt(fall) * 0.4, (t) => { drinks.move(spot, 0.072, fall * t * t); });
    drinks.move(spot, 0, 0, 0);
    sfx.drop();
    await tween(0.32, () => {});

    const flap = room.mover('flap'), id: DrinkId = { kind: spot.kind, flavor: spot.flavor };
    const { mesh } = this.held = this.take(id);
    const height = drinks.height(spot.kind), hand = this.hand(height);
    const start = new THREE.Vector3(5.02, 0.29, 0.97), out = new THREE.Vector3(4.8, 0.3, 0.97);
    const lying = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0.12));
    mesh.position.copy(start);
    mesh.quaternion.copy(lying);
    sfx.flap();
    await tween(0.24, (t) => { if (flap) flap.rotation.z = -1.25 * ease(t); });
    await tween(0.3, (t) => { mesh.position.lerpVectors(start, out, ease(t)); });
    sfx.pick();
    await tween(0.75, (t) => {
      const e = ease(t);
      mesh.position.lerpVectors(out, hand.position, e);
      mesh.quaternion.slerpQuaternions(lying, hand.quaternion, e);
      if (flap) flap.rotation.z = -1.25 * (1 - ease(Math.min(1, t * 1.8)));
    });
    sfx.flap();
    this.host.moved();
    room.setVendingDisplay(String(spot.price));
    this.busy = false;
    // 後面那一瓶補上來。
    void tween(0.6, (t) => { drinks.move(spot, -0.06 * (1 - ease(t)), 0, 0.6 + 0.4 * ease(t)); });
    return true;
  }

  /** 拿在手上的位置：畫面正中央，略高一點讓出下方的選項。 */
  private hand(height: number): { position: THREE.Vector3; quaternion: THREE.Quaternion } {
    const { camera } = this.host;
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const position = camera.position.clone().addScaledVector(forward, height * 3.9);
    position.y -= height * 0.36;
    const facing = Math.atan2(-forward.x, -forward.z);
    return { position, quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, facing + 0.12, 0)) };
  }

  /** 視窗改變時，手上的飲料跟著鏡頭。 */
  follow(): void {
    if (!this.held || this.busy) return;
    const hand = this.hand(this.host.room.drinks!.height(this.held.id.kind));
    this.held.mesh.position.copy(hand.position);
    this.held.mesh.quaternion.copy(hand.quaternion);
  }

  /** 打開、仰頭喝完。 */
  async drink(): Promise<string | null> {
    const { held } = this;
    if (!held || this.busy) return null;
    this.busy = true;
    const { mesh, id } = held, { camera, tween } = this.host;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const from = mesh.position.clone(), turn = mesh.quaternion.clone(), tilt = new THREE.Quaternion();
    const near = from.clone().lerp(camera.position, 0.34).addScaledVector(up, -0.01);
    sfx.open();
    await tween(0.55, () => {});
    let gulping = false;
    await tween(1.7, (t) => {
      const raise = ease(Math.min(1, t / 0.28)), lower = ease(Math.max(0, (t - 0.8) / 0.2));
      const angle = (0.35 + 1.15 * Math.min(1, t / 0.7)) * raise;
      if (!gulping && t > 0.24) { gulping = true; sfx.drink(); }
      mesh.position.lerpVectors(from, near, raise).addScaledVector(up, -0.34 * lower);
      mesh.quaternion.copy(tilt.setFromAxisAngle(right, angle)).multiply(turn);
    });
    this.discard(held);
    this.held = null;
    this.busy = false;
    return drinkName(id);
  }

  /** 放到茶几上；放滿了就收走最舊的一瓶。 */
  async putOnTable(): Promise<void> {
    const { held } = this;
    if (!held || this.busy) return;
    this.busy = true;
    if (this.table.length >= TABLE_MAX) { this.discard(this.table.shift()!); this.arrange(); }
    const goal = tablePlace(this.table.length), { mesh } = held;
    const from = mesh.position.clone(), turn = mesh.quaternion.clone(), flat = this.facing(this.table.length);
    const middle = from.clone().lerp(goal, 0.5).add(new THREE.Vector3(0, 0.35, 0));
    await this.host.tween(1.05, (t) => {
      const e = ease(t);
      mesh.position.copy(from).multiplyScalar((1 - e) ** 2).addScaledVector(middle, 2 * e * (1 - e)).addScaledVector(goal, e * e);
      mesh.quaternion.slerpQuaternions(turn, flat, e);
    });
    sfx.put();
    this.held = null;
    this.setOnTable(held);
    this.save();
    this.busy = false;
  }

  /** 離開時手上還有飲料：直接收到茶几上。 */
  stow(): void {
    const { held } = this;
    if (!held || this.busy) return;
    this.held = null;
    if (this.table.length >= TABLE_MAX) { this.discard(this.table.shift()!); this.arrange(); }
    this.setOnTable(held);
    this.save();
  }

  // ===== 茶几 =====

  /** 視線指到茶几上的哪一瓶。 */
  aimTable(ray: THREE.Ray): number {
    let best = -1, nearest = 0.07;
    this.table.forEach(({ mesh, id }, i) => {
      const d = ray.distanceToPoint(mesh.position.clone().add(new THREE.Vector3(0, this.host.room.drinks!.height(id.kind) / 2, 0)));
      if (d < nearest) { nearest = d; best = i; }
    });
    return best;
  }

  /** 茶几上每一瓶的位置。 */
  tableSpots(): THREE.Vector3[] { return this.table.map(({ mesh, id }) => mesh.position.clone().add(new THREE.Vector3(0, this.host.room.drinks!.height(id.kind), 0))); }

  nameOnTable(index: number): string { return drinkName(this.table[index].id); }

  async pickUp(index: number): Promise<string | null> {
    if (this.busy || this.held || !this.table[index]) return null;
    this.busy = true;
    const [held] = this.table.splice(index, 1);
    this.save();
    this.held = held;
    const { mesh, id } = held, hand = this.hand(this.host.room.drinks!.height(id.kind));
    const from = mesh.position.clone(), turn = mesh.quaternion.clone();
    sfx.pick();
    await this.host.tween(0.7, (t) => { mesh.position.lerpVectors(from, hand.position, ease(t)); mesh.quaternion.slerpQuaternions(turn, hand.quaternion, ease(t)); });
    this.arrange();
    this.busy = false;
    return drinkName(id);
  }

  private facing(index: number): THREE.Quaternion {
    return new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.sin(index * 7.3) * 0.5, 0));
  }

  private arrange(): void {
    this.table.forEach(({ mesh }, i) => { mesh.position.copy(tablePlace(i)); mesh.quaternion.copy(this.facing(i)); });
    this.host.moved();
  }

  private setOnTable(held: Held): void {
    this.table.push(held);
    this.arrange();
  }

  private take(id: DrinkId): Held {
    const mesh = this.host.room.drinks!.single(id);
    this.host.room.scene.add(mesh);
    return { id: { kind: id.kind, flavor: id.flavor }, mesh };
  }

  private discard({ mesh }: Held): void {
    mesh.removeFromParent();
    // 頂點資料和販賣機裡的共用，不能一起釋放。
    mesh.dispose();
    this.host.moved();
  }

  private save(): void {
    try { localStorage.setItem(TABLE_KEY, JSON.stringify(this.table.map(({ id }) => id))); } catch { /* 無痕模式下不保存 */ }
  }
}
