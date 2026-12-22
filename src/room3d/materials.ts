/**
 * 模型表面材質（finish）→ Three.js 材質，並接上預先烘焙的光與環境遮蔽。
 */
import * as THREE from 'three';
import type { QualityProfile } from './quality';
import {
  BRICK_METERS, CONCRETE_METERS, LEATHER_METERS, RUG_METERS, WOOD_METERS,
  brickTexture, concreteTexture, leatherTexture, rugTexture, woodTexture,
} from './textures';

/** 讓標準材質讀取 aBake：RGB 是烘焙光（直接加進漫射），A 是環境遮蔽。 */
export function patchBakedLight(material: THREE.MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aBake;\nvarying vec4 vBake;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvBake = aBake;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vBake;')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
	reflectedLight.indirectDiffuse *= vBake.a;
	reflectedLight.indirectSpecular *= mix( 0.35, 1.0, vBake.a );
	reflectedLight.directDiffuse *= mix( 0.55, 1.0, vBake.a );
	reflectedLight.indirectDiffuse += vBake.rgb * BRDF_Lambert( material.diffuseContribution );`);
  };
  material.customProgramCacheKey = () => 'room3d-baked';
}

export interface FinishInfo {
  material: THREE.MeshStandardMaterial;
  /** 需要貼圖座標時，一張貼圖代表幾公尺。 */
  meters?: number;
  /** 貼圖本身就是完整顏色（磚、地毯），不再乘上零件顏色。 */
  ownColor?: boolean;
}

export function createFinishes(quality: QualityProfile): (finish: string) => FinishInfo {
  const size = quality.textureSize;
  const cache = new Map<string, FinishInfo>();
  const standard = (parameters: THREE.MeshStandardMaterialParameters) => {
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, ...parameters });
    patchBakedLight(material);
    return material;
  };
  const make: Record<string, () => FinishInfo> = {
    brick: () => ({ material: standard({ ...brickTexture(size), normalScale: new THREE.Vector2(1.1, 1.1) }), meters: BRICK_METERS, ownColor: true }),
    concrete: () => ({ material: standard({ ...concreteTexture(quality.tier === 'high' ? size : 512), normalScale: new THREE.Vector2(0.4, 0.4) }), meters: CONCRETE_METERS, ownColor: true }),
    wood: () => ({ material: standard({ ...woodTexture(size), normalScale: new THREE.Vector2(0.6, 0.6) }), meters: WOOD_METERS }),
    leather: () => ({ material: standard({ ...leatherTexture(Math.min(size, 512)), normalScale: new THREE.Vector2(0.55, 0.55) }), meters: LEATHER_METERS }),
    fabric: () => ({ material: standard({ ...rugTexture(Math.min(size, 512)) }), meters: RUG_METERS, ownColor: true }),
    steel: () => ({ material: standard({ metalness: 0.75, roughness: 0.42 }) }),
    metal: () => ({ material: standard({ metalness: 0.9, roughness: 0.3 }) }),
    gloss: () => ({ material: standard({ metalness: 0.05, roughness: 0.16 }) }),
    plastic: () => ({ material: standard({ metalness: 0, roughness: 0.46 }) }),
    rubber: () => ({ material: standard({ metalness: 0, roughness: 0.82 }) }),
    dark: () => ({ material: standard({ metalness: 0.1, roughness: 0.66 }) }),
    leaf: () => ({ material: standard({ metalness: 0, roughness: 0.55, side: THREE.DoubleSide }) }),
  };
  const alias: Record<string, string> = { darkwood: 'wood', picture: 'plastic', emissive: 'plastic' };
  return (finish) => {
    const key = make[finish] ? finish : alias[finish] ?? 'plastic';
    let info = cache.get(key);
    if (!info) {
      info = make[key]();
      cache.set(key, info);
    }
    return info;
  };
}
