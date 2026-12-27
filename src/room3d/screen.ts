/**
 * 遊戲螢幕：把遊戲畫布畫在模型的開口裡。
 * - 映像管（電視、街機）：弧面、掃描線、開關機動畫、雜訊
 * - 液晶（掌機）：平面、像素格線、淡入淡出，關機時是液晶底色
 */
import * as THREE from 'three';
import type { ModelAnchors } from './models';
import { makeCanvas } from './textures';

/** live：畫進場景（只給倒影用）；mask：在房間畫面上挖洞；direct：疊進洞裡，顏色不經色調映射。 */
export type ScreenMode = 'live' | 'mask' | 'direct';
export type ScreenKind = 'crt' | 'lcd';

/** 液晶的底色與文字配色。 */
export interface LcdLook { panel: string; ink: string; back: string }

const vertexShader = /* glsl */`
varying vec2 vUv;
varying vec3 vView;
varying vec3 vNormalW;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4( position, 1.0 );
  vView = cameraPosition - world.xyz;
  vNormalW = normalize( mat3( modelMatrix ) * normal );
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const fragmentShader = /* glsl */`
uniform sampler2D tGame;
uniform sampler2D tOsd;
uniform sampler2D tMask;
uniform vec2 uSource;
uniform float uLines;
uniform vec2 uFit;
uniform vec2 uResolution;
uniform float uPower;
uniform float uSignal;
uniform float uOsd;
uniform float uTime;
uniform float uGain;
uniform int uMode;
uniform float uLcd;
uniform vec3 uPanel;
uniform float uAmbient;
varying vec2 vUv;
varying vec3 vView;
varying vec3 vNormalW;

float hash( vec2 p ) {
  p = fract( p * vec2( 123.34, 456.21 ) );
  p += dot( p, p + 45.32 );
  return fract( p.x * p.y );
}

vec3 toLinear( vec3 c ) {
  return mix( c / 12.92, pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), step( 0.04045, c ) );
}

// 銳利但不鋸齒的放大：像素邊界只在一個螢幕像素內過渡。
vec3 sampleGame( vec2 uv ) {
  vec2 texel = uv * uSource;
  vec2 width = max( fwidth( texel ), vec2( 1e-4 ) );
  float largest = max( width.x, width.y );
  vec2 cell = floor( texel - 0.5 ) + 0.5;
  vec2 blend = smoothstep( vec2( 0.5 ) - width * 0.5, vec2( 0.5 ) + width * 0.5, fract( texel - 0.5 ) );
  vec2 at = largest < 1.0 ? cell + blend : texel;
  return textureLod( tGame, at / uSource, max( 0.0, log2( largest ) ) ).rgb;
}

void output_( vec3 color, vec3 glass ) {
  if ( uMode == 2 ) {
    float mask = clamp( texture2D( tMask, gl_FragCoord.xy / uResolution ).a, 0.0, 1.0 );
    gl_FragColor = vec4( color + glass, 1.0 - mask );
  } else {
    gl_FragColor = vec4( toLinear( clamp( color, 0.0, 1.0 ) ) * uGain + glass * 0.4, 1.0 );
  }
}

// 液晶：沒有弧面與掃描線，放大時看得到像素之間的細縫。
void lcd() {
  vec2 uv = ( vUv - 0.5 ) / uFit + 0.5;
  float inside = step( abs( uv.x - 0.5 ), 0.5 ) * step( abs( uv.y - 0.5 ), 0.5 );
  vec3 idle = uPanel * uAmbient;
  vec2 dots = uv * uSource;
  vec2 density = 1.0 / max( fwidth( dots ), vec2( 1e-4 ) );
  vec2 gap = smoothstep( vec2( 0.5 ) - 1.1 / density, vec2( 0.5 ), abs( fract( dots ) - 0.5 ) );
  float grid = 1.0 - 0.16 * max( gap.x, gap.y ) * smoothstep( 3.0, 5.0, min( density.x, density.y ) );
  vec3 game = mix( idle * 0.5, sampleGame( uv ) * grid, inside );
  vec4 osd = texture2D( tOsd, vUv );
  vec3 on = mix( mix( uPanel * 0.9, game, uSignal ), osd.rgb, osd.a * uOsd );
  vec3 color = mix( idle, on, smoothstep( 0.0, 0.8, uPower ) );
  // 面板比外框低一點，上緣與左緣有淡淡的陰影。
  color *= 1.0 - 0.22 * ( 1.0 - smoothstep( 0.0, 0.035, 1.0 - vUv.y ) ) - 0.14 * ( 1.0 - smoothstep( 0.0, 0.03, vUv.x ) );
  float fresnel = pow( 1.0 - clamp( dot( normalize( vView ), normalize( vNormalW ) ), 0.0, 1.0 ), 4.0 );
  float streak = smoothstep( 0.42, 0.0, abs( vUv.x * 0.7 + vUv.y - 1.5 ) );
  output_( color, vec3( 0.03, 0.035, 0.045 ) * streak * ( 0.4 + uAmbient ) + vec3( 0.05, 0.06, 0.08 ) * fresnel );
}

