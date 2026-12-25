/**
 * 渲染流程。
 *
 * - live：房間即時渲染 → 光暈 → 色調映射 → 疊上映像管畫面。
 * - frozen：玩遊戲時鏡頭不動，房間只算一次並存成兩張圖（「電視關」與「電視光造成的增量」），
 *   之後每一幀只做一次全螢幕合成加上電視畫面，效能幾乎全留給模擬器，
 *   而房間仍會隨遊戲畫面的顏色緩緩變化（顏色先經過平滑，不會跟著閃爍）。
 * - focus：手上拿著東西時，背後的房間失焦變暗；鏡頭停下後背景只畫一次，每一幀只重畫手上那件。
 */
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { QualityProfile } from './quality';
import type { ScreenMode } from './screen';

/** 疊在成品上的螢幕：電視、街機、掌機與書桌上的電腦螢幕。 */
export interface OverlayScreen {
  readonly mesh: THREE.Mesh;
  setMode(mode: ScreenMode, mask?: THREE.Texture, width?: number, height?: number): void;
}

const quadVertex = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const finalFragment = /* glsl */`
uniform sampler2D tBase;
uniform sampler2D tGlow;
uniform vec3 uTint;
uniform float uExposure;
uniform float uVignette;
uniform float uFade;
uniform sampler2D tSoft;
uniform float uFocus;
uniform float uCut;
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
  vec4 base = texture2D( tBase, vUv );
  vec3 color = base.rgb + texture2D( tGlow, vUv ).rgb * uTint;
  if ( uFocus > 0.0 ) {
    // 背景換成失焦的版本，顏色收斂、亮度壓低。
    vec3 soft = texture2D( tSoft, vUv ).rgb;
    color = mix( color, mix( vec3( dot( soft, vec3( 0.25, 0.6, 0.15 ) ) ), soft, 0.72 ) * 0.42, uFocus );
  }
  // 手上那件自己一層，邊緣的像素要除回原本的亮度。
  if ( uCut > 0.5 ) color /= max( base.a, 0.001 );
  color = aces( color * uExposure * 1.55 );
  color = mix( color * 12.92, 1.055 * pow( color, vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, color ) );
  vec2 c = vUv - 0.5;
  color *= 1.0 - uVignette * smoothstep( 0.32, 0.86, length( c * vec2( 1.12, 1.0 ) ) );
  // 固定的細微顆粒，只用來消除漸層色階；不隨時間變化，畫面才不會跳動。
  color += ( hash( vUv * 917.0 ) - 0.5 ) * 0.01;
  gl_FragColor = vec4( color * uFade, uCut > 0.5 ? clamp( base.a, 0.0, 1.0 ) : 1.0 );
}`;

const blurFragment = /* glsl */`
uniform sampler2D tBase;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec3 sum = texture2D( tBase, vUv ).rgb * 0.1964;
  sum += ( texture2D( tBase, vUv + uStep * 1.4118 ).rgb + texture2D( tBase, vUv - uStep * 1.4118 ).rgb ) * 0.2969;
  sum += ( texture2D( tBase, vUv + uStep * 3.2941 ).rgb + texture2D( tBase, vUv - uStep * 3.2941 ).rgb ) * 0.0945;
  sum += ( texture2D( tBase, vUv + uStep * 5.1765 ).rgb + texture2D( tBase, vUv - uStep * 5.1765 ).rgb ) * 0.0104;
  gl_FragColor = vec4( min( sum, vec3( 6.0 ) ), 1.0 );
}`;

/**
 * 光暈從哪裡來：只留下夠亮的像素。原本的做法每隔四個像素才取一點，而且剛好過門檻就全亮，
 * 細細的燈條有時取得到、有時取不到，鏡頭一動光暈就忽明忽滅；所以每一格的 16 個像素都各自判斷再平均，門檻也改成漸進的。
 */
