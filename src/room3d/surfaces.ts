/**
 * 表面圖案與窗景的圖片：由 tools/room3d/paint.mjs 預先畫好，和模型同時下載。
 * 全部到齊才組房間，牆面不會先白一下才變成磚。
 */
import * as THREE from 'three';
import { getPublicAssetUrl } from '../app/assets';

/** 每一種表面的一張圖代表幾公尺。 */
export const SURFACE_METERS = { brick: 1.92, concrete: 3.2, wood: 1.4, leather: 0.13, rug: 2.4, cork: 0.5 } as const;
export type SurfaceName = keyof typeof SURFACE_METERS;
export interface Surface { map: THREE.Texture; normalMap?: THREE.Texture; roughnessMap?: THREE.Texture }
/** contact 是接觸陰影圖：R 是環境遮蔽，G、B 是夜裡與白天看得到多少燈光（見 contact-patches.json）。 */
export type Surfaces = Record<SurfaceName, Surface> & { contact: THREE.Texture };

const OPTIONS: ImageBitmapOptions = { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
let flips: Promise<boolean> | null = null;

/** 舊版 Safari 會忽略翻轉的選項；先拿兩個像素試一次。 */
function canFlip(): Promise<boolean> {
  return flips ??= (async () => {
    try {
      const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]), 1, 2), OPTIONS);
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 2;
      const c = canvas.getContext('2d')!;
      c.drawImage(bitmap, 0, 0);
      return c.getImageData(0, 0, 1, 1).data[0] < 128;
    } catch { return false; }
  })();
}

/** 下載一張圖片做成貼圖。圖在背景解開，上傳時才不會卡住畫面。 */
export async function loadPicture(path: string, srgb = true): Promise<THREE.Texture> {
  const response = await fetch(getPublicAssetUrl(path));
  if (!response.ok) throw new Error(`找不到圖片：${path}`);
  const blob = await response.blob();
  let texture: THREE.Texture;
  if (await canFlip()) {
    texture = new THREE.Texture(await createImageBitmap(blob, OPTIONS));
    texture.flipY = false;
  } else {
    const image = new Image();
    image.src = URL.createObjectURL(blob);
    await image.decode();
    URL.revokeObjectURL(image.src);
    texture = new THREE.Texture(image);
  }
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** 圖片上傳到顯示卡後就不再需要原圖，釋放記憶體。 */
export function releaseAfterUpload(texture: THREE.Texture): void {
  texture.onUpdate = () => {
    texture.onUpdate = null;
    const { image } = texture as { image: unknown };
    if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close();
  };
}

export async function loadSurfaces(): Promise<Surfaces> {
  const names = Object.keys(SURFACE_METERS) as SurfaceName[];
  const shadows = loadPicture('assets/room3d/paint/contact.webp', false);
  const entries = await Promise.all(names.map(async (name): Promise<[SurfaceName, Surface]> => {
    const load = async (suffix: string, srgb: boolean) => {
      const texture = await loadPicture(`assets/room3d/paint/${name}${suffix}.webp`, srgb);
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      return texture;
    };
    // 地毯與軟木的起伏看不出差別，只有顏色。
    if (name === 'rug' || name === 'cork') return [name, { map: await load('', true) }];
    const [map, normalMap, roughnessMap] = await Promise.all([load('', true), load('-normal', false), load('-rough', false)]);
    return [name, { map, normalMap, roughnessMap }];
  }));
  const contact = await shadows;
  contact.minFilter = THREE.LinearFilter;
  contact.generateMipmaps = false;
  return { ...Object.fromEntries(entries) as Record<SurfaceName, Surface>, contact };
}
