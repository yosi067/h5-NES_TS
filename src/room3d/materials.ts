/**
 * 模型表面材質（finish）→ Three.js 材質，並接上預先烘焙的光與環境遮蔽。
 */
import * as THREE from 'three';
import contactSheet from './contact-patches.json';
import { SURFACE_METERS, type SurfaceName, type Surfaces } from './surfaces';

/** 大片的磚牆與地板再疊一層公尺級的深淺，圖案重複的地方才看不出來。 */
const MACRO = `
	vec2 broadAt = vMapUv * 0.43, broadCell = floor( broadAt ), broadMix = fract( broadAt );
	broadMix *= broadMix * ( 3.0 - 2.0 * broadMix );
	#define BROAD( o ) fract( sin( dot( broadCell + o, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 )
	diffuseColor.rgb *= 0.84 + 0.32 * mix( mix( BROAD( vec2( 0.0 ) ), BROAD( vec2( 1.0, 0.0 ) ), broadMix.x ), mix( BROAD( vec2( 0.0, 1.0 ) ), BROAD( vec2( 1.0 ) ), broadMix.x ), broadMix.y );`;

/** 接觸陰影：地板、牆面與桌面的陰影不看頂點，改看預先算好的圖，傢俱才會穩穩站著。 */
export interface Contact {
  map: THREE.Texture;
  /** 0 是夜裡的燈光，1 是白天的天光。 */
  daylight: { value: number };
  /** 只處理這種材質的平面。 */
  finish: string;
}

/** 找出這個像素落在陰影圖的哪一塊；不在任何一塊上就維持 -1。 */
function contactLookup(finish: string): string {
  const real = (value: number) => value.toFixed(4), [width, height] = contactSheet.size;
  return contactSheet.patches.filter((patch) => patch.finish === finish).map(({ normal, level, min, max, at: [left, top, w, h] }) => {
    const [side, axis] = normal, [u, v] = axis === 'y' ? 'xz' : axis === 'z' ? 'xy' : 'zy';
    return `
	if ( ${side} vFace.${axis} > 0.9 && abs( vSpot.${axis} - ( ${real(level)} ) ) < 0.004 ) {
		vec2 along = ( vSpot.${u}${v} - vec2( ${real(min[0])}, ${real(min[1])} ) ) / vec2( ${real(max[0] - min[0])}, ${real(max[1] - min[1])} );
		if ( along == clamp( along, - 0.02, 1.02 ) ) contactAt = ( vec2( ${real(left)}, ${real(top)} ) + clamp( along, 0.0, 1.0 ) * vec2( ${real(w)}, ${real(h)} ) ) / vec2( ${real(width)}, ${real(height)} );
	}`;
  }).join('');
}

/** 頂點的遮蔽已經乘在烘焙光裡（見 lighting.ts 的 block），先還原再換成細緻的。 */
const contactShading = (finish: string) => `
	vec2 contactAt = vec2( - 1.0 );${contactLookup(finish)}
	if ( contactAt.x >= 0.0 ) {
		vec3 contact = textureLod( tContact, vec2( contactAt.x, 1.0 - contactAt.y ), 0.0 ).rgb;
		// 空曠的地方維持原樣，越靠近東西壓得越深。
		contact.r = pow( min( 1.0, contact.r * 1.06 ), 1.9 );
		glow *= ( 0.25 + 0.75 * contact.r ) / ( 0.25 + 0.75 * open ) * mix( 0.36, 1.0, mix( contact.g, contact.b, daylight ) );
		reflectedLight.directDiffuse *= mix( 0.6, 1.0, contact.r );
		open = contact.r;
	}`;

/**
 * 讓標準材質讀取 aBake：RGB 是烘焙光（直接加進漫射），A 是環境遮蔽。gloss 是反光的比例，ceiling 是亮度上限（越亮壓得越多，直射陽光也不會變成一片白）。
 * 這兩個數字用參數傳進去，不寫死在程式裡：數字不同的材質仍然共用同一支著色器，第一次出現時就不必等編譯。
 */