void main() {
  if ( uMode == 1 ) { gl_FragColor = vec4( 0.0 ); return; }
  if ( uLcd > 0.5 ) { lcd(); return; }

  vec2 p = vUv - 0.5;
  p *= 1.0 + dot( p, p ) * 0.035;
  // 開關機：先一條亮線，再拉開成整個畫面。
  float open = smoothstep( 0.35, 1.0, uPower );
  float line = smoothstep( 0.0, 0.35, uPower );
  vec2 q = vec2( p.x / max( line, 0.001 ), p.y / max( open, 0.006 ) );
  vec2 uv = q / uFit + 0.5;

  vec3 color = vec3( 0.0 );
  float inside = step( abs( uv.x - 0.5 ), 0.5 ) * step( abs( uv.y - 0.5 ), 0.5 );
  if ( uSignal > 0.0 ) {
    vec3 game = sampleGame( uv ) + textureLod( tGame, uv, 3.2 ).rgb * 0.07;
    float lines = uv.y * uLines;
    float density = 1.0 / max( fwidth( lines ), 1e-4 );
    float beam = 0.5 + 0.5 * cos( ( fract( lines ) - 0.5 ) * 6.28318 );
    game *= mix( 1.0, 0.78 + 0.34 * beam, smoothstep( 2.4, 4.5, density ) );
    color = game * inside * uSignal;
  }
  float noise = hash( floor( vUv * vec2( 320.0, 240.0 ) ) + fract( uTime * 17.0 ) * 91.0 );
  float roll = 0.75 + 0.25 * sin( vUv.y * 9.0 - uTime * 7.0 );
  color += vec3( 0.32, 0.35, 0.42 ) * noise * roll * ( 1.0 - uSignal );
  vec4 osd = texture2D( tOsd, clamp( q + 0.5, 0.0, 1.0 ) );
  color = mix( color, osd.rgb, osd.a * uOsd );
  color *= step( abs( q.x ), 0.5 ) * step( abs( q.y ), 0.5 );
  color += vec3( 1.2 ) * ( 1.0 - open ) * line * step( abs( q.y ), 0.5 ) * step( 0.02, uPower );
  color *= smoothstep( 0.0, 0.02, uPower );

  vec2 v = abs( vUv - 0.5 ) * 2.0;
  color *= 1.0 - 0.3 * pow( max( v.x, v.y ), 6.0 );

  // 玻璃：窗邊的冷光與掠射角反光。
  float fresnel = pow( 1.0 - clamp( dot( normalize( vView ), normalize( vNormalW ) ), 0.0, 1.0 ), 4.0 );
  float streak = smoothstep( 0.5, 0.0, abs( vUv.x * 0.8 + vUv.y - 1.45 ) ) * smoothstep( 0.5, 1.0, vUv.y );
  vec3 glass = vec3( 0.035, 0.045, 0.075 ) * streak + vec3( 0.05, 0.06, 0.09 ) * fresnel + vec3( 0.006, 0.007, 0.009 );

  output_( color, glass );
}`;

export class CrtScreen {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly center: THREE.Vector3;
  readonly normal: THREE.Vector3;
  readonly width: number;
  readonly height: number;
  power = 0;
  signal = 0;

  private readonly osdCanvas: HTMLCanvasElement;
  private readonly osdContext: CanvasRenderingContext2D;
  private readonly osdTexture: THREE.CanvasTexture;
  private readonly blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  private osdText = '';
  private source: HTMLCanvasElement | null = null;
  private texture: THREE.Texture | null = null;
  /** 貼圖目前配置的尺寸。 */
  private readonly uploaded = new THREE.Vector2();
  private powerTarget = 0;
  private signalTarget = 0;

  readonly kind: ScreenKind;
  private readonly osdHeight: number;
  private readonly colors: { ink: string; faint: string; back: string };

  constructor(anchor: ModelAnchors, lcd: LcdLook | null = null) {
    const plane = anchor.screen!;
    this.kind = lcd ? 'lcd' : 'crt';
    this.colors = lcd ? { ink: lcd.ink, faint: `${lcd.ink}2e`, back: lcd.back } : { ink: '#7dffb0', faint: 'rgba(125,255,176,.16)', back: 'rgba(6,10,28,.94)' };
    this.width = plane.w;
    this.height = plane.h;
    const rotY = THREE.MathUtils.degToRad(anchor.rotY ?? 0);
    const tilt = THREE.MathUtils.degToRad(plane.tiltDeg ?? 0);

    const margin = lcd ? 1 : 1.03;
    const geometry = new THREE.PlaneGeometry(plane.w * margin, plane.h * margin, lcd ? 1 : 24, lcd ? 1 : 18);
    const position = geometry.getAttribute('position');
    // 弧面的四角最深；不能比管口後板更深，否則會被模型擋住。
    const depth = plane.depthBehind ?? 0.06;
    const bulge = lcd ? 0 : Math.min(Math.min(plane.w, plane.h) * 0.05, Math.max(0.004, depth - 0.008) * 0.8);
    const recess = Math.min(0.012, Math.max(0.001, depth - 0.005 - bulge));
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i) / plane.w * 2, y = position.getY(i) / plane.h * 2;
      position.setZ(i, bulge * (1 - (x * x + y * y) * 0.5));
    }
    geometry.computeVertexNormals();
    const [osdCanvas, osdContext] = makeCanvas(640, Math.round(640 * plane.h / plane.w));
    this.osdHeight = osdCanvas.height;
    this.osdCanvas = osdCanvas;
    this.osdContext = osdContext;
    this.osdTexture = new THREE.CanvasTexture(osdCanvas);
    this.blank.needsUpdate = true;

    const material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader, blending: THREE.NoBlending,
      uniforms: {
        tGame: { value: this.blank }, tOsd: { value: this.osdTexture }, tMask: { value: null },
        uSource: { value: new THREE.Vector2(256, 224) }, uLines: { value: 224 }, uFit: { value: new THREE.Vector2(1, 1) },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uPower: { value: 0 }, uSignal: { value: 0 }, uOsd: { value: 0 }, uTime: { value: 0 }, uGain: { value: 1.25 }, uMode: { value: 0 },
        uLcd: { value: lcd ? 1 : 0 }, uAmbient: { value: 0.5 },
        // 直接輸出的畫面用螢幕色彩，不轉成線性。
        uPanel: { value: new THREE.Color().setStyle(lcd?.panel ?? '#000000', THREE.LinearSRGBColorSpace) },
      },
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'crt';
    this.mesh.rotation.order = 'YXZ';
    this.mesh.rotation.set(-tilt, rotY, 0);
    this.mesh.position.set(...plane.center);
    this.mesh.updateMatrixWorld();
    this.normal = new THREE.Vector3(0, 0, 1).transformDirection(this.mesh.matrixWorld);
    // 往機身裡退一點，讓外框自然蓋住弧面邊緣。
    this.mesh.position.addScaledVector(this.normal, lcd ? 0.0002 : -(bulge + recess));
    this.mesh.updateMatrixWorld();
    this.center = new THREE.Vector3(...plane.center);
  }

  setSource(canvas: HTMLCanvasElement | null, aspect: number): void {
    const uniforms = this.mesh.material.uniforms;
    if (canvas !== this.source) {
      this.texture?.dispose();
      this.texture = null;
      this.source = canvas;
      this.uploaded.set(0, 0);
      if (canvas) {
        this.texture = new THREE.CanvasTexture(canvas);
        this.texture.minFilter = THREE.LinearMipmapLinearFilter;
        this.texture.magFilter = THREE.LinearFilter;
        this.texture.generateMipmaps = true;
      }
      uniforms.tGame.value = this.texture ?? this.blank;
    }
    if (!canvas) return;
    this.measure(canvas);
    const opening = this.width / this.height;
    uniforms.uFit.value.set(Math.min(1, aspect / opening), Math.min(1, opening / aspect));
  }

  private measure({ width, height }: HTMLCanvasElement): void {
    const { uSource, uLines } = this.mesh.material.uniforms;
    uSource.value.set(width, height);
    // 自製超任核心遇到很細的畫面會把畫布放大一倍，電視的掃描線還是 224 條。
    uLines.value = width === 512 && height === 448 ? 224 : height;
  }

  get canvas(): HTMLCanvasElement | null { return this.source; }

  get gameTexture(): THREE.Texture { return this.texture ?? this.blank; }

  /** 畫布內容更新了。尺寸改變時（核心切換解析度）必須重建貼圖。 */
  refresh(): void {
    if (!this.texture || !this.source) return;
    const { width, height } = this.source;
    // 貼圖的大小在第一次上傳時就固定了；畫布改變尺寸後若沿用，新畫面只會填滿其中一角。
    if (this.uploaded.x !== width || this.uploaded.y !== height) {
      this.texture.dispose();
      this.uploaded.set(width, height);
      this.measure(this.source);
    }
    this.texture.needsUpdate = true;
  }

  /** 房間越暗，沒通電的液晶越暗。 */
  setAmbient(value: number): void { this.mesh.material.uniforms.uAmbient.value = value; }

  setPower(on: boolean, instant = false): void {
    this.powerTarget = on ? 1 : 0;
    if (instant) this.power = this.powerTarget;
  }

  setSignal(on: boolean, instant = false): void {
    this.signalTarget = on ? 1 : 0;
    if (instant) this.signal = this.signalTarget;
  }

  /** 角落正顯示著頻道號碼。 */
  get badged(): boolean { return this.osdText.startsWith('#'); }

  /** 右上角的頻道號碼，底下的畫面照樣看得到；null 代表收掉。 */
  setChannel(number: number | null): void {
    if (number === null) { if (this.badged) this.setOsd(''); return; }
    if (this.osdText === `#${number}`) return;
    this.osdText = `#${number}`;
    const c = this.osdContext, text = `CH ${String(number).padStart(2, '0')}`;
    c.clearRect(0, 0, 640, this.osdHeight);
    c.textAlign = 'right';
    c.textBaseline = 'top';
    c.font = '700 62px "Courier New", ui-monospace, monospace';
    c.lineJoin = 'round';
    c.lineWidth = 13;
    c.strokeStyle = '#04180b';
    c.strokeText(text, 600, 36);
    c.fillStyle = '#74ff92';
    c.fillText(text, 600, 36);
    this.mesh.material.uniforms.uOsd.value = 1;
    this.osdTexture.needsUpdate = true;
  }

  /** 電視上的文字（讀取進度、頻道）。空字串代表清除。 */
  setOsd(title: string, detail = '', progress: number | null = null): void {
    const key = `${title}|${detail}|${progress ?? ''}`;
    if (key === this.osdText) return;
    this.osdText = key;
    const c = this.osdContext;
    const h = this.osdHeight, middle = h / 2;
    c.clearRect(0, 0, 640, h);
    this.mesh.material.uniforms.uOsd.value = title ? 1 : 0;
    if (title) {
      c.fillStyle = this.colors.back;
      c.fillRect(0, 0, 640, h);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = this.colors.ink;
      let fs = progress === null && title.length < 14 ? 78 : 46;
      c.font = `700 ${fs}px "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
      fs = Math.min(fs, fs * 540 / c.measureText(title).width);
      c.font = `700 ${fs}px "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
      c.fillText(title, 320, middle - 40);
      c.font = '500 27px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
      c.globalAlpha = 0.78;
      c.fillText(detail, 320, middle + 22);
      c.globalAlpha = 1;
      if (progress !== null) {
        for (let i = 0; i < 20; i++) {
          c.fillStyle = i < Math.round(progress / 5) ? this.colors.ink : this.colors.faint;
          c.fillRect(120 + i * 20, middle + 68, 15, 20);
        }
      }
    }
    this.osdTexture.needsUpdate = true;
  }

  setMode(mode: ScreenMode, mask?: THREE.Texture, width = 1, height = 1): void {
    const material = this.mesh.material;
    material.uniforms.uMode.value = mode === 'live' ? 0 : mode === 'mask' ? 1 : 2;
    material.uniforms.tMask.value = mask ?? null;
    material.uniforms.uResolution.value.set(width, height);
    material.transparent = mode === 'direct';
    material.blending = mode === 'direct' ? THREE.NormalBlending : THREE.NoBlending;
    material.depthTest = mode !== 'direct';
    material.depthWrite = mode !== 'direct';
  }

  update(dt: number, time: number): void {
    const approach = (value: number, target: number, rate: number) => (value < target ? Math.min(target, value + dt * rate) : Math.max(target, value - dt * rate));
    this.power = approach(this.power, this.powerTarget, this.powerTarget > this.power ? 1.7 : 3.2);
    this.signal = approach(this.signal, this.signalTarget, 4);
    const uniforms = this.mesh.material.uniforms;
    uniforms.uPower.value = this.power;
    uniforms.uSignal.value = this.signal;
    uniforms.uTime.value = time % 100;
  }

  dispose(): void {
    this.texture?.dispose();
    this.blank.dispose();
    this.osdTexture.dispose();
    this.osdCanvas.width = 0;
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
