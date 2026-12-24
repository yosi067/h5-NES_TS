/**
 * 毛：同一張皮往外疊很多層，每一層只留下毛髮的截面（shell fur）。
 * 做法移植自 VirtualBunny 的 js/fur.js，改成吃收藏室的光（情境燈、烘焙光、影子），並加上貓的虎斑與臉。
 *
 * 一次繪製用 gl_InstanceID 決定這是第幾層。長度單位在著色器裡是 10 公分，和原本一樣。
 */
import * as THREE from 'three';
import { patchBakedLight } from './materials';

/** 毛色；用 sRGB 色碼。 */
export interface Coat { base: string; dark: string; cream: string; pink: string; under: string; tick: string }

export interface FurOptions { coat: Coat; face: THREE.Texture; density?: number; stripes: number; samples: number }

let shared: THREE.Data3DTexture | null = null;
/** 雜訊事先算好放進 3D 貼圖，每個像素查表就好；手機的顯示晶片比較吃得消。 */
function noiseTexture(): THREE.Data3DTexture {
  if (shared) return shared;
  const n = 64, data = new Uint8Array(n * n * n);
  let seed = 77;
  for (let i = 0; i < data.length; i++) { seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9 | 0; data[i] = (seed ^ (seed >>> 13)) & 255; }
  shared = new THREE.Data3DTexture(data, n, n, n);
  shared.format = THREE.RedFormat;
  shared.wrapS = shared.wrapT = shared.wrapR = THREE.RepeatWrapping;
  shared.magFilter = THREE.LinearFilter;
  shared.minFilter = THREE.LinearMipmapLinearFilter;
  shared.generateMipmaps = true;
  shared.unpackAlignment = 1;
  shared.needsUpdate = true;
  return shared;
}

export type FurUniforms = ReturnType<typeof uniforms>;
function uniforms(options: FurOptions) {
  const { coat } = options, color = (hex: string) => ({ value: new THREE.Color(hex) });
  return {
    uShells: { value: 24 }, uDensity: { value: options.density ?? 150 }, uClump: { value: 0.42 }, uRoot: { value: 0.5 },
    uNoise: { value: noiseTexture() }, uFace: { value: options.face }, uHead: { value: new THREE.Matrix4() },
    uBase: color(coat.base), uDark: color(coat.dark), uCream: color(coat.cream), uPink: color(coat.pink), uUnder: color(coat.under), uTickCol: color(coat.tick),
    uStripes: { value: options.stripes }, uHard: { value: options.samples > 0 ? 0 : 1 },
    /** 會輕輕動的部位：左耳、右耳、頭、尾巴尖。 */
    uBones: { value: [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] },
    uBreath: { value: 0 }, uChest: { value: new THREE.Vector3() }, uFloor: { value: 0 }, uDepth: { value: 0.56 },
  };
}

const VERTEX = /* glsl */`
attribute vec4 aComb, aCoat, aBone;
attribute vec2 aPhase;
uniform float uShells, uFloor, uBreath;
uniform vec3 uChest;
uniform mat4 uBones[ 4 ];
varying float vH_;
varying vec3 vRest, vRN, vComb;
varying vec4 vCoat;
varying vec2 vPhase;`;

const MOVE = /* glsl */`
	for ( int b = 0; b < 4; b ++ ) if ( aBone[ b ] > .004 ) transformed = mix( transformed, ( uBones[ b ] * vec4( transformed, 1. ) ).xyz, aBone[ b ] );
	{ // 呼吸：胸口與肚子輕輕鼓起來
		float chest = smoothstep( 0.21, 0.03, length( transformed - uChest ) ) * ( 1.0 - aBone.z );
		transformed += normalize( position - uChest + vec3( 0.0, 0.03, 0.0 ) ) * uBreath * chest;
	}
	{ // 貼到底下的毛會被壓扁、往外攤，不會穿過去
		float lo = uFloor + 0.0012 + 0.003 * vH_, k = 0.016, d = transformed.y - lo;
		if ( d < k ) {
			float pen = max( 0.0, - d ), nd = d < - k ? 0.0 : ( d + k ) * ( d + k ) / ( 4.0 * k );
			transformed.y = lo + nd;
			transformed.xz += normalize( objectNormal.xz + 1e-4 ) * min( pen, 0.03 ) * 0.22;
		}
	}`;

