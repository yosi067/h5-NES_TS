/**
 * 映像管螢幕：把遊戲畫布畫在電視／街機的開口裡（弧面、掃描線、開關機動畫、雜訊與文字）。
 */
import * as THREE from 'three';
import type { ModelAnchors } from './models';
import { makeCanvas } from './textures';

/** live：畫進場景（只給倒影用）；mask：在房間畫面上挖洞；direct：疊進洞裡，顏色不經色調映射。 */
export type ScreenMode = 'live' | 'mask' | 'direct';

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
uniform vec2 uFit;
uniform vec2 uResolution;
uniform float uPower;
uniform float uSignal;
uniform float uOsd;
uniform float uTime;
uniform float uGain;
uniform int uMode;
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

void main() {
  if ( uMode == 1 ) { gl_FragColor = vec4( 0.0 ); return; }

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
    float lines = uv.y * uSource.y;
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

  if ( uMode == 2 ) {
    float mask = clamp( texture2D( tMask, gl_FragCoord.xy / uResolution ).a, 0.0, 1.0 );
    gl_FragColor = vec4( color + glass, 1.0 - mask );
  } else {
    gl_FragColor = vec4( toLinear( clamp( color, 0.0, 1.0 ) ) * uGain + glass * 0.4, 1.0 );
  }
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
  private powerTarget = 0;
  private signalTarget = 0;

  constructor(anchor: ModelAnchors) {
    const plane = anchor.screen!;
    this.width = plane.w;
    this.height = plane.h;
    const rotY = THREE.MathUtils.degToRad(anchor.rotY ?? 0);
    const tilt = THREE.MathUtils.degToRad(plane.tiltDeg ?? 0);

    const geometry = new THREE.PlaneGeometry(plane.w * 1.03, plane.h * 1.03, 24, 18);
    const position = geometry.getAttribute('position');
    const bulge = Math.min(plane.w, plane.h) * 0.05;
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i) / plane.w * 2, y = position.getY(i) / plane.h * 2;
      position.setZ(i, bulge * (1 - (x * x + y * y) * 0.5));
    }
    geometry.computeVertexNormals();
    const [osdCanvas, osdContext] = makeCanvas(640, 480);
    this.osdCanvas = osdCanvas;
    this.osdContext = osdContext;
    this.osdTexture = new THREE.CanvasTexture(osdCanvas);
    this.blank.needsUpdate = true;

    const material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: {
        tGame: { value: this.blank }, tOsd: { value: this.osdTexture }, tMask: { value: null },
        uSource: { value: new THREE.Vector2(256, 224) }, uFit: { value: new THREE.Vector2(1, 1) },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uPower: { value: 0 }, uSignal: { value: 0 }, uOsd: { value: 0 }, uTime: { value: 0 }, uGain: { value: 1.25 }, uMode: { value: 0 },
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
    this.mesh.position.addScaledVector(this.normal, -(bulge + 0.012));
    this.mesh.updateMatrixWorld();
    this.center = new THREE.Vector3(...plane.center);
  }

  setSource(canvas: HTMLCanvasElement | null, aspect: number): void {
    const uniforms = this.mesh.material.uniforms;
    if (canvas !== this.source) {
      this.texture?.dispose();
      this.texture = null;
      this.source = canvas;
      if (canvas) {
        this.texture = new THREE.CanvasTexture(canvas);
        this.texture.minFilter = THREE.LinearMipmapLinearFilter;
        this.texture.magFilter = THREE.LinearFilter;
        this.texture.generateMipmaps = true;
      }
      uniforms.tGame.value = this.texture ?? this.blank;
    }
    if (!canvas) return;
    uniforms.uSource.value.set(canvas.width, canvas.height);
    const opening = this.width / this.height;
    uniforms.uFit.value.set(Math.min(1, aspect / opening), Math.min(1, opening / aspect));
  }

  get canvas(): HTMLCanvasElement | null { return this.source; }

  get gameTexture(): THREE.Texture { return this.texture ?? this.blank; }

  /** 畫布內容更新了。尺寸改變時（核心切換解析度）必須重建貼圖。 */
  refresh(): void {
    if (!this.texture || !this.source) return;
    const size = this.mesh.material.uniforms.uSource.value as THREE.Vector2;
    if (size.x !== this.source.width || size.y !== this.source.height) {
      this.texture.dispose();
      size.set(this.source.width, this.source.height);
    }
    this.texture.needsUpdate = true;
  }

  setPower(on: boolean, instant = false): void {
    this.powerTarget = on ? 1 : 0;
    if (instant) this.power = this.powerTarget;
  }

  setSignal(on: boolean, instant = false): void {
    this.signalTarget = on ? 1 : 0;
    if (instant) this.signal = this.signalTarget;
  }

  /** 電視上的文字（讀取進度、頻道）。空字串代表清除。 */
  setOsd(title: string, detail = '', progress: number | null = null): void {
    const key = `${title}|${detail}|${progress ?? ''}`;
    if (key === this.osdText) return;
    this.osdText = key;
    const c = this.osdContext;
    c.clearRect(0, 0, 640, 480);
    this.mesh.material.uniforms.uOsd.value = title ? 1 : 0;
    if (title) {
      c.fillStyle = 'rgba(6,10,28,.94)';
      c.fillRect(0, 0, 640, 480);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#7dffb0';
      let fs = progress === null && title.length < 14 ? 78 : 46;
      c.font = `700 ${fs}px "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
      fs = Math.min(fs, fs * 540 / c.measureText(title).width);
      c.font = `700 ${fs}px "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
      c.fillText(title, 320, 200);
      c.font = '500 27px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
      c.fillStyle = 'rgba(125,255,176,.78)';
      c.fillText(detail, 320, 262);
      if (progress !== null) {
        for (let i = 0; i < 20; i++) {
          c.fillStyle = i < Math.round(progress / 5) ? '#7dffb0' : 'rgba(125,255,176,.16)';
          c.fillRect(120 + i * 20, 308, 15, 20);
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
    material.blending = mode === 'mask' ? THREE.NoBlending : THREE.NormalBlending;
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
