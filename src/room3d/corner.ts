/**
 * 收藏角：軟木板上的回憶牆，以及展示櫃裡的收藏玩具。
 * 負責把照片和玩具拿到眼前、放回去，還有遊戲幣的進出；其餘的房間操作在 room-app.ts。
 */
import * as THREE from 'three';
import type { RomInfo } from '../app/types';
import { getRomDisplayName } from '../catalog/machines';
import { isIOSDevice } from '../ui/responsive';
import type { Pose } from './camera-rig';
import { award, COINS_KEY, COIN_SECONDS, drawToy, earn, parsePurse, playedText, type Purse, TOYS, type ToyInfo } from './coins';
import { cornerPose, type Space, splits } from './corner-view';
import type { Choice, Hud } from './hud';
import type { FigureModel } from './models';
import { canSharePictures, pictureName, savePicture, sharePicture } from './photo-share';
import type { Film } from './photo-film';
import { type CorkAnchor, PAPER, photoDate, PhotoWall, printPhoto } from './photo-wall';
import { type Photo, PhotoStore } from './photo-store';
import type { Session } from './play-diary';
import type { RoomScene } from './room-scene';
import { thump } from './room-pad';
import { sfx } from './sfx';
import { type HeldToy, SHELF_SIZE, ToyCabinet } from './toy-cabinet';

/** 玩不到這麼久就不拍照。 */
const PHOTO_SECONDS = 20;
const ease = (t: number) => t * t * (3 - 2 * t);
const easeOut = (t: number) => 1 - (1 - t) ** 3;

export interface CornerHost {
  room: RoomScene;
  camera: THREE.PerspectiveCamera;
  hud: Hud;
  small: boolean;
  tween(seconds: number, step: (t: number) => void): Promise<void>;
  moved(): void;
  /** 手上拿起或放下了東西。 */
  held(): void;
  /** 顯示卡先準備好這件東西；之後放進房間才不會頓一下。 */
  prepare(what: THREE.Object3D): Promise<void>;
  /** 目前這個地方的視角；鏡頭還在走的話，是要走到的位置。 */
  pose(): Pose;
  /** 整個畫面的大小，以及上下的按鈕各佔掉多少（像素）。 */
  space(): Space;
  /** 視角換了（矮的手機上看上半或下半），鏡頭移過去。 */
  look(): void;
  find(file: string): RomInfo | undefined;
  /** 從架上把這款拿來插進主機。 */
  play(file: string): void;
  /** 走到收藏角。 */
  walk(): Promise<void>;
  visitGacha(): void;
  /** 再轉一件玩具。 */
  again(): void;
  save(key: string, value: string): void;
  load(key: string): string | null;
}

/** 這一段時間換到的東西；照片有貼上回憶牆才有。 */
export interface Souvenir { coins: number; picture: Blob | null }

type Item = { kind: 'photo' | 'toy'; index: number; at: THREE.Vector3 };

interface Held {
  kind: 'photo' | 'toy';
  /** 第幾張照片，或第幾格玩具。 */
  index: number;
  group: THREE.Group;
  toy: HeldToy | null;
  size: THREE.Vector3;
  /** 剛從扭蛋裡拿到，還沒放進櫃子。 */
  fresh: boolean;
  /** 會動的照片。 */
  film?: Film | null;
  /** 照片帶得走的那一份。拿到手上就先印好：iPhone 只肯在按下按鈕的當下打開分享選單。 */
  print?: Promise<File | null>;
  /** 在手上停好了；飛的途中由動畫控制。 */
  settled: boolean;
  rest: THREE.Vector3;
  scale: number;
  face: number;
  dispose(): void;
}

export class Corner {
  readonly purse: Purse;
  readonly photos = new PhotoStore();
  busy = false;
  /** 手機高度不夠時一次看一半：true 是下面的展示櫃，false 是上面的軟木板。 */
  low = false;
  private readonly cabinet: ToyCabinet | null;
  private readonly wall: PhotoWall | null;
  private held: Held | null = null;
  private spin = 0;
  private phase = 0;
  private focus = -1;
  private loading: Promise<void> | null = null;
  private readonly studio: THREE.Texture;