export function patchBakedLight(material: THREE.MeshStandardMaterial, gloss = 1, ceiling = 0, macro = false, contact: Contact | null = null): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uGloss: { value: gloss }, uCeiling: { value: ceiling }, ...(contact ? { tContact: { value: contact.map }, daylight: contact.daylight } : {}) });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 aBake;\nvarying vec4 vBake;${contact ? '\nvarying vec3 vSpot;\nvarying vec3 vFace;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n\tvBake = aBake;${contact ? '\n\tvSpot = ( modelMatrix * vec4( position, 1.0 ) ).xyz;\n\tvFace = normal;' : ''}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec4 vBake;\nuniform float uGloss;\nuniform float uCeiling;${contact ? '\nvarying vec3 vSpot;\nvarying vec3 vFace;\nuniform sampler2D tContact;\nuniform float daylight;' : ''}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
	float open = vBake.a;
	vec3 glow = vBake.rgb;${contact ? contactShading(contact.finish) : ''}
	reflectedLight.indirectDiffuse *= open;
	reflectedLight.indirectSpecular *= mix( 0.35, 1.0, open );
	reflectedLight.directDiffuse *= mix( 0.55, 1.0, open );
	reflectedLight.indirectDiffuse += glow * BRDF_Lambert( material.diffuseContribution );
	reflectedLight.directSpecular *= uGloss;
	reflectedLight.indirectSpecular *= uGloss;`);
    if (ceiling) limitBrightness(shader, 'uCeiling');
    if (macro) shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>${MACRO}`);
  };
  material.customProgramCacheKey = () => `room3d-baked-${ceiling > 0}-${macro}-${contact?.finish ?? ''}`;
}

/** 平滑地壓低亮部，暗部不變。@param ceiling 著色器裡的數字或參數名稱 */
export function limitBrightness(shader: { fragmentShader: string }, ceiling: string): void {
  // 極端角度的反光可能算出負值或無限大，光暈會把它擴散成一大團；先收進合理範圍。
  shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `	outgoingLight = clamp( outgoingLight, vec3( 0.0 ), vec3( 60.0 ) );
	float peak = max( outgoingLight.r, max( outgoingLight.g, outgoingLight.b ) ) / ${ceiling};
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

export function createFinishes(surfaces: Surfaces, daylight: { value: number }): (finish: string) => FinishInfo {
  const cache = new Map<string, FinishInfo>();
  const contactOf = (finish: string): Contact | null => (contactSheet.patches.some((patch) => patch.finish === finish) ? { map: surfaces.contact, daylight, finish } : null);
  // 上限略低於光暈門檻：會發光暈的只有燈，不會是反光。
  const standard = (parameters: THREE.MeshStandardMaterialParameters, ceiling = 1, macro = false, contact: Contact | null = null) => {
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, ...parameters });
    patchBakedLight(material, 1, ceiling, macro, contact);
    return material;
  };
  const surface = (name: SurfaceName, bumps: number, parameters: THREE.MeshStandardMaterialParameters = {}, ceiling = 1, macro = false) => ({
    material: standard({ ...surfaces[name], normalScale: new THREE.Vector2(bumps, bumps), ...parameters }, ceiling, macro, contactOf(name)), meters: SURFACE_METERS[name],
  });
  const make: Record<string, () => FinishInfo> = {
    brick: () => ({ ...surface('brick', 1.1, {}, 1.5, true), ownColor: true }),
    concrete: () => ({ ...surface('concrete', 0.6, {}, 1.5, true), ownColor: true }),
    wood: () => surface('wood', 0.6),
    leather: () => surface('leather', 0.4),
    fabric: () => ({ ...surface('rug', 0, { roughness: 0.95 }), ownColor: true }),
    cork: () => ({ ...surface('cork', 0, { roughness: 0.95 }), ownColor: true }),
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
