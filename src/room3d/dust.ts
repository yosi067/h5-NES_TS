/**
 * 吹卡帶時從插卡口飛出來的東西：細灰、灰霧、棉絮，以及看得見的那口氣。
 * 每一粒的軌跡都是時間的函數，整團只要一次繪製，也不用每幀上傳資料。
 */
import * as THREE from 'three';
import { makeCanvas } from './textures';

/** 細灰、灰霧、棉絮、吹出來的氣。 */
const GRAINS = 340, HAZE = 26, LINT = 7, BREATH = 30;
const COUNT = GRAINS + HAZE + LINT + BREATH;

/** 四格圖：圓粒、霧團、兩種捲曲的棉絮。 */
function particleSheet(): THREE.CanvasTexture {
  const cell = 64, [canvas, c] = makeCanvas(cell * 4, cell);
  const soft = (x: number, reach: number, stops: Array<[number, number]>) => {
    const g = c.createRadialGradient(x, 32, 0, x, 32, reach);
    for (const [at, alpha] of stops) g.addColorStop(at, `rgba(255,255,255,${alpha})`);
    c.fillStyle = g;
    c.fillRect(x - 32, 0, 64, 64);
  };
  soft(32, 30, [[0, 1], [0.45, 0.95], [1, 0]]);
  soft(96, 31, [[0, 0.75], [0.35, 0.42], [0.7, 0.12], [1, 0]]);
  // 霧團不要是正圓：疊幾個缺口。
  c.globalCompositeOperation = 'destination-out';
  for (const [x, y, r] of [[78, 18, 15], [115, 44, 17], [90, 52, 11]]) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(0,0,0,.55)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.fillRect(64, 0, 64, 64);
  }
  c.globalCompositeOperation = 'source-over';
  c.strokeStyle = '#fff';
  c.lineCap = 'round';
  // 棉絮：幾根細纖維鬆鬆地纏在一起，不是一條線。
  const strands: Array<[number, number[][]]> = [
    [160, [[-24, 6, -8, -12, 6, 2, 22, -7], [-18, 10, -4, 2, 8, -10, 19, 3], [-10, -7, 0, 3, 9, 8, 15, 5]]],
    [224, [[-20, -5, -9, 10, 7, 9, 23, 1], [-15, 3, -2, -9, 9, -5, 17, 9], [-22, 8, -10, 3, 0, 6, 9, -9], [-5, 11, 4, 2, 10, 4, 14, -8]]],
  ];
  for (const [x, lines] of strands) lines.forEach(([ax, ay, bx, by, cx, cy, dx, dy], i) => {
    c.lineWidth = 1.1 + (i % 2) * 0.7;
    c.globalAlpha = 0.85 - i * 0.14;
    c.beginPath();
    c.moveTo(x + ax, 32 + ay);
    c.bezierCurveTo(x + bx, 32 + by, x + cx, 32 + cy, x + dx, 32 + dy);
    c.stroke();
  });
  c.globalAlpha = 1;
  const map = new THREE.CanvasTexture(canvas);
  map.generateMipmaps = true;
  return map;
}

export interface Puff {
  /** 插卡口中心、左右方向、上方、朝向玩家的方向。 */
  mouth: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3; toward: THREE.Vector3;
  /** 插卡口的寬與高。 */
  width: number; height: number;
  /** 嘴巴的位置，氣從這裡吹過來。 */
  lips: THREE.Vector3;
  /** 從左吹到右要幾秒；負數代表從右吹到左。 */
  sweep: number;
  /** 0–1：吹得多用力、積了多少灰。 */
  force: number; dirt: number;
}

export class Dust {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private age = Infinity;
  private span = 0;