  constructor(private readonly host: CornerHost, pin: FigureModel | undefined) {
    const { anchors, lighting, scene } = host.room, cabinet = anchors.cabinet as unknown as { bays: ConstructorParameters<typeof ToyCabinet>[0] } | undefined, board = anchors.board as unknown as { cork: CorkAnchor } | undefined;
    this.purse = parsePurse(host.load(COINS_KEY));
    this.cabinet = cabinet ? new ToyCabinet(cabinet.bays, lighting) : null;
    this.wall = board ? new PhotoWall(board.cork, pin, lighting, host.small) : null;
    if (this.wall) scene.add(this.wall.group);
    this.studio = host.room.studio();
  }

  /** 進了房間才下載玩具、讀出照片。 */
  load(): Promise<void> {
    // 玩具沒下載成功就是空的櫃子。
    this.loading ??= Promise.all([this.fillCabinet().catch(() => undefined), this.photos.open().then(() => this.refreshWall())]).then(() => this.host.moved());
    return this.loading;
  }

  private async fillCabinet(): Promise<void> {
    const { cabinet, host } = this;
    if (!cabinet) return;
    await cabinet.load();
    cabinet.arrange(this.purse.toys);
    await host.prepare(cabinet.group);
    host.room.scene.add(cabinet.group);
  }

  private async refreshWall(): Promise<void> {
    await this.wall?.show(this.photos.list, (file) => this.host.find(file));
    this.wall?.relight();
    this.host.moved();
  }

  relight(): void { this.wall?.relight(); }

  /** 正拿在手上的東西；鏡頭背景會失焦，只有它清楚。 */
  get subject(): THREE.Object3D[] | null { return this.held ? [this.held.group] : null; }
  get holding(): boolean { return this.held !== null; }

  private save(): void { this.host.save(COINS_KEY, JSON.stringify(this.purse)); }

  // ===== 遊戲幣 =====

  /** 剛玩完一款：算遊戲幣，把最後的畫面貼上回憶牆。 */
  async remember({ file, seconds, picture }: Session): Promise<Souvenir> {
    const coins = earn(this.purse, seconds), keep = Boolean(picture && file && seconds >= PHOTO_SECONDS);
    this.save();
    if (keep) {
      await this.load();
      await this.photos.add({ file, at: Date.now(), seconds, ...picture! });
      await this.refreshWall();
    }
    return { coins, picture: keep ? new Blob([picture!.bytes], { type: picture!.type }) : null };
  }

  /** 每日小挑戰送的遊戲幣。 */
  award(coins: number): void { award(this.purse, coins); this.save(); }

  /** 再玩幾分鐘就多一枚遊戲幣。 */
  get short(): number { return Math.ceil((COIN_SECONDS - this.purse.seconds) / 60); }

  /** 收藏玩具那一顆按鈕現在能不能按、旁邊要寫什麼。 */
  get stock(): { left: number; ready: boolean; note: string } {
    const { coins, toys } = this.purse, left = TOYS.length - toys.length;
    const note = !left ? '玩具全部收齊了' : `玩具 ${toys.length}／${TOYS.length}　遊戲幣 ${coins} 枚${coins ? '' : `，再玩 ${this.short} 分鐘就有一枚`}`;
    return { left, ready: coins > 0 && left > 0 && Boolean(this.cabinet?.ready), note };
  }

  /** 投一枚遊戲幣，抽出一件還沒有的玩具；當下就記下來，動畫看到一半關掉也不會不見。 */
  spend(): ToyInfo | null {
    if (!this.stock.ready) return null;
    const toy = drawToy(this.purse);
    if (!toy) return null;
    this.purse.coins--;
    this.purse.toys.push(toy.id);
    this.save();
    return toy;
  }

  // ===== 拿到眼前 =====

