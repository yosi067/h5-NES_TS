/**
 * 播放會動的照片：很快地倒回去，把最後幾秒播一遍，再停在原本那張照片上。
 * 頭尾都是同一格，所以和牆上不動的照片接起來看不出接縫。
 */
import * as THREE from 'three';
import type { RoomLighting } from './lighting';
import { patchBakedLight } from './materials';
import type { Reel } from './photo-camera';
import type { Photo } from './photo-store';
import { makeCanvas, SOLID } from './textures';

/** 倒回去用幾秒、播完停幾秒。 */
const BACK = 0.5, HOLD = 1.6;
/** 走到牆前面過幾秒才開始動；下一張隔幾秒接著動；動完一張至少歇幾秒。 */
const SETTLE = 1.6, STAGGER = 1.5, PAUSE = 1;

/** 近看的照片，畫面最多放大到幾個像素寬。 */
const CLOSE = 640;

interface Size { width: number; height: number }

/** 第幾秒要放哪一格；播完以後一直是最後一格。 */
export function frameAt(seconds: number, frames: number, fps: number): number {
  const last = frames - 1;
  return seconds < BACK ? Math.round(last * (1 - seconds / BACK)) : Math.min(last, Math.floor((seconds - BACK) * fps));
}

export class Film {
  readonly texture: THREE.CanvasTexture;
  private readonly context: CanvasRenderingContext2D;
  private readonly w: number;
  private readonly h: number;
  private seconds = Infinity;
  private shown = -1;

  private constructor(private readonly sheet: ImageBitmap, private readonly reel: Reel, size?: Size) {
    const w = this.w = sheet.width / reel.columns, h = this.h = sheet.height / Math.ceil(reel.frames / reel.columns);
    // 拿近看的時候，像素放大整數倍才銳利。
    const zoom = Math.max(1, Math.floor(CLOSE / w)), [canvas, context] = makeCanvas(size?.width ?? w * zoom, size?.height ?? h * zoom, SOLID);
    context.imageSmoothingEnabled = Boolean(size);
    context.imageSmoothingQuality = 'high';
    this.context = context;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.advance(0);
  }

  /**
   * 舊的照片沒有動態，圖檔壞掉也當作沒有。
   * @param size 畫成多大；沒有給就是拿在手上近看用的
   */
  static async open(reel: Reel | undefined, size?: Size): Promise<Film | null> {
    if (!reel) return null;
    const sheet = await createImageBitmap(new Blob([reel.bytes], { type: reel.type })).catch(() => null);
    return sheet && new Film(sheet, reel, size);
  }

  get aspect(): number { return this.reel.aspect; }

  /** 停在最後一格了。 */
  get over(): boolean { return this.seconds >= BACK + this.reel.frames / this.reel.fps + HOLD; }

  play(): void { this.seconds = 0; }

  /** 直接回到原本那張照片。 */
  finish(): void { this.seconds = Infinity; this.advance(0); }

  advance(dt: number): void {
    this.seconds += dt;
    const { reel: { frames, fps, columns }, w, h, context: c } = this, frame = frameAt(this.seconds, frames, fps);
    if (frame === this.shown) return;
    this.shown = frame;
    c.drawImage(this.sheet, frame % columns * w, Math.floor(frame / columns) * h, w, h, 0, 0, c.canvas.width, c.canvas.height);
    this.texture.needsUpdate = true;
  }

  dispose(): void { this.texture.dispose(); this.sheet.close(); }
}

/** 牆上相紙的材質；照片全部貼在一起的那張大圖和會動的那幾塊共用，不必另外編譯著色器。 */
export function wallPaper(map: THREE.Texture): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, roughness: 0.62 });
  patchBakedLight(material, 0.5, 0.95);
  return material;
}

/** 照片的畫面貼在牆上的哪裡。 */
export interface Patch {
  /** 四個角，從左下開始逆時針。 */
  corners: THREE.Vector3[];
  /** 在牆上那張大圖裡佔幾個像素；畫成一樣大，動完接回不動的照片才看不出來。 */
  size: Size;
}

/** 疊在某一張照片上、正在動的畫面；index 是 -1 代表空著。 */
interface Pane { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>; film: Film | null; index: number }

/** 站在回憶牆前面時，照片輪流動起來。 */
export class WallFilms {
  readonly group = new THREE.Group();
  /** 最早開始動的排在最前面。 */
  private readonly panes: Pane[];
  private photos: ReadonlyArray<Photo | null> = [];
  /** 這一輪還沒動過的照片。 */
  private queue: number[] = [];
  private rest = 0;
  private on = false;

