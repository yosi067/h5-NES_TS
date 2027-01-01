/**
 * 遊戲盒子和說明書：從手上的卡帶換成它的盒子，可以轉、可以翻到背面，也可以把說明書拿出來一頁一頁翻。
 * 盒子和紙都是平面，印什麼在 box-art.ts、寫什麼在 manual.ts；拿起和收起卡帶由 room-app.ts 負責。
 */
import * as THREE from 'three';
import { type BoxCover, boxAspect, PAGE_ASPECT, paintBack, paintFront, paintPage, paintSpine } from './box-art';
import type { Pose } from './camera-rig';
import type { Hud } from './hud';
import { type GameFacts, manualPages, type ManualPage, nextPage, pagesAt, playRecord, turned } from './manual';
import { patchBakedLight } from './materials';
import { breathe } from './models';
import { thump } from './room-pad';
import { sfx } from './sfx';

export interface BoxHost {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  hud: Hud;
  small: boolean;
  studio(): THREE.Texture;
  tween(seconds: number, step: (t: number) => void): Promise<void>;
  /** 拿著東西時的視角。 */
  pose(): Pose;
  /** 整個畫面的大小（像素）。 */
  frame(): { w: number; h: number };
  /** 顯示卡先準備好這件東西和它的圖；之後放進房間才不會頓一下。 */
  prepare(what: THREE.Object3D): Promise<void>;
  calm(): boolean;
  /** 盒子收起來了，換回卡帶。 */
  closed(): void;
  /** 換了一種東西在手上，手把說明跟著換。 */
  changed(): void;
}

export interface BoxContents { facts: GameFacts; accent: string; cover: BoxCover | null; picture: ImageBitmap | null }

type Rest = { at: THREE.Vector3; scale: number; face: number };
/** 一張紙橫著切成幾段，翻的時候才彎得起來。 */
const STRIPS = 14;
/** 紙和紙之間隔多遠（以一頁的高度為 1）。 */
const GAP = 0.0016;
/** 盒子的厚度是短邊的幾倍。 */
const DEPTH = 0.17;
const ease = (t: number) => t * t * (3 - 2 * t);
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** 一張紙的兩面：正面在右邊的頁，翻過去是左邊的頁。 */
class Leaf {
  readonly group = new THREE.Group();
  turn = 0;
  private readonly sides: THREE.BufferGeometry[];

  constructor(front: THREE.Material, back: THREE.Material, private readonly order: number, private readonly count: number) {
    this.sides = [front, back].map((material, side) => {
      const geometry = new THREE.BufferGeometry(), n = (STRIPS + 1) * 2, uv = new Float32Array(n * 2), light = new Float32Array(n * 4), index: number[] = [];
      for (let i = 0; i <= STRIPS; i++) {
        const u = side ? 1 - i / STRIPS : i / STRIPS;
        uv.set([u, 0, u, 1], i * 4);
        light.set([0.62, 0.6, 0.56, 1, 0.62, 0.6, 0.56, 1], i * 8);
        const a = i * 2;
        if (i < STRIPS) index.push(...(side ? [a, a + 1, a + 2, a + 2, a + 1, a + 3] : [a, a + 2, a + 1, a + 2, a + 3, a + 1]));
      }
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geometry.setAttribute('aBake', new THREE.BufferAttribute(light, 4));
      geometry.setIndex(index);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return geometry;
    });
    this.bend(0);
  }

