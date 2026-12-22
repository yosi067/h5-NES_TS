/**
 * 渲染流程。
 *
 * - live：房間即時渲染 → 光暈 → 色調映射 → 疊上映像管畫面。
 * - frozen：玩遊戲時鏡頭不動，房間只算一次並存成兩張圖（「電視關」與「電視光造成的增量」），
 *   之後每一幀只做一次全螢幕合成加上電視畫面，效能幾乎全留給模擬器，
 *   而房間仍會隨遊戲畫面的顏色即時變亮變暗。
 */
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { QualityProfile } from './quality';
import type { CrtScreen } from './screen';

const quadVertex = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const finalFragment = /* glsl */`
uniform sampler2D tBase;
uniform sampler2D tGlow;
uniform sampler2D tGame;
uniform vec4 uScreenRect;
uniform float uGlow;
uniform float uExposure;
uniform float uTime;
uniform float uVignette;
uniform float uFade;
varying vec2 vUv;

vec3 aces( vec3 color ) {
  const mat3 inputMat = mat3( 0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777 );
  const mat3 outputMat = mat3( 1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602 );
  color = inputMat * color;
  color = ( color * ( color + 0.0245786 ) - 0.000090537 ) / ( color * ( 0.983729 * color + 0.4329510 ) + 0.238081 );
  return clamp( outputMat * color, 0.0, 1.0 );
}

float hash( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }

void main() {
  vec3 color = texture2D( tBase, vUv ).rgb;
  if ( uGlow > 0.0 ) {
    vec2 at = clamp( ( vUv - uScreenRect.xy ) / max( uScreenRect.zw, vec2( 1e-3 ) ), 0.12, 0.88 );
    vec3 tint = textureLod( tGame, at, 6.0 ).rgb * 0.55 + textureLod( tGame, vec2( 0.5 ), 12.0 ).rgb * 0.45;
    tint = pow( tint, vec3( 2.0 ) );
    color += texture2D( tGlow, vUv ).rgb * tint * uGlow;
  }
  color = aces( color * uExposure * 1.55 );
  color = mix( color * 12.92, 1.055 * pow( color, vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, color ) );
  vec2 c = vUv - 0.5;
  color *= 1.0 - uVignette * smoothstep( 0.32, 0.86, length( c * vec2( 1.12, 1.0 ) ) );
  color += ( hash( vUv * 917.0 + uTime ) - 0.5 ) * 0.018;
  gl_FragColor = vec4( color * uFade, 1.0 );
}`;

const copyFragment = /* glsl */`
uniform sampler2D tBase;
uniform sampler2D tSub;
uniform float uSub;
varying vec2 vUv;
void main() {
  vec4 color = texture2D( tBase, vUv );
  gl_FragColor = vec4( max( color.rgb - texture2D( tSub, vUv ).rgb * uSub, vec3( 0.0 ) ), color.a );
}`;

export interface FreezeHooks {
  /** 電視光開或關（白色、固定強度）。 */
  setTvLight(on: boolean): void;
  /** 打在房間上的光來自哪一台螢幕。 */
  active: CrtScreen;
}

export class Pipeline {
  frozen = false;
  exposure = 1;
  fade = 1;
  vignette = 0.42;
  width = 1;
  height = 1;

  private readonly scene: THREE.WebGLRenderTarget;
  private readonly bloom: UnrealBloomPass | null;
  private readonly quad = new FullScreenQuad();
  private readonly finalMaterial: THREE.ShaderMaterial;
  private readonly copyMaterial: THREE.ShaderMaterial;
  private readonly black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  private base: THREE.WebGLRenderTarget | null = null;
  private glow: THREE.WebGLRenderTarget | null = null;
  private mask: THREE.WebGLRenderTarget | null = null;
  private readonly overlay = new THREE.Scene();
  /** 每次重畫房間之前要先做的事（地板倒影）。 */
  beforeScene: ((scene: THREE.Scene, camera: THREE.PerspectiveCamera) => void) | null = null;

