/**
 * 回憶牆：軟木板上的拍立得。相紙是平面圖片，軟木板、外框和圖釘都是 3D Builds 的零件。
 * 所有照片畫在同一張圖上、一次畫完；拿到眼前的那張另外畫一份清晰的。
 * 會動的照片（photo-film.ts）只在相紙的畫面上再疊一小塊。
 */
import * as THREE from 'three';
import type { RomInfo } from '../app/types';
import { shortTitle } from './cartridges';
import { playedText } from './coins';
import type { RoomLighting } from './lighting';
import { patchBakedLight } from './materials';
import { breathe, type FigureModel, type Vec3 } from './models';
import { Film, WallFilms, wallPaper } from './photo-film';
import { type Photo, PHOTO_LIMIT } from './photo-store';
import { makeCanvas, SOLID } from './textures';

const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
/** 相紙的大小（公尺），以及四周留給影子的空白。 */
export const PAPER = { w: 0.204, h: 0.196 } as const;
/** 相紙上放畫面的那一塊，以及它的中心比相紙的中心高多少；白邊下面留得比較寬。 */
const PICTURE = { w: PAPER.w * 0.9, h: PAPER.w * 0.675, up: PAPER.h / 2 - PAPER.w * (0.05 + 0.675 / 2) } as const;
const EDGE = 0.022;
const COLUMNS = 6, ROWS = Math.ceil(PHOTO_LIMIT / COLUMNS);
const PITCH = { x: 0.24, y: 0.258 } as const;
const PINS = ['#d8322f', '#f0b21c', '#2b76c9', '#2f9e5b', '#efe9dc'];

export interface CorkAnchor { center: Vec3; w: number; h: number }

/** 直式的街機畫面不裁切，兩旁留黑。 */
const fitPicture = (aspect: number) => { const h = Math.min(PICTURE.h, PICTURE.w / aspect); return { w: h * aspect, h }; };

/**
 * 牆上一塊長方形的四個角，從左下開始逆時針；從房間裡看過去，右邊是 +z、上面是 +y。
 * @param up 中心比照片的中心高多少
 */
function wallCorners(x: number, { y, z }: THREE.Vector3, tilt: number, w: number, h: number, up = 0): THREE.Vector3[] {
  const cos = Math.cos(tilt), sin = Math.sin(tilt);
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([right, rise]) => new THREE.Vector3(x, y + right / 2 * sin + (up + rise / 2) * cos, z + right / 2 * cos - (up + rise / 2) * sin));
}

const seed = (n: number) => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };

export function photoDate(at: number): string {
  const date = new Date(at);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** 一張相紙：白邊、遊戲畫面，下面用筆寫上片名和日期。 */
function drawPaper(c: CanvasRenderingContext2D, x: number, y: number, scale: number, title: string, caption: string, picture: ImageBitmap | null): void {
  const w = PAPER.w * scale, h = PAPER.h * scale, side = (w - PICTURE.w * scale) / 2, top = side, pw = PICTURE.w * scale, ph = PICTURE.h * scale;
  const paper = c.createLinearGradient(x, y, x, y + h);
  paper.addColorStop(0, '#f7f3ea');
  paper.addColorStop(1, '#ebe5d8');
  c.fillStyle = paper;
  c.fillRect(x, y, w, h);
  c.fillStyle = '#15151a';
  c.fillRect(x + side, y + top, pw, ph);
  if (picture) {
    const fit = fitPicture(picture.width / picture.height), iw = fit.w * scale, ih = fit.h * scale;
    // 放大很多才保留像素的邊緣；只放大一點點時，不平滑反而會粗細不一。
    c.imageSmoothingEnabled = iw < picture.width * 2;
    c.imageSmoothingQuality = 'high';
    c.drawImage(picture, x + side + (pw - iw) / 2, y + top + (ph - ih) / 2, iw, ih);
    c.imageSmoothingEnabled = true;
  }
  c.fillStyle = '#3a332c';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const write = (text: string, size: number, weight: number, at: number) => {
    c.font = `${weight} ${size}px ${FONT}`;
    const fit = Math.min(1, pw / c.measureText(text).width);
    c.font = `${weight} ${size * fit}px ${FONT}`;
    c.fillText(text, x + w / 2, at);
  };
  const rest = h - top - ph;
  write(title, rest * 0.42, 700, y + top + ph + rest * 0.36);
  c.globalAlpha = 0.72;
  write(caption, rest * 0.27, 500, y + top + ph + rest * 0.74);
  c.globalAlpha = 1;
}

/** 帶得走的那一份，遊戲畫面有幾個像素寬：常見的 160、256、320 都剛好放大整數倍。 */
const PRINT_WIDTH = 1280;

const develop = (photo: Photo) => createImageBitmap(new Blob([photo.bytes], { type: photo.type })).catch(() => null);

/** 把一張照片印成圖檔：和牆上那張一樣，只是更清楚，日期也寫上年份。 */
export async function printPhoto(photo: Photo, title: string): Promise<Blob | null> {
  const scale = PRINT_WIDTH / 0.9 / PAPER.w, [canvas, c] = makeCanvas(Math.round(PAPER.w * scale), Math.round(PAPER.h * scale), SOLID);
  const picture = await develop(photo);
  drawPaper(c, 0, 0, scale, title, `${new Date(photo.at).getFullYear()} 年 ${photoDate(photo.at)}　${playedText(photo.seconds)}`, picture);
  picture?.close();
  return new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.93); });
}

