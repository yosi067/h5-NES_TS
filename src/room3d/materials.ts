/**
 * 模型表面材質（finish）→ Three.js 材質，並接上預先烘焙的光與環境遮蔽。
 */
import * as THREE from 'three';
import type { QualityProfile } from './quality';
import {
  BRICK_METERS, CONCRETE_METERS, LEATHER_METERS, RUG_METERS, WOOD_METERS,
  brickTexture, concreteTexture, leatherTexture, rugTexture, woodTexture,
} from './textures';

/** 讓標準材質讀取 aBake：RGB 是烘焙光（直接加進漫射），A 是環境遮蔽。gloss 是反光的比例，ceiling 是亮度上限（越亮壓得越多，直射陽光也不會變成一片白）。 */
export function patchBakedLight(material: THREE.MeshStandardMaterial, gloss = 1, ceiling = 0): void {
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
	reflectedLight.indirectDiffuse += vBake.rgb * BRDF_Lambert( material.diffuseContribution );
	reflectedLight.directSpecular *= ${gloss.toFixed(3)};
	reflectedLight.indirectSpecular *= ${gloss.toFixed(3)};`);
    if (ceiling) {
      limitBrightness(shader, ceiling);
    }
  };
  material.customProgramCacheKey = () => `room3d-baked-${gloss}-${ceiling}`;
}

/** 平滑地壓低亮部，暗部不變。 */
export function limitBrightness(shader: { fragmentShader: string }, ceiling: number): void {
  // 極端角度的反光可能算出負值或無限大，光暈會把它擴散成一大團；先收進合理範圍。
  shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `	outgoingLight = clamp( outgoingLight, vec3( 0.0 ), vec3( 60.0 ) );
	float peak = max( outgoingLight.r, max( outgoingLight.g, outgoingLight.b ) ) / ${ceiling.toFixed(3)};
	outgoingLight *= ( 1.0 - exp( - peak ) ) / max( peak, 1e-4 );
#include <opaque_fragment>`);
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
  // 上限略低於光暈門檻：會發光暈的只有燈，不會是反光。
  const standard = (parameters: THREE.MeshStandardMaterialParameters, ceiling = 1) => {
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, ...parameters });
    patchBakedLight(material, 1, ceiling);
    return material;
  };
  const make: Record<string, () => FinishInfo> = {
    brick: () => ({ material: standard({ ...brickTexture(size), normalScale: new THREE.Vector2(1.1, 1.1) }, 1.5), meters: BRICK_METERS, ownColor: true }),
    concrete: () => ({ material: standard({ ...concreteTexture(quality.tier === 'high' ? size : 512), normalScale: new THREE.Vector2(0.4, 0.4) }, 1.5), meters: CONCRETE_METERS, ownColor: true }),
    wood: () => ({ material: standard({ ...woodTexture(size), normalScale: new THREE.Vector2(0.6, 0.6) }), meters: WOOD_METERS }),
    leather: () => ({ material: standard({ ...leatherTexture(Math.min(size, 512)), normalScale: new THREE.Vector2(0.4, 0.4) }), meters: LEATHER_METERS }),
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
