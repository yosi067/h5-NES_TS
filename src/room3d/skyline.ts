/**
 * 窗外：遠、中、近三層城市（走動時前後錯開），以及雨和雪。
 *
 * 城市的圖片由 tools/room3d/paint.mjs 預先畫好，只下載現在這個時段的三張；
 * 天氣是即時算的，只有看得到窗戶時才會動。
 */
import * as THREE from 'three';
import type { Sky } from './lighting';
import { loadPicture, releaseAfterUpload } from './surfaces';

export type Weather = 'clear' | 'rain' | 'snow';

/** 每一層離窗戶多遠、一張圖有多寬（公尺）；圖橫向重複 1.6 次。 */
const LAYERS = [{ x: -27, w: 60 }, { x: -18.5, w: 41 }, { x: -11.5, w: 24 }];
const WIDE = 1.6, SHIFT = -0.3, MIDDLE_Z = 0.6;
const centreY = (w: number) => 1.6 + w / 2 * 0.06;
/** 三扇窗的位置（z）與大小。 */
export const WINDOWS = { x: -5.75, z: [1.8, -0.2, -2.2], width: 1.8, height: 3.1, y: 2.05 };

const flat = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`;

const city = /* glsl */`
uniform sampler2D tCity;
uniform vec3 uLight;
uniform vec4 uMist;
varying vec2 vUv;
void main() {
  vec4 c = texture2D( tCity, vec2( vUv.x * ${WIDE.toFixed(1)} + ( ${SHIFT.toFixed(1)} ), vUv.y ) );
  gl_FragColor = vec4( mix( c.rgb * uLight, uMist.rgb, uMist.a ), c.a );
}`;

const noise = /* glsl */`
float h1( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }`;

/** 雪：三層大小不同的雪花，越近越大越快。 */
const snow = /* glsl */`
uniform float uTime, uLight;
varying vec2 vUv;
${noise}
float layer( vec2 p, float speed, float size, float seed ) {
  p.y += uTime * speed;
  p.x += sin( uTime * 0.4 + p.y * 1.7 + seed ) * 0.12;
  vec2 cell = floor( p ), f = fract( p ) - 0.5;
  float r = h1( cell + seed );
  if ( r < 0.45 ) return 0.0;
  vec2 o = ( vec2( h1( cell + seed + 3.1 ), h1( cell + seed + 7.7 ) ) - 0.5 ) * 0.7;
  return smoothstep( size, size * 0.15, length( f - o ) ) * ( 0.35 + 0.65 * r );
}
void main() {
  vec2 p = vUv * vec2( 8.0, 4.0 );
  float s = layer( p * 9.0, 1.1, 0.13, 1.0 ) * 0.5 + layer( p * 5.0, 0.95, 0.12, 9.0 ) * 0.75 + layer( p * 2.6, 0.8, 0.10, 21.0 );
  gl_FragColor = vec4( vec3( 0.86, 0.9, 1.0 ) * uLight, min( s, 1.0 ) * 0.85 );
}`;

/** 窗外落下的雨絲：兩層細長的線，稍微斜著下。 */
const rain = /* glsl */`
uniform float uTime, uLight;
varying vec2 vUv;
${noise}
float layer( vec2 p, float speed, float seed ) {
  p.x += p.y * 0.05;
  float column = floor( p.x ), start = h1( vec2( column, seed ) );
  p.y += uTime * speed * ( 0.8 + 0.4 * start ) + start * 17.0;
  float cell = floor( p.y ), r = h1( vec2( column, cell + seed ) );
  if ( r < 0.6 ) return 0.0;
  vec2 f = vec2( fract( p.x ) - 0.5, fract( p.y ) );
  float edge = max( fwidth( p.x ) * 0.8, 0.045 );
  return smoothstep( edge, 0.0, abs( f.x + ( r - 0.8 ) * 1.4 ) ) * smoothstep( 0.0, 0.25, f.y ) * smoothstep( 0.75, 0.3, f.y ) * r;
}
void main() {
  vec2 p = vUv * vec2( 9.0, 4.5 );
  float s = layer( p * vec2( 24.0, 1.5 ), 9.0, 3.0 ) * 0.5 + layer( p * vec2( 13.0, 0.9 ), 7.5, 11.0 ) * 0.7;
  gl_FragColor = vec4( vec3( 0.72, 0.8, 0.95 ) * uLight, s * 0.5 );
}`;

const paneVertex = /* glsl */`
varying vec3 vAt;
void main() { vec4 at = modelMatrix * vec4( position, 1.0 ); vAt = at.xyz; gl_Position = projectionMatrix * viewMatrix * at; }`;

/** 玻璃上的水珠：小的停在原地，大的走走停停往下滑並留下水痕。每一顆都映著上下顛倒的城市。 */
const drops = /* glsl */`
uniform float uTime, uLight;
uniform sampler2D tCity;
uniform vec3 uCity;
varying vec3 vAt;
${noise}
/** xy 是離水珠中心多遠（-1…1），z 是遮住多少。 */
vec3 still( vec2 p, float scale, float seed ) {
  p *= scale;
  vec2 cell = floor( p ), f = fract( p ) - 0.5;
  float r = h1( cell + seed );
  if ( r < 0.42 ) return vec3( 0.0 );
  vec2 o = ( vec2( h1( cell + seed + 2.3 ), h1( cell + seed + 5.9 ) ) - 0.5 ) * 0.56;
  float size = 0.09 + 0.19 * fract( r * 17.3 ), life = fract( uTime * 0.03 + r * 9.0 );
  vec2 d = ( f - o ) / size;
  return vec3( d, smoothstep( 1.0, 0.72, length( d ) ) * smoothstep( 0.0, 0.08, life ) * smoothstep( 1.0, 0.7, life ) );
}
vec3 slide( vec2 p, float seed ) {
  float pitch = 11.0, column = floor( p.x * pitch ), r = h1( vec2( column, seed ) );
  if ( r < 0.3 ) return vec3( 0.0 );
  float x = fract( p.x * pitch ) - 0.5, run = uTime * ( 0.045 + 0.05 * r ) + r * 31.0;
  // 停一下、滑一段、再停一下。
  float y = fract( run + 0.035 * sin( run * 71.0 ) );
  float span = 3.4, head = ( 1.0 - y ) * span + 0.4;
  float wiggle = sin( p.y * 13.0 + r * 40.0 ) * 0.12 + sin( p.y * 5.0 + r * 9.0 ) * 0.1;
  vec2 d = vec2( ( x - wiggle ) / 0.24, ( p.y - head ) / 0.021 );
  d.y *= d.y > 0.0 ? 0.62 : 1.0;
  float drop = smoothstep( 1.0, 0.75, length( d ) );
  // 水痕：頭後面拖著一條，慢慢斷成小珠子。
  float tail = p.y - head, thin = 0.11 * ( 1.0 - smoothstep( 0.0, 0.75, tail ) );
  float beads = 0.55 + 0.45 * sin( p.y * 260.0 + r * 60.0 );
  float trail = step( 0.0, tail ) * smoothstep( thin, thin * 0.3, abs( x - wiggle ) ) * smoothstep( 0.75, 0.05, tail ) * mix( 1.0, beads, smoothstep( 0.05, 0.3, tail ) );
  if ( drop > 0.02 ) return vec3( d, drop );
  return vec3( ( x - wiggle ) / max( thin, 0.02 ), 0.25, trail * 0.75 );
}
void main() {
  vec2 p = vAt.zy;
  float fine = smoothstep( 0.012, 0.004, fwidth( p.y ) );
  vec3 a = slide( p, 3.0 ), b = still( p, 15.0, 7.0 ), c = still( p, 34.0, 19.0 );
  c.z *= fine;
  vec3 d = a.z > 0.05 ? a : b.z > c.z ? b : c;
  if ( d.z < 0.01 ) discard;
  // 視線穿過玻璃後落在遠處城市的哪裡；水珠像凸透鏡，影像上下左右相反。
  vec3 ray = vAt - cameraPosition;
  vec3 hit = cameraPosition + ray * ( ( ${LAYERS[0].x.toFixed(1)} - cameraPosition.x ) / min( ray.x, -0.05 ) );
  vec2 uv = vec2( ( ${MIDDLE_Z.toFixed(1)} - hit.z ) / ${(LAYERS[0].w * WIDE).toFixed(1)} + 0.5, ( hit.y - ${centreY(LAYERS[0].w).toFixed(2)} ) / ${(LAYERS[0].w / 2).toFixed(1)} + 0.5 );
  uv = vec2( uv.x * ${WIDE.toFixed(1)} + ( ${SHIFT.toFixed(1)} ), uv.y ) + vec2( d.x, -d.y ) * vec2( 0.05, 0.17 );
  vec3 color = textureLod( tCity, uv, 3.0 ).rgb * uCity;
  float rim = smoothstep( 0.55, 1.0, length( d.xy ) );
  color *= 1.05 - 0.65 * rim * smoothstep( -0.4, 0.8, d.y );
  color += vec3( 0.9, 0.95, 1.0 ) * uLight * ( smoothstep( 0.42, 0.1, length( d.xy - vec2( -0.35, 0.42 ) ) ) * 0.5 + rim * smoothstep( 0.2, -0.9, d.y ) * 0.22 );
  gl_FragColor = vec4( color, d.z * 0.92 );
}`;

const MISTS: Record<Weather, Record<Sky, [string, [number, number, number]]>> = {
  clear: { day: ['#ffffff', [0, 0, 0]], dusk: ['#ffffff', [0, 0, 0]], night: ['#ffffff', [0, 0, 0]] },
  rain: { day: ['#a9b6c0', [0.62, 0.42, 0.16]], dusk: ['#8f7f86', [0.55, 0.36, 0.14]], night: ['#1d2138', [0.42, 0.26, 0.1]] },
  snow: { day: ['#a7b6c6', [0.62, 0.4, 0.16]], dusk: ['#c9b2ac', [0.4, 0.26, 0.1]], night: ['#30365a', [0.34, 0.2, 0.08]] },
};

export class Skyline {
  readonly group = new THREE.Group();
  weather: Weather = 'clear';
  private readonly layers: Array<THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>>;
  private readonly falling = new Map<Weather, THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>>();
  private readonly panes: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  private readonly pictures = new Map<Sky, Promise<THREE.Texture[]>>();
  private readonly ready = new Map<Sky, THREE.Texture[]>();
  private light = 1;
  private readonly spots = WINDOWS.z.map((z) => new THREE.Vector3(WINDOWS.x, WINDOWS.y, z));
  private readonly probe = new THREE.Vector3();

  constructor(private readonly small: boolean) {
    this.layers = LAYERS.map(({ x, w }, depth) => {
      const material = new THREE.ShaderMaterial({ vertexShader: flat, fragmentShader: city, transparent: depth > 0, depthWrite: depth === 0, uniforms: { tCity: { value: null }, uLight: { value: new THREE.Color() }, uMist: { value: new THREE.Vector4() } } });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w * WIDE, w / 2), material);
      mesh.position.set(x, centreY(w), MIDDLE_Z);
      mesh.rotation.y = Math.PI / 2;
      mesh.renderOrder = -10 + depth;
      mesh.visible = false;
      this.group.add(mesh);
      return mesh;
    });
    for (const [kind, fragmentShader] of [['snow', snow], ['rain', rain]] as Array<[Weather, string]>) {
      const material = new THREE.ShaderMaterial({ vertexShader: flat, fragmentShader, transparent: true, depthWrite: false, uniforms: { uTime: { value: 0 }, uLight: { value: 1 } } });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(9, 4.5), material);
      mesh.position.set(-6.4, 1.7, 0.2);
      mesh.rotation.y = Math.PI / 2;
      mesh.renderOrder = -5;
      mesh.visible = false;
      this.falling.set(kind, mesh);
      this.group.add(mesh);
    }
    const wet = new THREE.ShaderMaterial({ vertexShader: paneVertex, fragmentShader: drops, transparent: true, depthWrite: false, uniforms: { uTime: { value: 0 }, uLight: { value: 1 }, tCity: { value: null }, uCity: { value: new THREE.Color() } } });
    const pane = new THREE.PlaneGeometry(WINDOWS.width, WINDOWS.height);
    for (const spot of this.spots) {
      const mesh = new THREE.Mesh(pane, wet);
      // 貼著玻璃的內側，在窗框後面。
      mesh.position.copy(spot).setX(WINDOWS.x - 0.098);
      mesh.rotation.y = Math.PI / 2;
      mesh.renderOrder = -4;
      mesh.visible = false;
      this.panes.push(mesh);
      this.group.add(mesh);
    }
  }

  /** 下載某個時段的城市；換燈光之前先等它好，畫面才不會先黑一下。 */
  load(sky: Sky): Promise<unknown> {
    let job = this.pictures.get(sky);
    if (!job) {
      job = Promise.all([0, 1, 2].map(async (depth) => {
        const texture = await loadPicture(`assets/room3d/paint/city-${sky}-${depth}${this.small ? '-small' : ''}.webp`);
        texture.wrapS = THREE.RepeatWrapping;
        releaseAfterUpload(texture);
        return texture;
      }));
      this.pictures.set(sky, job);
      job.then((textures) => this.ready.set(sky, textures), () => { this.pictures.delete(sky); });
    }
    return job;
  }

  /** @param glow 夜裡窗景的亮度（跟著燈光情境）。 */
  show(sky: Sky, glow: number): void {
    this.light = { day: 1.7, dusk: 1.15, night: 0.35 + 1.15 * glow }[sky];
    const textures = this.ready.get(sky);
    const [mist, amount] = MISTS[this.weather][sky], tone = new THREE.Color(mist).multiplyScalar(sky === 'day' ? 1.35 : 1), grey = this.weather === 'clear' ? 1 : this.weather === 'rain' ? 0.6 : sky === 'day' ? 0.66 : 0.82;
    this.layers.forEach((mesh, depth) => {
      const { uniforms } = mesh.material;
      // 圖片沒下載成功就留著上一張，再沒有就不畫（看到房間的底色）。
      if (textures) uniforms.tCity.value = textures[depth];
      mesh.visible = Boolean(uniforms.tCity.value);
      uniforms.uLight.value.setScalar(this.light * grey);
      uniforms.uMist.value.set(tone.r, tone.g, tone.b, amount[depth]);
    });
    for (const [kind, mesh] of this.falling) {
      mesh.visible = kind === this.weather;
      mesh.material.uniforms.uLight.value = { day: 1.5, dusk: 1, night: 0.75 }[sky];
    }
    const { uniforms } = this.panes[0].material;
    uniforms.tCity.value = this.layers[0].material.uniforms.tCity.value;
    uniforms.uCity.value.setScalar(this.light * 0.85);
    uniforms.uLight.value = { day: 1.3, dusk: 0.8, night: 0.4 }[sky];
    for (const mesh of this.panes) mesh.visible = this.weather === 'rain' && Boolean(uniforms.tCity.value);
  }

  /** @returns 窗外有東西在動，而且看得到。 */
  update(dt: number, camera: THREE.Camera): boolean {
    if (this.weather === 'clear' || !this.inView(camera)) return false;
    for (const mesh of [...this.falling.values(), this.panes[0]]) mesh.material.uniforms.uTime.value += dt;
    return true;
  }

  private inView(camera: THREE.Camera): boolean {
    return this.spots.some((spot) => {
      const { x, y, z } = this.probe.copy(spot).project(camera);
      return z < 1 && Math.abs(x) < 1.35 && Math.abs(y) < 1.8;
    });
  }

  dispose(): void {
    for (const textures of this.ready.values()) for (const texture of textures) texture.dispose();
    for (const mesh of [...this.layers, ...this.falling.values(), ...this.panes]) { mesh.geometry.dispose(); mesh.material.dispose(); }
  }
}