const brightFragment = /* glsl */`
uniform sampler2D tDiffuse;
uniform float luminosityThreshold;
varying vec2 vUv;
void main() {
  ivec2 size = textureSize( tDiffuse, 0 ), corner = ivec2( vUv * vec2( size ) + 0.5 ) - 2;
  vec3 sum = vec3( 0.0 );
  for ( int y = 0; y < 4; y ++ ) for ( int x = 0; x < 4; x ++ ) {
    vec3 color = clamp( texelFetch( tDiffuse, clamp( corner + ivec2( x, y ), ivec2( 0 ), size - 1 ), 0 ).rgb, 0.0, 65504.0 );
    sum += color * smoothstep( luminosityThreshold * 0.8, luminosityThreshold * 1.2, dot( color, vec3( 0.2126, 0.7152, 0.0722 ) ) );
  }
  gl_FragColor = vec4( sum / 16.0, 1.0 );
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

export class Pipeline {
  frozen = false;
  exposure = 1;
  fade = 1;
  vignette = 0.42;
  width = 1;
  height = 1;
  /** 0 是平常，1 是背景完全失焦；只有 subjects 保持清楚。 */
  focus = 0;

  private subjects: THREE.Object3D[] = [];
  private softA: THREE.WebGLRenderTarget | null = null;
  private softB: THREE.WebGLRenderTarget | null = null;
  private readonly blurMaterial: THREE.ShaderMaterial;
  /** 失焦的背景已經畫好存起來了。 */
  private backdrop = false;
  private readonly scene: THREE.WebGLRenderTarget;
  private readonly bloom: UnrealBloomPass | null;
  private readonly quad = new FullScreenQuad();
  private readonly finalMaterial: THREE.ShaderMaterial;
  private readonly copyMaterial: THREE.ShaderMaterial;
  private readonly black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  private base: THREE.WebGLRenderTarget | null = null;
  private glow: THREE.WebGLRenderTarget | null = null;
  private mask: THREE.WebGLRenderTarget | null = null;
  private glowing = false;
  private readonly overlay = new THREE.Scene();
  /** 畫手上那件之前換成攝影棚的燈，回傳的函式會把房間的燈還原。 */
  spotlight: ((focus: number, subject: THREE.Vector3) => () => void) | null = null;
  private readonly middle = new THREE.Vector3();
  /** 每次重畫房間之前要先做的事（地板倒影）。 */
  beforeScene: ((scene: THREE.Scene, camera: THREE.PerspectiveCamera) => void) | null = null;

  constructor(private readonly renderer: THREE.WebGLRenderer, quality: QualityProfile, private readonly screens: OverlayScreen[]) {
    renderer.autoClear = true;
    this.black.needsUpdate = true;
    this.scene = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: quality.samples });
    this.bloom = quality.bloom ? new UnrealBloomPass(new THREE.Vector2(4, 4), 0.42, 0.62, 1.05) : null;
    if (this.bloom) {
      this.bloom.materialHighPassFilter.fragmentShader = brightFragment;
      // 光暈只加在顏色上；alpha 要留給映像管判斷有沒有被前面的東西擋住。
      const blend = this.bloom.blendMaterial as THREE.ShaderMaterial;
      blend.blending = THREE.CustomBlending;
      blend.blendSrc = blend.blendDst = blend.blendDstAlpha = THREE.OneFactor;
      blend.blendSrcAlpha = THREE.ZeroFactor;
    }
    this.finalMaterial = new THREE.ShaderMaterial({
      vertexShader: quadVertex, fragmentShader: finalFragment, depthTest: false, depthWrite: false,
      uniforms: {
        tBase: { value: null }, tGlow: { value: this.black }, uTint: { value: new THREE.Color(0, 0, 0) },
        uExposure: { value: 1 }, uVignette: { value: 0.4 }, uFade: { value: 1 },
        tSoft: { value: this.black }, uFocus: { value: 0 }, uCut: { value: 0 },
      },
    });
    this.blurMaterial = new THREE.ShaderMaterial({ vertexShader: quadVertex, fragmentShader: blurFragment, depthTest: false, depthWrite: false, blending: THREE.NoBlending, uniforms: { tBase: { value: null }, uStep: { value: new THREE.Vector2() } } });
    this.copyMaterial = new THREE.ShaderMaterial({
      vertexShader: quadVertex, fragmentShader: copyFragment, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { tBase: { value: null }, tSub: { value: this.black }, uSub: { value: 0 } },
    });
  }

  setBloom([strength, threshold]: [number, number]): void {
    if (!this.bloom) return;
    this.bloom.strength = strength;
    this.bloom.threshold = threshold;
  }

  setSize(cssWidth: number, cssHeight: number, pixelRatio: number): void {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(cssWidth, cssHeight, false);
    this.width = Math.max(1, Math.floor(cssWidth * pixelRatio));
    this.height = Math.max(1, Math.floor(cssHeight * pixelRatio));
    this.scene.setSize(this.width, this.height);
    this.bloom?.setSize(Math.round(this.width / 2), Math.round(this.height / 2));
    this.backdrop = false;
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

  private present(): void {
    const u = this.finalMaterial.uniforms;
    u.uExposure.value = this.exposure;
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

  /**
   * 預先編譯著色器，第一次出現時才不會頓一下。要先指定實際會畫到的緩衝區，否則輸出設定不同，第一次繪製時會全部重編。
   * @param what 整個房間，或等一下才要放進房間的東西
   */
  async prepare(what: THREE.Object3D, camera: THREE.PerspectiveCamera, room: THREE.Scene): Promise<void> {
    const { renderer, screens, overlay } = this, ready: Array<Promise<unknown>> = [];
    renderer.setRenderTarget(this.scene);
    ready.push(renderer.compileAsync(what, camera, room));
    renderer.setRenderTarget(null);
    if (what === room) {
      // 映像管另外疊在成品上，那裡沒有燈，用的是另一種版本。
      const homes = screens.map(({ mesh }) => mesh.parent);
      for (const screen of screens) { screen.setMode('direct'); overlay.add(screen.mesh); }
      ready.push(renderer.compileAsync(overlay, camera));
      screens.forEach(({ mesh }, i) => homes[i]?.add(mesh));
    }
    await Promise.all(ready);
  }

  /** 手上拿著的東西（和吹出來的灰塵）：背景失焦時只有它們清楚。 */
  setSubjects(list: THREE.Object3D[]): void {
    if (list.length === this.subjects.length && list.every((item, i) => item === this.subjects[i])) return;
    for (const item of this.subjects) item.traverse((node) => node.layers.set(0));
    this.subjects = list;
    this.backdrop = false;
  }

  /** 四分之一大小、由細到粗模糊四次；半徑跟著畫面高度走，手機和桌機看起來一樣糊。 */
  private soften(): void {
    const w = Math.max(1, Math.round(this.width / 4)), h = Math.max(1, Math.round(this.height / 4));
    const make = () => new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });
    this.softA ??= make();
    this.softB ??= make();
    this.softA.setSize(w, h);
    this.softB.setSize(w, h);
    const u = this.blurMaterial.uniforms, pass = (from: THREE.Texture, to: THREE.WebGLRenderTarget, x: number, y: number) => {
      u.tBase.value = from;
      u.uStep.value.set(x, y);
      this.renderer.setRenderTarget(to);
      this.quad.render(this.renderer);
    };
    this.quad.material = this.blurMaterial;
    for (let i = 0; i < 4; i++) {
      const spread = (i + 1) * Math.min(h, w * 1.4) / 540;
      pass(i ? this.softA.texture : this.scene.texture, this.softB, spread / w, 0);
      pass(this.softB.texture, this.softA, 0, spread / h);
    }
  }

  /** @param steady 鏡頭停住了：背景畫一次存起來，之後每一幀只畫手上那件。 */
  private renderFocused(scene: THREE.Scene, camera: THREE.PerspectiveCamera, steady: boolean): void {
    const { renderer, finalMaterial } = this, u = finalMaterial.uniforms, layers = camera.layers.mask;
    for (const item of this.subjects) item.traverse((node) => node.layers.set(1));
    // 影子要跟著整個房間一起重畫，不能只剩手上那件的影子。
    if (!steady || !this.backdrop || renderer.shadowMap.needsUpdate) {
      for (const screen of this.screens) screen.setMode('live');
      this.beforeScene?.(scene, camera);
      renderer.setRenderTarget(this.scene);
      renderer.render(scene, camera);
      this.applyBloom();
      this.soften();
      this.backdrop = steady;
      if (steady) {
        this.base ??= new THREE.WebGLRenderTarget(this.width, this.height, { type: THREE.HalfFloatType, depthBuffer: false });
        this.base.setSize(this.width, this.height);
        this.copyTo(this.base, null);
      }
    }
    u.tBase.value = steady ? this.base!.texture : this.scene.texture;
    u.tGlow.value = this.black;
    u.uTint.value.setRGB(0, 0, 0);
    u.tSoft.value = this.softA!.texture;
    u.uFocus.value = this.focus;
    this.present();
    const { background } = scene, { autoClear } = renderer;
    const restore = this.spotlight?.(this.focus, new THREE.Box3().setFromObject(this.subjects[0]).getCenter(this.middle));
    scene.background = null;
    camera.layers.set(1);
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.scene);
    renderer.render(scene, camera);
    restore?.();
    scene.background = background;
    camera.layers.mask = layers;
    u.tBase.value = this.scene.texture;
    u.uFocus.value = 0;
    u.uCut.value = 1;
    finalMaterial.transparent = true;
    finalMaterial.blending = THREE.NormalBlending;
    renderer.autoClear = false;
    this.present();
    renderer.autoClear = autoClear;
    u.uCut.value = 0;
    finalMaterial.transparent = false;
    finalMaterial.blending = THREE.NoBlending;
    for (const item of this.subjects) item.traverse((node) => node.layers.set(0));
  }

  renderLive(scene: THREE.Scene, camera: THREE.PerspectiveCamera, steady = false): void {
    if (this.focus > 0 && this.subjects.length) { this.renderFocused(scene, camera, steady); return; }
    this.backdrop = false;
    this.renderScene(scene, camera);
    this.applyBloom();
    const u = this.finalMaterial.uniforms;
    u.tBase.value = this.scene.texture;
    u.uTint.value.setRGB(0, 0, 0);
    u.uFocus.value = 0;
    this.present();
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

  /**
   * 把目前鏡頭的房間存成圖；之後只要呼叫 renderFrozen。
   * setTvLight：遊戲中電視光會變化，要另外存一張；沒給就照現在的光整張存起來。
   */
  freeze(scene: THREE.Scene, camera: THREE.PerspectiveCamera, setTvLight: ((on: boolean) => void) | null): void {
    const make = (type: THREE.TextureDataType) => new THREE.WebGLRenderTarget(this.width, this.height, { type, depthBuffer: false });
    this.base ??= make(THREE.HalfFloatType);
    this.glow ??= make(THREE.HalfFloatType);
    this.mask ??= make(THREE.UnsignedByteType);
    for (const target of [this.base, this.glow, this.mask]) target.setSize(this.width, this.height);
    this.glowing = Boolean(setTvLight);

    setTvLight?.(false);
    this.renderScene(scene, camera);
    this.copyTo(this.mask, null);
    this.applyBloom();
    this.copyTo(this.base, null);
    this.frozen = true;
    if (!setTvLight) return;
    setTvLight(true);
    this.renderScene(scene, camera);
    this.applyBloom();
    this.copyTo(this.glow, this.base.texture);
  }

  /** @param tint 螢幕打在房間上的光色（已平滑）。 */
  renderFrozen(camera: THREE.Camera, tint: THREE.Color): void {
    if (!this.base || !this.glow || !this.mask) return;
    const u = this.finalMaterial.uniforms;
    u.tBase.value = this.base.texture;
    u.tGlow.value = this.glowing ? this.glow.texture : this.black;
    u.uTint.value.copy(tint);
    u.uFocus.value = 0;
    this.present();

    this.drawScreens(camera, this.mask.texture);
  }

  unfreeze(): void {
    this.frozen = false;
  }

  /** 燈光或版面變了：失焦的背景要重畫一次。 */
  refreshBackdrop(): void { this.backdrop = false; }

  /** 離開遊戲後釋放凍結用的圖，手機記憶體比較寬裕。 */
  releaseFrozen(): void {
    this.unfreeze();
    for (const target of [this.base, this.glow, this.mask, this.softA, this.softB]) target?.dispose();
    this.base = this.glow = this.mask = this.softA = this.softB = null;
    this.backdrop = false;
  }

  dispose(): void {
    this.releaseFrozen();
    this.scene.dispose();
    this.bloom?.dispose();
    this.finalMaterial.dispose();
    this.copyMaterial.dispose();
    this.blurMaterial.dispose();
    this.black.dispose();
    this.quad.dispose();
  }
}