  /** @param t 0 平放在右邊，1 翻到左邊；中間時靠書背的地方會慢一點 */
  bend(t: number): void {
    this.turn = t;
    const step = PAGE_ASPECT / STRIPS, curl = Math.sin(Math.PI * t) * 1.15;
    // 還沒翻的時候第一張在最上面，翻過去之後最後一張在最上面。
    const lift = THREE.MathUtils.lerp((this.count - this.order) * GAP, (this.order + 1) * GAP, t);
    const at = (u: number) => { const rest = 0.2 * (0.42 - u); return THREE.MathUtils.lerp(rest, Math.PI - rest, t) + curl * (u - 0.45); };
    let x = 0, z = lift;
    for (let i = 0; i <= STRIPS; i++) {
      const angle = at(i / STRIPS), nx = -Math.sin(angle), nz = Math.cos(angle);
      this.sides.forEach((geometry, side) => {
        const way = side ? -1 : 1, place = geometry.getAttribute('position') as THREE.BufferAttribute, normal = geometry.getAttribute('normal') as THREE.BufferAttribute;
        for (const y of [0, 1]) {
          place.setXYZ(i * 2 + y, x + nx * way * GAP * 0.25, y - 0.5, z + nz * way * GAP * 0.25);
          normal.setXYZ(i * 2 + y, nx * way, 0, nz * way);
        }
      });
      const next = at((i + 0.5) / STRIPS);
      x += Math.cos(next) * step;
      z += Math.sin(next) * step;
    }
    for (const geometry of this.sides) geometry.getAttribute('position').needsUpdate = geometry.getAttribute('normal').needsUpdate = true;
  }

  dispose(): void { for (const geometry of this.sides) geometry.dispose(); }
}

export class GameBox {
  readonly root = new THREE.Group();
  /** 現在手上是盒子還是說明書。 */
  private mode: 'none' | 'box' | 'book' = 'none';
  private moving = false;
  /** 正在飛過來或收回去，位置由動畫決定。 */
  private flying = false;
  /** 下方面板從畫面的哪裡開始（像素）。 */
  private floor = 0;
  private contents: BoxContents | null = null;
  private box: THREE.Group | null = null;
  private book: THREE.Group | null = null;
  private leaves: Leaf[] = [];
  private pages: ManualPage[] = [];
  private used: Array<{ dispose(): void }> = [];
  private size = { w: 1, h: 1, d: 0.1 };
  /** 轉到幾度、要轉到幾度；整數個半圈。 */
  private angle = 0;
  private goal = 0;
  private spin = 0;
  private phase = 0;
  /** 說明書翻到第幾頁（從 0 開始），以及左右移了幾頁寬（封面合著時要擺在中間）。 */
  private at = 0;
  private pan = 0;
  /** 每打開一次加一；等圖片下載時已經收起來的就不再畫。 */
  private turn = 0;

  constructor(private readonly host: BoxHost) {}

  get open(): boolean { return this.mode !== 'none'; }
  get reading(): boolean { return this.mode === 'book'; }
  get busy(): boolean { return this.moving; }

  // ===== 紙和顏色 =====