  /** 拿在手上的位置：畫面中央偏上，下方留給選項。 */
  private hand(size: THREE.Vector3, photo: boolean): { rest: THREE.Vector3; scale: number; face: number } {
    const { position, target, fov, shift } = this.host.pose(), { aspect } = this.host.camera, tall = aspect < 1;
    const forward = target.clone().sub(position).normalize(), right = new THREE.Vector3().crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize(), up = new THREE.Vector3().crossVectors(right, forward);
    const h = Math.tan(THREE.MathUtils.degToRad(fov / 2)) * 2, w = h * aspect, screen = this.host.space().h, short = screen < 480;
    const scale = Math.min(w * (tall ? photo ? 0.8 : 0.56 : 0.42) / size.x, h * (tall ? photo ? 0.5 : 0.34 : short ? 0.56 : photo ? 0.62 : 0.5) / size.y);
    // 中心放在畫面由上往下的這個位置；視角本身可能已經把畫面往上或往下移。
    const middle = tall ? 0.35 : short ? 0.475 : 0.42;
    return { rest: position.clone().add(forward).addScaledVector(up, h * (0.5 + (shift?.y ?? 0) / screen - middle)), scale, face: Math.atan2(position.x - target.x, position.z - target.z) };
  }

  private async lift(held: Held, from: { at: THREE.Vector3; turn: THREE.Quaternion; scale: number }, seconds = 0.8): Promise<void> {
    const { group } = held, goal = new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, held.face);
    this.held = held;
    this.busy = true;
    this.spin = 0;
    group.position.copy(from.at);
    group.quaternion.copy(from.turn);
    group.scale.setScalar(from.scale);
    this.host.room.scene.add(group);
    await this.host.tween(seconds, (t) => {
      const e = easeOut(t);
      group.position.lerpVectors(from.at, held.rest, e);
      group.quaternion.slerpQuaternions(from.turn, goal, e);
      group.scale.setScalar(THREE.MathUtils.lerp(from.scale, held.scale, e));
    });
    this.busy = false;
    if (this.held !== held) return;
    this.phase = 0;
    held.settled = true;
    this.host.held();
  }

  /** 牆上或櫃子裡的原位。 */
  private home(held: Held): { at: THREE.Vector3; turn: THREE.Quaternion; scale: number } {
    if (held.kind === 'toy') {
      const { center, turn } = this.cabinet!.place(held.index);
      return { at: center, turn: new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, turn), scale: SHELF_SIZE };
    }
    const item = this.wall!.items[held.index];
    return { at: item.at.clone().add(new THREE.Vector3(-0.012, 0, 0)), turn: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -Math.PI / 2, item.turn, 'YXZ')), scale: 1 };
  }

  private makeToy(index: number, fresh: boolean): Held {
    const toy = this.cabinet!.single(index, this.studio);
    return { kind: 'toy', index, toy, group: toy.group, size: toy.size, fresh, settled: false, ...this.hand(toy.size, false), dispose: () => toy.dispose() };
  }

  /** 扭蛋打開了：玩具從蛋裡出來。 */
  async unwrap(toy: ToyInfo, at: THREE.Vector3): Promise<void> {
    const index = TOYS.findIndex(({ id }) => id === toy.id), held = this.makeToy(index, true);
    this.cabinet!.arrange(this.purse.toys, toy.id);
    await this.lift(held, { at, turn: new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, held.face + Math.PI * 0.9), scale: held.scale * 0.03 }, 1);
    if (this.held !== held) return;
    held.toy!.poke();
    this.offerHeld();
  }

  async pick(kind: Item['kind'], index: number): Promise<void> {
    if (this.busy || this.held) return;
    this.point(-1);
    if (kind === 'toy') {
      if (!this.purse.toys.includes(TOYS[index]?.id)) { this.offerMissing(index); return; }
      const held = this.makeToy(index, false), from = this.home(held);
      this.cabinet!.arrange(this.purse.toys, TOYS[index].id);
      sfx.pick();
      await this.lift(held, from);
    } else {
      this.busy = true;
      const single = await this.wall!.single(index, this.studio);
      this.busy = false;
      if (!single) return;
      const size = new THREE.Vector3(PAPER.w, PAPER.h, 0.001), held: Held = { kind, index, toy: null, group: single.group, size, fresh: false, settled: false, ...this.hand(size, true), film: single.film, dispose: single.dispose }, from = this.home(held);
      this.wall!.hide(index);
      sfx.pin();
      await this.lift(held, from, 0.7);
      held.print = this.print(index);
    }
    if (this.held) this.offerHeld();
  }

  /** 放回牆上或櫃子裡；剛從扭蛋拿到的要先走到收藏角。 */
  async putBack(): Promise<void> {
    const { held, host } = this;
    if (!held || this.busy) return;
    this.busy = true;
    host.hud.hideOffer();
    const { group } = held, { camera } = host;
    if (held.fresh) {
      // 走過去的路上一直拿在手裡。
      const offset = group.position.clone().sub(camera.position).applyQuaternion(camera.quaternion.clone().invert()), turn = camera.quaternion.clone().invert().multiply(group.quaternion);
      let walking = true;
      this.low = true;
      const walk = host.walk().then(() => { walking = false; });
      held.settled = false;
      const follow = async (): Promise<void> => { while (walking && this.held === held) await host.tween(0.05, () => { group.position.copy(offset).applyQuaternion(camera.quaternion).add(camera.position); group.quaternion.copy(camera.quaternion).multiply(turn); }); };
      await Promise.all([walk, follow()]);
      if (this.held !== held) { this.busy = false; return; }
      held.fresh = false;
    }
    held.settled = false;
    held.film?.finish();
    const goal = this.home(held), from = group.position.clone(), turned = group.quaternion.clone(), size = group.scale.x;
    await host.tween(0.65, (t) => {
      const e = ease(t);
      group.position.lerpVectors(from, goal.at, e);
      group.quaternion.slerpQuaternions(turned, goal.turn, e);
      group.scale.setScalar(THREE.MathUtils.lerp(size, goal.scale, e));
    });
    this.busy = false;
    if (this.held !== held) return;
    if (held.kind === 'photo') sfx.pin(); else sfx.put();
    thump(8);
    this.release();
    this.offer();
  }

  /** 手上的東西直接回到原位（離開收藏角、開始別的動作時）。 */
  stow(): void { this.point(-1); if (this.held) this.release(); }

  private release(): void {
    const { held } = this;
    if (!held) return;
    this.held = null;
    held.dispose();
    if (held.kind === 'toy') this.cabinet!.arrange(this.purse.toys); else this.wall!.hide(-1);
    this.host.moved();
    this.host.held();
  }

  private async tearOff(): Promise<void> {
    const { held, host } = this, photo = held?.kind === 'photo' ? this.wall!.items[held.index]?.photo : null;
    if (!held || !photo || this.busy) return;
    this.busy = true;
    held.settled = false;
    host.hud.hideOffer();
    const { group } = held, from = group.position.clone(), turn = group.rotation.y;
    sfx.flap();
    await host.tween(0.5, (t) => { group.position.y = from.y - 1.3 * t * t * held.scale * PAPER.h; group.rotation.set(-0.7 * t, turn, 0.5 * t); group.scale.setScalar(held.scale * (1 - 0.3 * t)); });
    this.busy = false;
    this.held = null;
    held.dispose();
    await this.photos.remove(photo.id);
    await this.refreshWall();
    this.offer();
    this.host.held();
  }

  // ===== 選項 =====

  /** 站在收藏角、手上沒有東西時。 */
  offer(): void {
    const { purse, photos, host: { hud } } = this;
    const other = { text: this.low ? '看回憶牆' : '看展示櫃', run: () => this.look(!this.low) };
    hud.showOffer('收藏角', `玩具 ${purse.toys.length}／${TOYS.length}　照片 ${photos.list.length} 張　遊戲幣 ${purse.coins} 枚`, [...(this.halved ? [other] : []), { text: '去轉扭蛋', run: () => this.host.visitGacha() }], 'aside');
  }

  private get halved(): boolean { return splits(this.host.space()); }

  /** 站在收藏角的視角。 */
  view(): Pose { return cornerPose(this.host.space(), this.low); }

  /** 矮的手機：蹲下來看展示櫃，或站起來看軟木板。 */
  private look(low: boolean): void {
    if (!this.halved || this.low === low || this.held) return;
    this.low = low;
    this.host.look();
    this.offer();
  }

  private offerMissing(index: number): void {
    const { hud } = this.host, secret = TOYS[index]?.secret;
    sfx.hover();
    hud.showOffer(secret ? '？？？' : '還沒收集到', secret ? '收集超過一半以後，可能會出現' : `遊戲幣 ${this.purse.coins} 枚，玩遊戲就會得到`, [{ text: '去轉扭蛋', primary: true, run: () => this.host.visitGacha() }], 'aside');
  }

  private async print(index: number): Promise<File | null> {
    const { photo, title } = this.wall!.items[index] ?? {};
    if (!photo) return null;
    const picture = await printPhoto(photo, title).catch(() => null);
    return picture && new File([picture], pictureName(this.titleOf(photo, title), photo.at), { type: picture.type });
  }

  private titleOf(photo: Photo, otherwise: string): string {
    const rom = this.host.find(photo.file);
    return rom ? getRomDisplayName(rom) : otherwise;
  }

  /** 把照片帶出收藏室：存成圖檔，或打開手機自己的分享選單。 */
  private takeAway(): Choice[] {
    const share = canSharePictures(), ios = isIOSDevice();
    const send = async (way: 'save' | 'share'): Promise<void> => {
      const { held } = this, file = await held?.print;
      if (!held || this.held !== held) return;
      if (!file) { this.offerHeld('這張照片印不出來，等一下再試試'); return; }
      if (way === 'share' && await sharePicture(file)) return;
      savePicture(file);
      if (this.held === held) this.offerHeld('已經存到「下載」裡了');
    };
    // iPhone 的分享選單裡就有「儲存影像」，會直接放進相簿；另外下載的話反而只會存到「檔案」。
    return [
      ...(share && ios ? [] : [{ icon: 'save' as const, text: '存下來', run: () => { void send('save'); } }]),
      ...(share ? [{ icon: 'share' as const, text: ios ? '存到相簿或分享' : '分享', run: () => { void send('share'); } }] : []),
    ];
  }

  /** @param note 剛剛做了什麼；沒有的話寫日期和玩了多久 */
  private offerHeld(note = ''): void {
    const { held, host: { hud } } = this;
    if (!held) return;
    if (held.kind === 'toy') {
      const { name, line } = TOYS[held.index], toy = held.toy!, { ready } = this.stock;
      const poke = { text: toy.trick, run: () => this.poke() };
      hud.showOffer(name, held.fresh ? `${line}　${this.purse.toys.length}／${TOYS.length}` : line, held.fresh
        ? [{ text: '放進展示櫃', primary: true, run: () => { void this.putBack(); } }, { text: ready ? `再轉一顆（剩 ${this.purse.coins} 枚）` : '再轉一顆', disabled: !ready, run: () => { this.release(); this.host.again(); } }, poke]
        : [{ text: '放回去', primary: true, run: () => { void this.putBack(); } }, poke], 'hand');
      return;
    }
    const { photo, title } = this.wall!.items[held.index], rom = photo && this.host.find(photo.file);
    if (!photo) return;
    hud.showOffer(this.titleOf(photo, title), note || `${photoDate(photo.at)}　玩了 ${playedText(photo.seconds)}`, [
      { text: '再玩一次', primary: true, disabled: !rom, run: () => { this.release(); this.host.play(photo.file); } },
      { text: '貼回去', run: () => { void this.putBack(); } },
      { text: '丟掉', run: () => hud.showOffer('要丟掉這張照片嗎？', '丟掉就找不回來了，遊戲和存檔不受影響', [{ text: '丟掉', run: () => { void this.tearOff(); } }, { text: '留著', primary: true, run: () => this.offerHeld() }], 'hand') },
      ...this.takeAway(),
    ], 'hand');
  }

  /** 點一下手上的玩具；會動的照片就從頭再播一次。 */
  poke(): void {
    const { held } = this;
    if (held?.settled) held.film?.play();
    if (!held?.toy || !held.settled) return;
    held.toy.poke();
    thump(12);
    if (held.toy.id === 'toy_chest') this.offerHeld();
  }

  // ===== 操作 =====

  /** 拖曳時轉動手上的東西。 */
  turn(amount: number): void { this.spin += amount; }

  /** 手上那件有沒有被點到。 */
  hits(ray: THREE.Ray): boolean {
    return Boolean(this.held && ray.intersectsBox(new THREE.Box3().setFromObject(this.held.group)));
  }

  aim(ray: THREE.Ray): { kind: 'photo'; index: number } | { kind: 'toy'; index: number } | null {
    const photo = this.wall?.aim(ray) ?? -1;
    if (photo >= 0) return { kind: 'photo', index: photo };
    const toy = this.cabinet?.ready ? this.cabinet.aim(ray) : -1;
    return toy >= 0 ? { kind: 'toy', index: toy } : null;
  }

  /** 指到的照片馬上動起來。 */
  glance(index: number): void { this.wall?.films.glance(index); }

  /** 站在回憶牆前面時，照片輪流動起來。 @returns 有照片在動 */
  play(dt: number, on: boolean): boolean {
    return this.wall?.films.update(dt, on && !this.held && !this.busy && !(this.low && this.halved)) ?? false;
  }

  /** 指到的東西叫什麼。 */
  tag(kind: Item['kind'], index: number): [string, string] {
    if (kind === 'toy') {
      const { id, name, secret } = TOYS[index];
      return this.purse.toys.includes(id) ? [name, '點一下拿起來'] : [secret ? '？？？' : '還沒收集到', '去扭蛋機轉轉看'];
    }
    const { photo, title } = this.wall!.items[index];
    return [title, photo ? `${photoDate(photo.at)}　玩了 ${playedText(photo.seconds)}` : ''];
  }

  /** 可以用方向鍵選的東西。 */
  private items(): Item[] {
    return [
      ...(this.wall?.items ?? []).flatMap(({ photo, at }, index): Item[] => (photo ? [{ kind: 'photo', index, at: at.clone().add(new THREE.Vector3(0, PAPER.h / 2, 0)) }] : [])),
      ...(this.cabinet?.ready ? TOYS.map((_, index): Item => { const { center } = this.cabinet!.place(index); return { kind: 'toy', index, at: center.add(new THREE.Vector3(0, 0.09, 0)) }; }) : []),
    ];
  }

  /** 方向鍵：往某個方向選最近的一件（y 往上為正）。@returns 選到的那件在哪裡 */
  step(dx: number, dy: number): { at: THREE.Vector3; tag: [string, string] } | null {
    const list = this.items();
    if (!list.length) return null;
    const from = list[this.focus];
    let next = from ? this.focus : 0, nearest = Infinity;
    if (from) list.forEach(({ at }, i) => {
      const x = at.z - from.at.z, y = at.y - from.at.y, along = x * dx + y * dy, side = Math.abs(x * dy) + Math.abs(y * dx);
      if (along < 0.04 || side > along * 3) return;
      const cost = along + side * 2;
      if (cost < nearest) { nearest = cost; next = i; }
    });
    this.focus = next;
    sfx.hover();
    const { kind, index, at } = list[next];
    this.look(kind === 'toy');
    if (kind === 'photo') this.glance(index);
    return { at, tag: this.tag(kind, index) };
  }

  /** 拿起方向鍵選到的那件。 */
  use(): boolean {
    const item = this.items()[this.focus];
    if (!item) return false;
    void this.pick(item.kind, item.index);
    return true;
  }

  private point(index: number): void { this.focus = index; }

  /** 視窗改變時，手上的東西跟著鏡頭。 */
  follow(): void {
    const { held } = this;
    if (held?.settled) Object.assign(held, this.hand(held.size, held.kind === 'photo'));
  }

  /** @returns 手上的東西還在動 */
  update(dt: number, dragging: boolean, calm: boolean): boolean {
    const { held } = this;
    if (!held?.settled) return false;
    this.phase += dt;
    if (!dragging) this.spin *= Math.exp(-dt * 2.2);
    held.toy?.update(dt);
    if (held.film) { if (!calm && held.film.over) held.film.play(); held.film.advance(dt); }
    const { group, rest, scale, size } = held, { hop = 0, roll = 0, turn = 0, squash = 0 } = group.userData as Record<string, number>;
    const sway = calm ? 0 : Math.sin(this.phase * 0.9) * (held.kind === 'photo' ? 0.1 : 0.22);
    group.rotation.set(held.kind === 'photo' ? -0.04 : 0, held.face + this.spin + sway + turn, roll);
    group.position.copy(rest);
    group.position.y += (hop - squash * 0.08) * size.y * scale;
    group.scale.set(scale * (1 + squash * 0.12), scale * (1 - squash * 0.16), scale * (1 + squash * 0.12));
    return true;
  }

  dispose(): void {
    this.held?.dispose();
    this.cabinet?.dispose();
    this.wall?.dispose();
    this.photos.close();
  }
}