  constructor(private readonly renderer: THREE.WebGLRenderer, quality: QualityProfile, private readonly screens: CrtScreen[]) {
    renderer.autoClear = true;
    this.black.needsUpdate = true;
    this.scene = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: quality.samples });
    this.bloom = quality.bloom ? new UnrealBloomPass(new THREE.Vector2(4, 4), 0.42, 0.62, 1.05) : null;
    if (this.bloom) {
      // 光暈只加在顏色上；alpha 要留給映像管判斷有沒有被前面的東西擋住。
      const blend = this.bloom.blendMaterial as THREE.ShaderMaterial;
      blend.blending = THREE.CustomBlending;
      blend.blendSrc = blend.blendDst = blend.blendDstAlpha = THREE.OneFactor;
      blend.blendSrcAlpha = THREE.ZeroFactor;
    }
    this.finalMaterial = new THREE.ShaderMaterial({
      vertexShader: quadVertex, fragmentShader: finalFragment, depthTest: false, depthWrite: false,
      uniforms: {
        tBase: { value: null }, tGlow: { value: this.black }, tGame: { value: this.black },
        uScreenRect: { value: new THREE.Vector4(0, 0, 1, 1) }, uGlow: { value: 0 }, uExposure: { value: 1 },
        uTime: { value: 0 }, uVignette: { value: 0.4 }, uFade: { value: 1 },
      },
    });
    this.copyMaterial = new THREE.ShaderMaterial({
      vertexShader: quadVertex, fragmentShader: copyFragment, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { tBase: { value: null }, tSub: { value: this.black }, uSub: { value: 0 } },
    });
  }

  setSize(cssWidth: number, cssHeight: number, pixelRatio: number): void {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(cssWidth, cssHeight, false);
    this.width = Math.max(1, Math.floor(cssWidth * pixelRatio));
    this.height = Math.max(1, Math.floor(cssHeight * pixelRatio));
    this.scene.setSize(this.width, this.height);
    this.bloom?.setSize(Math.round(this.width / 2), Math.round(this.height / 2));
    this.unfreeze();
  }

  private renderScene(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    for (const screen of this.screens) screen.setMode('live');
    this.beforeScene?.(scene, camera);
    for (const screen of this.screens) screen.setMode('mask');
    this.renderer.setRenderTarget(this.scene);
    this.renderer.render(scene, camera);
  }

  private applyBloom(): void {
    this.bloom?.render(this.renderer, this.scene, this.scene, 0, false);
  }

  private present(time: number): void {
    const u = this.finalMaterial.uniforms;
    u.uExposure.value = this.exposure;
    u.uTime.value = time % 10;
    u.uVignette.value = this.vignette;
    u.uFade.value = this.fade;
    this.quad.material = this.finalMaterial;
    this.renderer.setRenderTarget(null);
    this.quad.render(this.renderer);
  }

  /** 映像管直接疊在成品上：顏色不經色調映射，和原本 2D 畫面一致。 */
  private drawScreens(camera: THREE.Camera, mask: THREE.Texture): void {
    const autoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    for (const screen of this.screens) {
      screen.setMode('direct', mask, this.width, this.height);
      const parent = screen.mesh.parent;
      this.overlay.add(screen.mesh);
      this.renderer.render(this.overlay, camera);
      parent?.add(screen.mesh);
    }
    this.renderer.autoClear = autoClear;
  }

  /** 預先編譯房間的著色器。要先指定實際會畫到的緩衝區，否則輸出設定不同，第一次繪製時會全部重編。 */
  async prepare(scene: THREE.Scene, camera: THREE.PerspectiveCamera): Promise<void> {
    this.renderer.setRenderTarget(this.scene);
    const ready = this.renderer.compileAsync(scene, camera);
    this.renderer.setRenderTarget(null);
    await ready;
  }

  renderLive(scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number): void {
    this.renderScene(scene, camera);
    this.applyBloom();
    const u = this.finalMaterial.uniforms;
    u.tBase.value = this.scene.texture;
    u.uGlow.value = 0;
    this.present(time);
    this.drawScreens(camera, this.scene.texture);
  }

  private copyTo(target: THREE.WebGLRenderTarget, subtract: THREE.Texture | null): void {
    const u = this.copyMaterial.uniforms;
    u.tBase.value = this.scene.texture;
    u.tSub.value = subtract ?? this.black;
    u.uSub.value = subtract ? 1 : 0;
    this.quad.material = this.copyMaterial;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  /** 把目前鏡頭的房間存成圖；之後只要呼叫 renderFrozen。 */
  freeze(scene: THREE.Scene, camera: THREE.PerspectiveCamera, hooks: FreezeHooks): void {
    const make = (type: THREE.TextureDataType) => new THREE.WebGLRenderTarget(this.width, this.height, { type, depthBuffer: false });
    this.base ??= make(THREE.HalfFloatType);
    this.glow ??= make(THREE.HalfFloatType);
    this.mask ??= make(THREE.UnsignedByteType);
    for (const target of [this.base, this.glow, this.mask]) target.setSize(this.width, this.height);

    hooks.setTvLight(false);
    this.renderScene(scene, camera);
    this.copyTo(this.mask, null);
    this.applyBloom();
    this.copyTo(this.base, null);
    hooks.setTvLight(true);
    this.renderScene(scene, camera);
    this.applyBloom();
    this.copyTo(this.glow, this.base.texture);

    const box = new THREE.Box3().setFromObject(hooks.active.mesh);
    const min = new THREE.Vector2(1, 1), max = new THREE.Vector2(0, 0);
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(camera);
      min.min(new THREE.Vector2(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5));
      max.max(new THREE.Vector2(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5));
    }
    this.finalMaterial.uniforms.uScreenRect.value.set(min.x, min.y, max.x - min.x, max.y - min.y);
    this.frozen = true;
  }

  renderFrozen(camera: THREE.Camera, screen: CrtScreen, glow: number, time: number): void {
    if (!this.base || !this.glow || !this.mask) return;
    const u = this.finalMaterial.uniforms;
    u.tBase.value = this.base.texture;
    u.tGlow.value = this.glow.texture;
    u.tGame.value = screen.gameTexture;
    u.uGlow.value = glow;
    this.present(time);

    this.drawScreens(camera, this.mask.texture);
  }

  unfreeze(): void {
    this.frozen = false;
  }

  /** 離開遊戲後釋放凍結用的圖，手機記憶體比較寬裕。 */
  releaseFrozen(): void {
    this.unfreeze();
    this.base?.dispose(); this.glow?.dispose(); this.mask?.dispose();
    this.base = this.glow = this.mask = null;
  }

  dispose(): void {
    this.releaseFrozen();
    this.scene.dispose();
    this.bloom?.dispose();
    this.finalMaterial.dispose();
    this.copyMaterial.dispose();
    this.black.dispose();
    this.quad.dispose();
  }
}