  private paper(canvas: HTMLCanvasElement, gloss: number): THREE.MeshStandardMaterial {
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.75 - gloss * 0.35, envMap: this.host.studio(), envMapIntensity: 0.3 + gloss * 0.3 });
    patchBakedLight(material, 0.25 + gloss * 0.25, 0.98);
    this.used.push(map, material);
    return material;
  }

  private sheet(w: number, h: number, material: THREE.Material): THREE.Mesh {
    const geometry = new THREE.PlaneGeometry(w, h), light = new Float32Array(16);
    for (let i = 0; i < 4; i++) light.set([0.62, 0.6, 0.56, 1], i * 4);
    geometry.setAttribute('aBake', new THREE.BufferAttribute(light, 4));
    this.used.push(geometry);
    return new THREE.Mesh(geometry, material);
  }

  /** 盒子的正面朝 +z，中心在原點，長邊是 1。 */
  private build({ facts, accent, cover, picture }: BoxContents): THREE.Group {
    const aspect = boxAspect(cover), longest = this.host.small ? 1000 : 1440, w = aspect > 1 ? 1 : aspect, h = aspect > 1 ? 1 / aspect : 1, d = Math.min(w, h) * DEPTH;
    this.size = { w, h, d };
    const group = new THREE.Group(), plain = new THREE.MeshStandardMaterial({ color: accent, roughness: 0.55, envMap: this.host.studio(), envMapIntensity: 0.5 });
    patchBakedLight(plain, 0.4, 0.98);
    this.used.push(plain);
    const spine = this.paper(paintSpine(facts.title, accent, Math.round(longest * d), Math.round(longest * h)), 1);
    const add = (mesh: THREE.Mesh, x: number, y: number, z: number, rx: number, ry: number) => { mesh.position.set(x, y, z); mesh.rotation.set(rx, ry, 0); group.add(mesh); };
    add(this.sheet(w, h, this.paper(paintFront(facts, accent, cover, longest), 1)), 0, 0, d / 2, 0, 0);
    add(this.sheet(w, h, this.paper(paintBack(facts, accent, aspect, picture, longest), 1)), 0, 0, -d / 2, 0, Math.PI);
    add(this.sheet(d, h, spine), w / 2, 0, 0, 0, Math.PI / 2);
    add(this.sheet(d, h, spine), -w / 2, 0, 0, 0, -Math.PI / 2);
    add(this.sheet(w, d, plain), 0, h / 2, 0, -Math.PI / 2, 0);
    add(this.sheet(w, d, plain), 0, -h / 2, 0, Math.PI / 2, 0);
    return group;
  }

  /** 說明書第一次打開才印；一頁一頁畫，中間讓畫面喘口氣。 */
  private async bind({ facts, accent, cover, picture }: BoxContents): Promise<THREE.Group> {
    const { turn } = this, pages = manualPages(facts), faces: THREE.Material[] = [], tall = this.host.small ? 1000 : 1400;
    for (const [i, page] of pages.entries()) {
      if (turn !== this.turn) break;
      faces.push(this.paper(paintPage(page, i + 1, accent, cover, picture, tall), page.kind === 'cover' || page.kind === 'back' ? 0.8 : 0.1));
      await breathe();
    }
    const group = new THREE.Group();
    if (turn !== this.turn) return group;
    this.pages = pages;
    this.leaves = Array.from({ length: pages.length / 2 }, (_, i) => new Leaf(faces[i * 2], faces[i * 2 + 1], i, pages.length / 2));
    this.used.push(...this.leaves);
    for (const leaf of this.leaves) group.add(leaf.group);
    return group;
  }

  // ===== 放在眼前 =====

  /** 畫面寬的時候兩頁一起看，直拿的手機一次看一頁。 */
  private get spread(): boolean { return this.host.camera.aspect >= 1; }

  /** 下方面板以上的空位裡，放得下寬 w、高 h 的東西的位置。 */
  private rest(w: number, h: number, d: number): Rest {
    const { position, target, fov, shift } = this.host.pose(), frame = this.host.frame(), { floor } = this;
    const forward = target.clone().sub(position).normalize(), right = new THREE.Vector3().crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize(), up = new THREE.Vector3().crossVectors(right, forward);
    // 一公尺外，一個像素有多大。
    const pixel = Math.tan(THREE.MathUtils.degToRad(fov / 2)) * 2 / frame.h, top = 14, bottom = floor - 14;
    const fit = Math.min((frame.w - 28) * pixel / w, (bottom - top) * pixel / h);
    // 正面比中心近，看起來會大一點。
    const scale = fit / (1 + fit * d / 2), middle = (top + bottom) / 2;
    return { at: position.clone().add(forward).addScaledVector(up, (frame.h / 2 + (shift?.y ?? 0) - middle) * pixel).addScaledVector(right, -(shift?.x ?? 0) * pixel), scale, face: Math.atan2(position.x - target.x, position.z - target.z) };
  }

  private get boxRest(): Rest { const { w, h, d } = this.size; return this.rest(w * 1.04, h * 1.04, d); }
  private get bookRest(): Rest { return this.rest(this.spread ? PAGE_ASPECT * 2 : PAGE_ASPECT, 1, 0.06); }

  /** 翻到這一頁時，書要往左右移幾頁寬，才會在畫面中間。 */
  private panAt(at: number): number {
    const sheets = turned(at), last = this.leaves.length;
    if (!this.spread) return at % 2 ? 0.5 : -0.5;
    return sheets === 0 ? -0.5 : sheets === last ? 0.5 : 0;
  }

  /** 從玩家往前的方向。 */
  private away(face: number): THREE.Vector3 { return new THREE.Vector3(-Math.sin(face), 0, -Math.cos(face)); }

  private set(what: THREE.Object3D, { at, scale, face }: Rest): void { what.position.copy(at); what.scale.setScalar(scale); what.rotation.y = face; }

  // ===== 拿出來、收起來 =====

  /** @param from 卡帶現在的位置，盒子從那裡變大 */
  async show(contents: BoxContents, from: THREE.Vector3): Promise<void> {
    if (this.open) return;
    const turn = ++this.turn, { host, root } = this;
    this.mode = 'box';
    this.moving = this.flying = true;
    this.contents = contents;
    this.angle = this.goal = this.spin = this.at = 0;
    this.offer();
    const box = this.build(contents);
    await host.prepare(box);
    if (turn !== this.turn) return;
    this.box = box;
    root.add(box);
    host.scene.add(root);
    host.changed();
    sfx.pick();
    const rest = this.boxRest, { face } = rest;
    await host.tween(0.7, (t) => {
      const e = easeOut(t);
      this.set(box, { at: from.clone().lerp(rest.at, e), scale: rest.scale * Math.max(0.02, e), face: face - (1 - e) * 2.4 });
    });
    if (turn !== this.turn) return;
    this.phase = 0;
    this.moving = this.flying = false;
  }

  /** 收起來，換回卡帶。 */
  private async shut(): Promise<void> {
    const { box, host } = this, turn = this.turn;
    if (!box || this.moving) return;
    this.moving = this.flying = true;
    sfx.put();
    const size = box.scale.x, at = box.rotation.y;
    await host.tween(0.34, (t) => { const e = ease(t); box.scale.setScalar(size * (1 - e * 0.98)); box.rotation.y = at + e * 1.6; });
    if (turn !== this.turn) return;
    this.drop();
    host.hud.hideOffer();
    host.closed();
  }

  /** 從盒子裡抽出說明書。 */
  private async read(): Promise<void> {
    const { host, root, box, contents } = this, turn = this.turn;
    if (!box || !contents || this.moving) return;
    this.moving = this.flying = true;
    if (!this.book) {
      const book = await this.bind(contents);
      if (turn !== this.turn) return;
      await host.prepare(book);
      if (turn !== this.turn) return;
      this.book = book;
    }
    const { book } = this, from = this.boxRest, size = box.scale.x, side = box.rotation.y;
    this.at = 0;
    this.leaves.forEach((leaf) => leaf.bend(0));
    this.pan = this.panAt(0);
    this.mode = 'book';
    this.offer();
    const rest = this.bookRest, up = new THREE.Vector3(0, 1, 0), away = this.away(rest.face);
    root.add(book);
    sfx.flap();
    await host.tween(0.62, (t) => {
      const e = ease(t), pop = Math.sin(Math.PI * t) * 0.07;
      this.set(book, { at: from.at.clone().lerp(rest.at, e).addScaledVector(up, pop), scale: THREE.MathUtils.lerp(from.scale * 0.45, rest.scale, e), face: rest.face });
      this.slide(book, rest.face);
      box.position.copy(from.at).addScaledVector(up, -0.5 * e * e).addScaledVector(away, 0.35 * e);
      box.scale.setScalar(size * (1 - 0.6 * e));
      box.rotation.y = side + e * 0.5;
    });
    if (turn !== this.turn) return;
    box.removeFromParent();
    this.moving = this.flying = false;
    host.changed();
    this.tell();
  }

  /** 說明書收回盒子裡。 */
  private async tuck(): Promise<void> {
    const { host, root, book, box } = this, turn = this.turn;
    if (!book || !box || this.moving) return;
    this.moving = this.flying = true;
    this.mode = 'box';
    this.offer();
    sfx.flap();
    root.add(box);
    this.angle = this.goal = this.spin = 0;
    const to = this.boxRest, at = book.position.clone(), size = book.scale.x, up = new THREE.Vector3(0, 1, 0), away = this.away(to.face), bends = this.leaves.map((leaf) => leaf.turn);
    await host.tween(0.5, (t) => {
      const e = ease(t);
      book.position.copy(at).lerp(to.at, e);
      book.scale.setScalar(size * (1 - 0.97 * e));
      this.leaves.forEach((leaf, i) => leaf.bend(bends[i] * (1 - e)));
      this.set(box, { at: to.at.clone().addScaledVector(up, -0.5 * (1 - e) ** 2).addScaledVector(away, 0.35 * (1 - e)), scale: to.scale * (0.4 + 0.6 * e), face: to.face });
    });
    if (turn !== this.turn) return;
    book.removeFromParent();
    this.phase = 0;
    this.moving = this.flying = false;
    host.changed();
  }

  /** 直接消失，不演動畫（離開房間、開始別的遊戲）。 */
  drop(): void {
    this.turn++;
    this.mode = 'none';
    this.moving = this.flying = false;
    this.root.removeFromParent();
    this.root.clear();
    for (const thing of this.used.splice(0)) thing.dispose();
    this.contents?.picture?.close();
    this.contents = this.box = this.book = null;
    this.leaves = [];
    this.pages = [];
  }

  // ===== 選項 =====

  private offer(): void { this.choose(); this.floor = this.host.hud.offerTop; }

  private choose(): void {
    const { host: { hud }, contents, at, spread, pages } = this;
    if (!contents) return;
    const { facts } = contents;
    if (this.mode === 'box') {
      hud.showOffer(facts.title, playRecord(facts).line, [
        { text: '翻開說明書', primary: true, run: () => { void this.read(); } },
        { text: this.behind ? '翻回正面' : '翻到背面', run: () => this.flip() },
        { text: '收起來', run: () => { void this.shut(); } },
      ], 'hand');
      return;
    }
    const seen = pagesAt(at, spread, pages.length).map((page) => page + 1);
    hud.showOffer('說明書', `第 ${seen.join('、')} 頁，共 ${pages.length} 頁`, [
      { text: '上一頁', disabled: at === 0, run: () => this.leaf(-1) },
      { text: '下一頁', primary: true, disabled: at === pages.length - 1, run: () => this.leaf(1) },
      { text: '合上', run: () => { void this.tuck(); } },
    ], 'hand');
  }

  /** 紙上寫的內容也唸給看不到畫面的人聽。 */
  private tell(): void {
    const words = pagesAt(this.at, this.spread, this.pages.length).map((at) => { const { heading, rows, text } = this.pages[at]; return [heading, ...rows.map((row) => row.join('：')), ...text].filter(Boolean).join('，'); });
    this.host.hud.announce(words.join('。'));
  }

  private get behind(): boolean { return Math.abs(Math.round(this.goal / Math.PI)) % 2 === 1; }

  private flip(way = 1): void {
    if (this.mode !== 'box' || this.moving) return;
    this.goal += Math.PI * way;
    sfx.flap();
    this.offer();
  }

  /** 翻一頁。一次看一頁時，有時只要往旁邊移，不用翻。 */
  private leaf(way: 1 | -1): void {
    if (this.mode !== 'book' || this.moving) return;
    const next = nextPage(this.at, way, this.spread, this.pages.length);
    if (next === this.at) return;
    void this.goTo(next);
  }

  private async goTo(next: number): Promise<void> {
    const { leaves, host } = this, before = this.leaves.map((leaf) => leaf.turn), sheets = turned(next), from = this.pan, { turn } = this;
    const flips = before.some((value, i) => value !== (i < sheets ? 1 : 0));
    this.at = next;
    this.moving = true;
    this.offer();
    if (flips) { sfx.flap(); thump(8); }
    const pan = this.panAt(next);
    await host.tween(flips ? 0.62 : 0.3, (t) => {
      const e = ease(t);
      leaves.forEach((leaf, i) => { const goal = i < sheets ? 1 : 0; if (before[i] !== goal) leaf.bend(THREE.MathUtils.lerp(before[i], goal, e)); });
      this.pan = THREE.MathUtils.lerp(from, pan, e);
    });
    if (turn !== this.turn) return;
    this.moving = false;
    this.tell();
  }

  // ===== 操作 =====

  /** 退一步：說明書收回盒子，盒子換回卡帶。 */
  back(): void { if (this.mode === 'book') void this.tuck(); else if (this.mode === 'box') void this.shut(); }

  /** 方向鍵左右：說明書翻頁，盒子翻面。 */
  arrow(way: 1 | -1): void { if (this.mode === 'book') this.leaf(way); else this.flip(way); }

  /** Enter：盒子是打開說明書，說明書是下一頁（最後一頁就合上）。 */
  enter(): void { if (this.mode === 'box') void this.read(); else if (this.at === this.pages.length - 1) void this.tuck(); else this.leaf(1); }

  /** 拖曳：盒子跟著轉；說明書放手時才翻頁。 */
  drag(amount: number): void { if (this.mode === 'box' && !this.moving) this.spin += amount; }

  /** @param swipe 手指總共往右滑了畫面寬的幾倍；沒有拖曳就是 null @param x 點在畫面左邊算起的幾分之幾 */
  release(swipe: number | null, x: number, ray: THREE.Ray): void {
    if (this.moving) return;
    if (this.mode === 'box') {
      if (swipe === null) { if (this.box && ray.intersectsBox(new THREE.Box3().setFromObject(this.box))) this.flip(); return; }
      // 轉過頭就停在那一面。
      const total = this.angle + this.spin, was = this.behind;
      this.angle = total;
      this.spin = 0;
      this.goal = Math.round(total / Math.PI) * Math.PI;
      if (this.behind !== was) this.offer();
      return;
    }
    if (swipe !== null) { if (Math.abs(swipe) > 0.06) this.leaf(swipe < 0 ? 1 : -1); return; }
    if (this.book && ray.intersectsBox(new THREE.Box3().setFromObject(this.book))) this.leaf(x < 0.5 ? -1 : 1);
  }

  private slide(book: THREE.Group, face: number): void { book.position.addScaledVector(new THREE.Vector3(Math.cos(face), 0, -Math.sin(face)), this.pan * PAGE_ASPECT * book.scale.x); }

  /** 視窗改變時重新擺好；直拿和橫拿看的頁數不一樣，說明也要換。 */
  follow(): void {
    if (!this.open || this.moving) return;
    if (this.mode === 'book') {
      // 橫拿時一次看兩頁，停在左邊那一頁。
      if (this.spread && this.at && this.at < this.pages.length - 1) this.at = turned(this.at) * 2 - 1;
      this.pan = this.panAt(this.at);
    }
    this.offer();
  }

  /** @returns 手上還有東西 */
  update(dt: number, dragging: boolean): boolean {
    if (!this.open) return false;
    this.phase += dt;
    const { box, book, host } = this;
    if (this.mode === 'box' && box && !this.flying) {
      const rest = this.boxRest;
      if (!dragging) this.spin *= Math.exp(-dt * 3);
      this.angle = host.calm() ? this.goal : this.goal + (this.angle - this.goal) * Math.exp(-dt * 8);
      this.set(box, rest);
      box.rotation.y = rest.face + this.angle + this.spin + (host.calm() ? 0 : Math.sin(this.phase * 0.9) * 0.1);
    } else if (this.mode === 'book' && book && !this.flying) {
      const rest = this.bookRest;
      this.set(book, rest);
      this.slide(book, rest.face);
    }
    return true;
  }

  dispose(): void { this.drop(); }
}