interface Item { photo: Photo | null; title: string; at: THREE.Vector3; turn: number }

export class PhotoWall {
  readonly group = new THREE.Group();
  readonly films: WallFilms;
  items: Item[] = [];
  private readonly atlas: THREE.CanvasTexture;
  private readonly context: CanvasRenderingContext2D;
  private readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly pins: THREE.InstancedMesh[] = [];
  /** 一公尺在圖上佔幾個像素。 */
  private readonly scale: number;
  private readonly cell: { w: number; h: number };
  private turn = 0;
  private hidden = -1;

  constructor(private readonly cork: CorkAnchor, pin: FigureModel | undefined, private readonly lighting: RoomLighting, small: boolean) {
    this.scale = small ? 760 : 1180;
    this.cell = { w: Math.round((PAPER.w + EDGE * 2) * this.scale), h: Math.round((PAPER.h + EDGE * 2) * this.scale) };
    const [canvas, context] = makeCanvas(this.cell.w * COLUMNS, this.cell.h * ROWS);
    this.context = context;
    this.atlas = new THREE.CanvasTexture(canvas);
    this.atlas.colorSpace = THREE.SRGBColorSpace;
    this.atlas.anisotropy = 8;
    const geometry = new THREE.BufferGeometry(), count = PHOTO_LIMIT * 4, normal = new Int8Array(count * 4), bake = new Float32Array(count * 4), index: number[] = [];
    // 面向房間內側（-x）。
    for (let i = 0; i < count; i++) { normal[i * 4] = -127; bake[i * 4 + 3] = 1; }
    for (let i = 0; i < PHOTO_LIMIT; i++) index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
    geometry.setAttribute('aBake', new THREE.BufferAttribute(bake, 4));
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    geometry.setIndex(index);
    this.mesh = new THREE.Mesh(geometry, wallPaper(this.atlas));
    this.mesh.frustumCulled = false;
    this.lighting.register(geometry);
    this.films = new WallFilms(small ? 1 : 3, this.atlas, lighting, (index, aspect) => {
      const { at, turn } = this.items[index], { w, h } = fitPicture(aspect);
      return { corners: wallCorners(at.x - 0.0006, at, turn, w, h, PICTURE.up), size: { width: Math.round(w * this.scale), height: Math.round(h * this.scale) } };
    });
    this.group.add(this.mesh, this.films.group);
    for (const part of pin?.parts ?? []) {
      const own = part.geometry.clone(), light = own.getAttribute('aBake').array as Float32Array, metal = part.finish === 'metal';
      own.deleteAttribute('color');
      for (let i = 0; i < light.length; i += 4) light.set([0.3, 0.28, 0.25], i);
      const look = new THREE.MeshStandardMaterial({ roughness: metal ? 0.35 : 0.4, metalness: metal ? 0.8 : 0 });
      patchBakedLight(look, 0.7, 0.95);
      const pins = new THREE.InstancedMesh(own, look, PHOTO_LIMIT);
      pins.count = 0;
      // 顏色的位置先放好：有沒有顏色是兩種著色器，貼照片時才加就得重新編譯。
      pins.setColorAt(0, new THREE.Color('#ffffff'));
      pins.frustumCulled = false;
      pins.userData.metal = metal;
      this.pins.push(pins);
      this.group.add(pins);
    }
  }