  constructor() {
    const geometry = new THREE.BufferGeometry();
    const add = (name: string, size: number) => geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(COUNT * size), size));
    add('position', 3); add('aBurst', 3); add('aDrift', 3); add('aLook', 4); add('aTime', 2);
    this.points = new THREE.Points(geometry, new THREE.ShaderMaterial({
      uniforms: { uAge: { value: 0 }, uHeight: { value: 800 }, uLight: { value: new THREE.Color('#e3d6c2') }, uMap: { value: particleSheet() } },
      transparent: true, depthWrite: false,
      vertexShader: `
        attribute vec3 aBurst, aDrift; attribute vec4 aLook; attribute vec2 aTime;
        uniform float uAge, uHeight; varying float vAlpha, vSpin, vCell, vLong;
        void main() {
          float t = uAge - aTime.x, k = clamp(t / aTime.y, 0., 1.);
          // 一開始被氣彈出來，很快就慢下來；之後跟著氣流飄，並且慢慢往下沉。
          vec3 p = position + aBurst * (1. - exp(-5.5 * max(t, 0.))) / 5.5 + aDrift * max(t, 0.);
          float w = aLook.w * 6.2831;
          p += vec3(sin(w + t * 3.1), sin(w * 1.7 + t * 2.3), cos(w + t * 2.7)) * .012 * k;
          p.y -= .035 * t * t * step(aLook.y, .5);
          vec4 view = modelViewMatrix * vec4(p, 1.);
          gl_Position = projectionMatrix * view;
          float grow = aLook.y > .5 && aLook.y < 1.5 ? 1. + 2.2 * k : aLook.y > 2.5 ? .5 + 2.6 * k : 1.;
          // 剛飛出來的灰很快，眼睛看到的是一道細痕。
          vec2 rush = (modelViewMatrix * vec4(aBurst * exp(-5.5 * max(t, 0.)) + aDrift, 0.)).xy;
          vLong = aLook.y < .5 ? 1. + min(length(rush) * .014 / aLook.x, 7.) : 1.;
          gl_PointSize = t < 0. || k >= 1. ? 0. : max(1.3, aLook.x * grow * projectionMatrix[1][1] * uHeight * .5 / -view.z) * vLong;
          vAlpha = aLook.z * smoothstep(0., aLook.y > .5 ? .22 : .04, k) * (1. - smoothstep(.45, 1., k));
          vCell = aLook.y < .5 ? 0. : aLook.y < 1.5 || aLook.y > 2.5 ? 1. : 2. + step(.5, aLook.w);
          vSpin = aLook.y < .5 ? atan(rush.y, rush.x) : aLook.y < 2.5 && aLook.y > 1.5 ? w + t * (aLook.w - .5) * 7. : w;
          if (t < 0. || k >= 1.) gl_Position = vec4(2., 2., 2., 1.);
        }`,
      fragmentShader: `
        uniform sampler2D uMap; uniform vec3 uLight; varying float vAlpha, vSpin, vCell, vLong;
        void main() {
          vec2 q = gl_PointCoord - .5; float s = sin(vSpin), c = cos(vSpin);
          q = vec2(q.x * c - q.y * s, (q.x * s + q.y * c) * vLong) + .5;
          if (q.x < 0. || q.x > 1. || q.y < 0. || q.y > 1.) discard;
          float a = texture2D(uMap, vec2((vCell + clamp(q.x, .02, .98)) / 4., q.y)).a * vAlpha / (.55 + .45 * vLong);
          if (a < .004) discard;
          gl_FragColor = vec4(uLight, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 5;
    const size = new THREE.Vector2();
    this.points.onBeforeRender = (renderer) => {
      this.points.material.uniforms.uHeight.value = renderer.getRenderTarget()?.height ?? renderer.getDrawingBufferSize(size).y;
      this.points.material.uniformsNeedUpdate = true;
    };
  }

  /** 灰塵吃到的光：跟著房間的燈光變暗或變亮。 */
  light(color: THREE.ColorRepresentation, amount: number): void {
    (this.points.material.uniforms.uLight.value as THREE.Color).set(color).multiplyScalar(amount);
  }

  blow({ mouth, right, up, toward, width, height, lips, sweep, force, dirt }: Puff): void {
    const { attributes } = this.points.geometry, at = new THREE.Vector3(), go = new THREE.Vector3(), drift = new THREE.Vector3();
    const set = (name: string, i: number, ...values: number[]) => (attributes[name].array as Float32Array).set(values, i * values.length);
    const random = (a: number, b: number) => a + Math.random() * (b - a);
    const seconds = Math.abs(sweep);
    this.span = 0;
    for (let i = 0; i < COUNT; i++) {
      const kind = i < GRAINS ? 0 : i < GRAINS + HAZE ? 1 : i < GRAINS + HAZE + LINT ? 2 : 3;
      const along = kind === 3 ? (i - GRAINS - HAZE - LINT + Math.random()) / BREATH : Math.random();
      const across = (sweep < 0 ? 1 - along : along) - 0.5;
      const start = along * seconds + random(0, 0.07), life = [random(0.5, 1.5), random(0.7, 1.3), random(1.2, 2), 0.3][kind];
      if (kind === 3) {
        // 氣從嘴邊吹向正在清的那一段，散開後就消失。
        at.copy(lips);
        go.copy(mouth).addScaledVector(right, across * width).sub(lips);
        drift.copy(go).multiplyScalar(1 / life).addScaledVector(up, random(-0.1, 0.1)).addScaledVector(right, random(-0.12, 0.12));
        set('position', i, at.x, at.y, at.z);
        set('aBurst', i, 0, 0, 0);
        set('aDrift', i, drift.x, drift.y, drift.z);
        set('aLook', i, random(0.045, 0.08), kind, 0.032 * force, Math.random());
        set('aTime', i, Math.max(0, along * seconds - 0.16), life);
      } else {
        const rise = random(-0.5, 0.5);
        at.copy(mouth).addScaledVector(right, across * width).addScaledVector(up, rise * height);
        // 大多往上、往外彈；只有一些往下掉。
        const lift = Math.random() < 0.78 ? random(0.25, 1) : -random(0.1, 0.5), power = force * [random(0.25, 1.5), random(0.25, 0.8), random(0.4, 0.9)][kind];
        go.copy(toward).multiplyScalar(random(0.25, 0.7)).addScaledVector(up, lift).addScaledVector(right, across * 0.9 + random(-0.35, 0.35)).multiplyScalar(power);
        drift.copy(toward).multiplyScalar(-0.05).addScaledVector(up, random(0, 0.045)).addScaledVector(right, random(-0.03, 0.03));
        const size = [0.0005 + 0.0021 * Math.random() ** 3.2, random(0.035, 0.08), random(0.007, 0.012)][kind];
        const alpha = [random(0.3, 0.95), 0.14, 0.5][kind] * (Math.random() < dirt ? 1 : 0);
        set('position', i, at.x, at.y, at.z);
        set('aBurst', i, go.x, go.y, go.z);
        set('aDrift', i, drift.x, drift.y, drift.z);
        set('aLook', i, size, kind, alpha, Math.random());
        set('aTime', i, start, life);
      }
      this.span = Math.max(this.span, start + life);
    }
    for (const name of Object.keys(attributes)) attributes[name].needsUpdate = true;
    this.age = 0;
    this.points.visible = true;
  }

  update(dt: number): boolean {
    if (this.age >= this.span) { this.points.visible = false; return false; }
    this.age += dt;
    this.points.material.uniforms.uAge.value = this.age;
    return true;
  }

  dispose(): void {
    (this.points.material.uniforms.uMap.value as THREE.Texture).dispose();
    this.points.material.dispose();
    this.points.geometry.dispose();
  }
}