  /**
   * @param count 最多幾張同時在動
   * @param blank 還沒有照片在動時先墊著的貼圖
   * @param patch 第幾張照片的畫面在哪裡
   */
  constructor(count: number, blank: THREE.Texture, private readonly lighting: RoomLighting, private readonly patch: (index: number, aspect: number) => Patch) {
    this.panes = Array.from({ length: count }, () => {
      const geometry = new THREE.BufferGeometry(), normal = new Int8Array(16), bake = new Float32Array(16);
      // 面向房間內側（-x）。
      for (let i = 0; i < 4; i++) { normal[i * 4] = -127; bake[i * 4 + 3] = 1; }
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
      geometry.setAttribute('aBake', new THREE.BufferAttribute(bake, 4));
      geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
      geometry.setIndex([0, 1, 2, 0, 2, 3]);
      lighting.register(geometry);
      const mesh = new THREE.Mesh(geometry, wallPaper(blank));
      mesh.visible = mesh.frustumCulled = false;
      // 疊在相紙上面，圖釘後面。
      mesh.renderOrder = 1;
      this.group.add(mesh);
      return { mesh, film: null, index: -1 };
    });
  }

  /** 牆上換了照片。 */
  show(photos: ReadonlyArray<Photo | null>): void {
    for (const pane of this.panes) this.close(pane);
    this.photos = photos;
    this.queue = [];
  }

  /** @param on 正站在牆前面看 @returns 有照片在動，或剛停下來 */
  update(dt: number, on: boolean): boolean {
    const moving = this.panes.some(({ film }) => film);
    if (on && !this.on) this.rest = SETTLE;
    this.on = on;
    for (const pane of this.panes) {
      if (on) pane.film?.advance(dt);
      if (on ? !pane.film?.over : pane.index < 0) continue;
      this.close(pane);
      this.rest = Math.max(this.rest, PAUSE);
    }
    this.rest -= dt;
    const free = this.panes.find(({ index }) => index < 0), next = on && free && this.rest <= 0 ? this.next() : -1;
    if (free && next >= 0) void this.start(free, next);
    return moving;
  }

  private next(): number {
    const ready = (index: number) => Boolean(this.photos[index]?.reel) && this.panes.every((pane) => pane.index !== index);
    // 每張都輪過一次才再來一輪，順序每次不同。
    if (!this.queue.some(ready)) this.queue = this.photos.map((_, i) => i).sort(() => Math.random() - 0.5);
    const at = this.queue.findIndex(ready);
    return at < 0 ? -1 : this.queue.splice(at, 1)[0];
  }

  private async start(pane: Pane, index: number): Promise<void> {
    const photo = this.photos[index];
    this.rest = STAGGER;
    pane.index = index;
    this.panes.push(...this.panes.splice(this.panes.indexOf(pane), 1));
    const { corners, size } = this.patch(index, photo!.reel!.aspect), film = await Film.open(photo!.reel, size);
    // 等的時候照片換了，或被叫停了。
    if (!film || pane.film || pane.index !== index || this.photos[index] !== photo) { film?.dispose(); if (!film && pane.index === index) this.close(pane); return; }
    const { geometry, material } = pane.mesh, place = geometry.getAttribute('position') as THREE.BufferAttribute;
    corners.forEach(({ x, y, z }, i) => place.setXYZ(i, x, y, z));
    place.needsUpdate = true;
    this.lighting.refresh(geometry);
    material.map = film.texture;
    pane.film = film;
    pane.mesh.visible = true;
    film.play();
  }

  private close(pane: Pane): void {
    pane.film?.dispose();
    pane.film = null;
    pane.index = -1;
    pane.mesh.visible = false;
  }

  /** 這一張被拿下來了。 */
  stop(index: number): void { for (const pane of this.panes) if (pane.index === index) this.close(pane); }

  /** 指到哪一張，哪一張就動；都在忙就請最早開始的那張停下來。 */
  glance(index: number): void {
    if (!this.on || !this.photos[index]?.reel || this.panes.some((pane) => pane.index === index)) return;
    const pane = this.panes.find((item) => item.index < 0) ?? this.panes[0];
    this.close(pane);
    void this.start(pane, index);
  }

  dispose(): void {
    for (const pane of this.panes) { this.close(pane); this.lighting.release(pane.mesh.geometry); pane.mesh.geometry.dispose(); pane.mesh.material.dispose(); }
  }
}