  /** 換上目前的照片（由新到舊）。 */
  async show(photos: Photo[], find: (file: string) => RomInfo | undefined): Promise<void> {
    const turn = ++this.turn;
    const pictures = await Promise.all(photos.map(develop));
    if (turn !== this.turn) { for (const picture of pictures) picture?.close(); return; }
    const { cork: { center }, context: c, scale, cell } = this, front = center[0] - 0.0016;
    const list = photos.map((photo) => { const rom = find(photo.file); return { photo, title: rom ? shortTitle(rom) : '不在架上的遊戲' }; });
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    const place = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute, uv = this.mesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
    // 還沒有照片時，貼一張便條說明。
    const cards: Array<{ photo: Photo | null; title: string }> = list.length ? list : [{ photo: null, title: '玩過的遊戲會貼在這裡' }];
    const items: Item[] = [];
    for (const [i, { photo, title }] of cards.entries()) {
      const key = photo ? Math.abs(photo.id) + 1 : 3, column = i % COLUMNS, row = Math.floor(i / COLUMNS), empty = !photo;
      const at = new THREE.Vector3(front, empty ? center[1] + 0.05 : center[1] + ((ROWS - 1) / 2 - row) * PITCH.y + (seed(key + 0.4) - 0.5) * 0.012, empty ? center[2] : center[2] + (column - (COLUMNS - 1) / 2) * PITCH.x + (seed(key) - 0.5) * 0.014);
      const tilt = (seed(key + 0.7) - 0.5) * 0.11, x = column * cell.w, y = row * cell.h, m = EDGE * scale;
      c.save();
      c.shadowColor = 'rgba(20, 10, 4, .62)';
      c.shadowBlur = m * 0.55;
      c.shadowOffsetY = m * 0.28;
      c.fillStyle = '#fff';
      c.fillRect(x + m, y + m, PAPER.w * scale, PAPER.h * scale);
      c.restore();
      if (photo) drawPaper(c, x + m, y + m, scale, title, `${photoDate(photo.at)}　${playedText(photo.seconds)}`, pictures[i]);
      else this.drawNote(x + m, y + m);
      wallCorners(front - i * 0.00002, at, tilt, PAPER.w + EDGE * 2, PAPER.h + EDGE * 2).forEach((corner, n) => {
        place.setXYZ(i * 4 + n, corner.x, corner.y, corner.z);
        uv.setXY(i * 4 + n, (x + (n === 1 || n === 2 ? cell.w - 0.5 : 0.5)) / c.canvas.width, 1 - (y + (n < 2 ? cell.h - 0.5 : 0.5)) / c.canvas.height);
      });
      items.push({ photo, title, at, turn: tilt });
      // 照片多的時候分幾幀畫；中途又有新的照片要貼，就讓新的那一次從頭畫。
      if (i % 6 === 5) await breathe();
      if (turn !== this.turn) break;
    }
    for (const picture of pictures) picture?.close();
    if (turn !== this.turn) return;
    this.items = items;
    this.films.show(items.map(({ photo }) => photo));
    place.needsUpdate = uv.needsUpdate = this.atlas.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, cards.length * 6);
    this.lighting.refresh(this.mesh.geometry);
    this.hidden = -1;
    this.placePins();
  }

  private drawNote(x: number, y: number): void {
    const { context: c, scale } = this, w = PAPER.w * scale, h = PAPER.h * scale;
    c.fillStyle = '#ffe98f';
    c.fillRect(x, y, w, h);
    c.fillStyle = '#4a3a14';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `800 ${w * 0.125}px ${FONT}`;
    ['玩過的遊戲', '會貼在這裡'].forEach((line, i) => c.fillText(line, x + w / 2, y + h * (0.38 + i * 0.2), w * 0.9));
    c.font = `500 ${w * 0.075}px ${FONT}`;
    c.fillText('先去玩一款吧', x + w / 2, y + h * 0.8, w * 0.9);
  }

  private placePins(): void {
    const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), turn = new THREE.Quaternion(), color = new THREE.Color(), size = new THREE.Vector3();
    for (const pins of this.pins) {
      this.items.forEach(({ at, turn: tilt, photo }, i) => {
        const up = PAPER.h / 2 - 0.011, key = photo ? Math.abs(photo.id) + 1 : 3;
        position.set(at.x + 0.003, at.y + up * Math.cos(tilt), at.z - up * Math.sin(tilt));
        // 圖釘的模型朝上，轉成從牆面指向房間；每一根歪一點點。
        turn.setFromEuler(new THREE.Euler((seed(key + 2) - 0.5) * 0.35, 0, Math.PI / 2 + (seed(key + 3) - 0.5) * 0.3));
        matrix.compose(position, turn, size.setScalar(i === this.hidden ? 0 : 0.8));
        pins.setMatrixAt(i, matrix);
        if (!pins.userData.metal) pins.setColorAt(i, color.set(PINS[Math.floor(seed(key + 5) * PINS.length)]));
      });
      pins.count = this.items.length;
      pins.instanceMatrix.needsUpdate = true;
      if (pins.instanceColor) pins.instanceColor.needsUpdate = true;
    }
  }

  /** 拿下來的那張先從牆上消失；-1 代表全部都在。 */
  hide(index: number): void {
    if (this.hidden === index) return;
    const { geometry } = this.mesh, order = geometry.getIndex()!;
    const show = (i: number, on: boolean) => { if (i >= 0) [0, 1, 2, 0, 2, 3].forEach((corner, n) => order.setX(i * 6 + n, i * 4 + (on ? corner : 0))); };
    show(this.hidden, true);
    show(index, false);
    this.films.stop(index);
    order.needsUpdate = true;
    this.hidden = index;
    this.placePins();
  }

  /** 視線指到哪一張；沒有就 -1。 */
  aim(ray: THREE.Ray): number {
    const at = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(-1, 0, 0), this.cork.center[0]), new THREE.Vector3());
    if (!at) return -1;
    return this.items.findIndex(({ photo, at: { y, z } }) => photo && Math.abs(at.z - z) < PAPER.w * 0.55 && Math.abs(at.y - y) < PAPER.h * 0.55);
  }

  /** 拿到眼前的那張：正面朝 +z、中心在原點。film 是它的動態，舊的照片沒有。 */
  async single(index: number, studio: THREE.Texture): Promise<{ group: THREE.Group; film: Film | null; dispose(): void } | null> {
    const item = this.items[index];
    if (!item?.photo) return null;
    const { photo } = item, scale = 4200, [canvas, c] = makeCanvas(Math.round(PAPER.w * scale), Math.round(PAPER.h * scale), SOLID);
    const [picture, film] = await Promise.all([develop(photo), Film.open(photo.reel)]);
    drawPaper(c, 0, 0, scale, item.title, `${photoDate(photo.at)}　${playedText(photo.seconds)}`, picture);
    picture?.close();
    const map = new THREE.CanvasTexture(canvas), back = new THREE.MeshStandardMaterial({ color: '#26262b', roughness: 0.6, envMap: studio }), used: Array<{ dispose(): void }> = [map, back];
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    patchBakedLight(back, 0.5, 0.9);
    const sheet = (w: number, h: number, material: THREE.MeshStandardMaterial) => {
      const geometry = new THREE.PlaneGeometry(w, h), light = new Float32Array(16);
      for (let i = 0; i < 4; i++) light.set([0.62, 0.6, 0.56, 1], i * 4);
      geometry.setAttribute('aBake', new THREE.BufferAttribute(light, 4));
      used.push(geometry);
      return new THREE.Mesh(geometry, material);
    };
    const glossy = (texture: THREE.Texture) => {
      const material = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.4, envMap: studio, envMapIntensity: 0.6 });
      patchBakedLight(material, 0.5, 0.98);
      used.push(material);
      return material;
    };
    const group = new THREE.Group(), behind = sheet(PAPER.w, PAPER.h, back);
    // 背面是另一張轉過去的紙，和手上的卡帶共用著色器。
    behind.rotation.y = Math.PI;
    group.add(sheet(PAPER.w, PAPER.h, glossy(map)), behind);
    if (film) {
      const { w, h } = fitPicture(film.aspect), moving = sheet(w, h, glossy(film.texture));
      moving.position.set(0, PICTURE.up, 0.0004);
      group.add(moving);
      used.push(film);
    }
    return { group, film, dispose: () => { group.removeFromParent(); for (const thing of used) thing.dispose(); } };
  }

  /** 換燈光後，圖釘的底光跟著房間走。 */
  relight(): void {
    const color = this.lighting.sample(this.cork.center[0] - 0.05, this.cork.center[1], this.cork.center[2], -1, 0, 0, new THREE.Color());
    for (const { geometry } of this.pins) {
      const attribute = geometry.getAttribute('aBake') as THREE.BufferAttribute, light = attribute.array as Float32Array;
      for (let i = 0; i < light.length; i += 4) light.set([color.r + 0.05, color.g + 0.05, color.b + 0.05], i);
      attribute.needsUpdate = true;
    }
  }

  dispose(): void {
    this.turn++;
    this.group.removeFromParent();
    this.films.dispose();
    this.atlas.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    for (const pins of this.pins) { pins.geometry.dispose(); (pins.material as THREE.Material).dispose(); pins.dispose(); }
  }
}