const FRAGMENT = /* glsl */`
uniform float uDensity, uClump, uRoot, uStripes, uHard, uDepth;
uniform highp sampler3D uNoise;
uniform sampler2D uFace;
uniform mat4 uHead;
uniform vec3 uBase, uDark, uCream, uPink, uUnder, uTickCol;
varying float vH_;
varying vec3 vRest, vRN, vComb;
varying vec4 vCoat;
varying vec2 vPhase;
float furA;
vec3 h3( vec3 p ) { p = vec3( dot( p, vec3( 127.1, 311.7, 74.7 ) ), dot( p, vec3( 269.5, 183.3, 246.1 ) ), dot( p, vec3( 113.5, 271.9, 124.6 ) ) ); return fract( sin( p ) * 43758.5453 ); }
float vn( vec3 p ) { return texture( uNoise, ( p + 0.5 ) / 64.0, -0.6 ).x; }`;

const HAIR = /* glsl */`
	const mat3 TW = mat3( .36, .48, -.8, -.8, .6, 0., .48, .64, .6 ); // 轉個角度，毛才不會排成格子
	float vH = max( vH_, 0. );
	// 臉：從頭的中心看出去的方向 → 臉部圖片（顏色與那裡的毛有多高）
	vec3 headAt = ( uHead * vec4( vRest * .1, 1. ) ).xyz, headDir = normalize( headAt );
	float away = acos( clamp( - headDir.y, -1., 1. ) ) / PI;
	vec4 face = texture2D( uFace, .5 + .5 * away * headDir.xz / max( length( headDir.xz ), 1e-4 ) );
	float onFace = vCoat.w, tallest = mix( 1., face.a, smoothstep( .25, .6, onFace ) );
	if ( vH > .02 && vH > tallest ) discard;
	vec3 N0 = normalize( TW * vRN ), q = TW * vRest * uDensity;
	float fw = length( fwidth( vRest ) ) * uDensity * .6;
	// 兩層毛束：小撮併成大撮，尖端會聚在一起
	vec3 ck = floor( q * .06 ), cr = h3( ck + 7. ), cd = ( ck + .25 + .5 * cr ) / .06 - q; cd -= N0 * dot( cd, N0 );
	vec3 bk = floor( q * .19 ), br = h3( bk + 3. ), bd = ( bk + .25 + .5 * br ) / .19 - q; bd -= N0 * dot( bd, N0 );
	q += ( cd * .55 + bd ) * vH * uClump;
	vec3 cl = floor( q ), rnd = h3( cl ), d = q - cl - ( .3 + .4 * rnd ); d -= N0 * dot( d, N0 );
	float guard = step( .95, rnd.x ), tall = mix( mix( .56, .9, rnd.x * .45 + br.y * .3 + cr.y * .25 ), .94, guard ); // 少數較長的護毛
	float rad = .6 * pow( max( 0., 1. - vH / tall ), .34 ) * ( 1. - .35 * guard );
	furA = vH >= tall ? 0. : smoothstep( rad + fw * .5, rad - fw * .5, length( d ) );
	// 沿著毛流拉長的雜訊 → 一絲一絲的深淺
	float flen = smoothstep( .055, .12, length( vComb ) ); // 短毛（耳朵、鼻子）是絨面的，不成撮
	vec3 cm = normalize( vComb + 1e-5 ), sp = vRest - cm * dot( vRest, cm ) * .93;
	float s1 = vn( sp * 42. ), s2 = vn( sp * 125. ), st = s1 * .26 + s2 * .4 + rnd.y * .34, far = smoothstep( .45, 1.6, fw );
	st = mix( st, .5 + ( s1 - .5 ) * .3, far ); // 遠看時單根毛比一個像素還細，深淺要收斂，才不會變成雜點
	// 順著毛流的細長毛絲：毛躺下來時，層與層之間會連成一條線，不會變成一點一點的
	float lane = tall * ( .3 + .85 * smoothstep( .2, .8, s2 * .8 + rnd.y * .2 ) ), edge = 1. - abs( dot( normalize( vNormal ), normalize( vViewPosition ) ) );
	furA = mix( furA, smoothstep( -.05, .05, lane - vH ), mix( .35, .8, flen ) );
	// 邊緣和遠處看不到單根毛，改用一絡一絡的毛束來分岔，才不會糊成一圈光暈
	float wisp = smoothstep( vH * .95 - .12, vH * .95 + .1, .12 + s1 * .5 + s2 * .3 + br.y * .22 );
	float cov = clamp( rad * rad * 3.4, 0., 1. ) * mix( 1., wisp, smoothstep( .15, .5, vH ) ), dz = fract( dot( rnd, vec3( 5.3, 9.7, 3.1 ) ) * mix( 1., .4, smoothstep( .35, .8, vH ) ) + dot( br, vec3( 2.1, 3.7, 1.3 ) ) + vH * 17.3 );
	dz = mix( dz, .42, .65 * smoothstep( .3, .7, vH ) );
	furA = mix( furA, smoothstep( dz - .12, dz + .12, cov ), smoothstep( .55, 1.5, fw ) );
	furA = mix( furA, smoothstep( -.1, .1, .1 + s1 * .46 + s2 * .32 + br.y * .1 - vH ), smoothstep( .55, .85, edge ) * flen ); // 輪廓：一撮一撮尖尖的毛
	furA = smoothstep( .16, .72, furA );
	if ( vH < .02 ) furA = 1.;
	if ( furA < mix( .1, .5, uHard ) ) discard;

	rnd = mix( rnd, vec3( .5 ), .8 * far ); // 遠看時每根毛的差別要收斂，不然會變成雜點
	float soft = vn( vRest * 4.5 ) * .6 + vn( vRest * 11. ) * .4, down = clamp( vPhase.y, 0., 1. );
	float tuft = ( vn( sp * 19. + 5. ) * .55 + vn( sp * 37. ) * .45 - .5 ) * flen * ( 1. - down );
	st = mix( st, .5, max( .65 * down, .12 * ( 1. - flen ) ) );
	// 虎斑：沿著背脊一圈一圈，寬窄不一、偶爾斷開；交界處由每根毛自己決定要哪個顏色
	float ring = vPhase.x * uStripes + ( vn( vRest * 1.7 + 11. ) - .5 ) * 1.5 + ( vn( vRest * 5.3 ) - .5 ) * .5;
	float band = smoothstep( .3, .95, .5 + .5 * cos( ring * 6.2832 ) ) * smoothstep( .1, .62, vn( vRest * 2.3 + 31. ) ) * 1.1 * vCoat.x;
	band *= 1. - smoothstep( 5., 10., fwidth( vPhase.x ) * uStripes / max( length( fwidth( vRest ) ), 1e-6 ) ); // 身體內彎的地方花紋會擠在一起，讓它淡掉
	vec3 light = mix( uBase, uCream, smoothstep( .15, .85, vCoat.y + ( st - .5 ) * .35 + ( rnd.z - .5 ) * .25 ) );
	light = mix( light, mix( light, uDark, .35 ), smoothstep( .45, .75, vn( vRest * 1.3 + 3. ) ) * ( 1. - vCoat.y ) * .5 );
	vec3 hair = mix( light, uDark, .72 * smoothstep( -.42, .42, band - .12 - rnd.y * .3 * ( 1. - .6 * far ) - st * .5 ) );
	hair = mix( hair, mix( uPink, uCream, smoothstep( .4, .7, st ) * ( .12 + .45 * vH ) ), vCoat.z );
	hair = mix( hair, face.rgb, onFace );
	hair = mix( hair, uUnder * ( .35 + .65 * hair ), .45 * ( 1. - onFace * .6 ) * ( 1. - vCoat.z ) * ( 1. - smoothstep( .1, .55, vH ) ) ); // 毛根是淺色的底絨
	hair = mix( hair, uTickCol, .4 * ( 1. - .6 * far ) * ( 1. - .7 * down ) * ( 1. - .55 * onFace ) * ( 1. - vCoat.y ) * ( 1. - vCoat.z ) * ( .3 + .7 * flen ) * smoothstep( .3, .8, vH ) * smoothstep( .42, .72, rnd.z * .45 + ( 1. - st ) * .3 + ( 1. - soft ) * .25 ) ); // 毛尖帶深色
	float pale = mix( 1., .34, smoothstep( .35, .75, dot( hair, vec3( .33 ) ) ) ); // 淺色的毛，根與根之間的明暗差很小
	float root = mix( mix( uRoot, .74, 1. - pale ), .86, max( far, .8 * down ) );
	root = mix( root, .88, vCoat.z );
	float bare = 1. - smoothstep( .03, .3, tallest ); // 鼻頭、眼縫這些沒有毛的地方，不是「毛根」，不用壓暗
	hair *= mix( mix( root, mix( 1.2, 1.1, max( far, down ) ), pow( vH, .55 ) ), 1., bare );
	hair *= mix( ( 1. + tuft * mix( .42, .26, 1. - pale ) ) * mix( 1. - .26 * pale, 1. + .24 * pale, st ) * mix( .95, 1.05, mix( cr.x, .5, far ) )
		* ( 1. - .16 * ( 1. - .85 * far ) * flen * ( 1. - .75 * down ) * smoothstep( .2, .62, length( cd ) * .06 + ( soft - .5 ) * .5 ) * smoothstep( .1, .5, vH ) )
		* ( 1. - .2 * ( 1. - .6 * far ) * ( .3 + .7 * flen ) * ( 1. - .75 * down ) * smoothstep( .25, .6, length( bd ) * .19 ) * vH ) * mix( .88, 1.1, soft ), 1., bare );
	diffuseColor.rgb = pow( hair, vec3( 1.1 ) ) * uDepth; // 房間的曝光會把淺色沖淡，先壓深一點`;

/** 幾何要用 InstancedBufferGeometry，instanceCount 與 uShells 都是層數；影子另外用原本的皮投射，不必畫每一層。 */
export function furMaterial(options: FurOptions): { material: THREE.MeshStandardMaterial; uniforms: FurUniforms } {
  const values = uniforms(options);
  const material = new THREE.MeshStandardMaterial({
    roughness: 0.95, metalness: 0, alphaToCoverage: options.samples > 0,
    // 透明度只用來決定蓋住幾個取樣點，不能寫進畫面，不然網頁的底色會從毛縫透出來，變成一顆一顆的雜點
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.ZeroFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
  });
  patchBakedLight(material, 0.12, 0.95);
  const baked = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    baked.call(material, shader, renderer);
    Object.assign(shader.uniforms, values);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>${VERTEX}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
	// 毛尖躺得比較平，越外面的層要排得越密，一根毛才不會斷成一點一點
	float fh = sqrt( max( 0., 1. - float( gl_InstanceID ) / max( uShells - 1., 1. ) ) ), hairLength = aComb.w * .025;
	vH_ = fh; vRest = position * 10.; vRN = normal; vCoat = aCoat; vPhase = aPhase; vComb = aComb.xyz * hairLength * 10.;
	// 毛先往外長，再順著毛流躺下去
	transformed = position + normal * hairLength * fh * ( 1. - .42 * fh ) + aComb.xyz * hairLength * fh * fh * 1.35;`)
      .replace('#include <skinning_vertex>', `#include <skinning_vertex>${MOVE}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>${FRAGMENT}`)
      .replace('#include <color_fragment>', HAIR)
      // 短毛的輪廓會透光，邊緣亮一圈才有絨毛感。
      .replace('#include <opaque_fragment>', `	outgoingLight += diffuseColor.rgb * pow( 1. - saturate( dot( normal, normalize( vViewPosition ) ) ), 2.4 ) * ( .25 + .75 * vH_ ) * ( .05 + .45 * vBake.rgb );
#include <opaque_fragment>`)
      .replace('#include <dithering_fragment>', '#include <dithering_fragment>\n	gl_FragColor.a = uHard > .5 ? 1. : furA;');
  };
  material.customProgramCacheKey = () => `room3d-fur-${options.samples > 0}`;
  return { material, uniforms: values };
}
