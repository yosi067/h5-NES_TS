/**
 * 收藏室燈光。
 *
 * 手機也要順，所以只有少數幾盞是即時光；其餘（霓虹、層板燈、螢幕餘光）在載入時算進每個頂點，
 * 換情境時重算一次即可，畫面每一幀不必再付出成本。
 */
import * as THREE from 'three';
import type { QualityProfile } from './quality';

export type MoodKey = 'day' | 'dusk' | 'neon' | 'loft' | 'cinema';
export type Sky = 'day' | 'dusk' | 'night';

type GroupKey = 'window' | 'sky' | 'shelf' | 'lounge' | 'neonA' | 'neonB' | 'neonC' | 'hex' | 'desk' | 'vending' | 'led';

export interface Mood {
  key: MoodKey;
  label: string;
  /** 燈光選單上的色塊（由上到下）。 */
  swatch: [string, string];
  exposure: number;
  /** 光暈的強度與門檻：天亮時只有真正的光源才有光暈。 */
  bloom: [strength: number, threshold: number];
  ambient: number;
  environment: number;
  sky: Sky;
  /** 從窗外照進來的光：太陽或月光。距離不影響亮度。 */
  sun: { from: Vec3; to: Vec3; color: string; power: number };
  /** 天花板與地面反射的環境色。 */
  hemisphere: [string, string];
  /** 窗邊補光的顏色。 */
  windowTint: string;
  /** 沒在玩遊戲時，電視照在房間裡的固定光；不跟著示範畫面變化，房間才不會閃。 */
  tv: string;
  groups: Record<GroupKey, number>;
  /** 電腦燈條的顏色；使用者可以自己換。 */
  deskTint?: string;
}

type Vec3 = [number, number, number];
const MOON = { from: [-9.2, 5.2, 2.2] as Vec3, to: [-1.2, 0, -1.4] as Vec3, color: '#7f9dff', power: 4 };
const NIGHT: Pick<Mood, 'sky' | 'hemisphere' | 'windowTint' | 'tv'> = { sky: 'night', hemisphere: ['#8f9dff', '#5a3524'], windowTint: '#4d6dff', tv: '#33466f' };

export const MOODS: Mood[] = [
  {
    key: 'day', label: '白天', swatch: ['#8fc6ee', '#f6ead2'], exposure: 1.3, bloom: [0.1, 2.6], ambient: 3.1, environment: 0.9, sky: 'day',
    sun: { from: [-9.4, 6.4, 3.4], to: [-1.6, 0, -0.9], color: '#fff1d8', power: 7 }, hemisphere: ['#e4efff', '#b08a68'], windowTint: '#d6e8ff', tv: '#1b2230',
    groups: { window: 1.9, sky: 1, shelf: 0.5, lounge: 0.12, neonA: 0.3, neonB: 0.3, neonC: 0.3, hex: 0.45, desk: 0.6, vending: 0.8, led: 0.3 },
  },
  {
    key: 'dusk', label: '黃昏', swatch: ['#f08a4b', '#5b3a6e'], exposure: 1.08, bloom: [0.26, 1.5], ambient: 1.05, environment: 0.75, sky: 'dusk',
    sun: { from: [-10, 3.7, 3.6], to: [1.2, 0.75, -3.4], color: '#ff9a4a', power: 11 }, hemisphere: ['#ffc6a0', '#7a4a3a'], windowTint: '#ff9d66', tv: '#2a2a40',
    groups: { window: 1.1, sky: 0.36, shelf: 0.6, lounge: 1.2, neonA: 0.55, neonB: 0.55, neonC: 0.6, hex: 0.55, desk: 0.75, vending: 0.95, led: 0.55 },
  },
  { ...NIGHT, key: 'neon', label: '霓虹夜', swatch: ['#ff4f98', '#2a2f7a'], exposure: 1.0, bloom: [0.42, 1.05], ambient: 0.5, environment: 0.62, sun: MOON, groups: { window: 1, sky: 0, shelf: 0.7, lounge: 0.55, neonA: 1, neonB: 1, neonC: 1, hex: 1, desk: 1, vending: 1, led: 0.8 } },
  { ...NIGHT, key: 'loft', label: '暖光', swatch: ['#ffc46b', '#6b3a1f'], exposure: 1.05, bloom: [0.36, 1.05], ambient: 1.25, environment: 0.85, sun: { ...MOON, power: 2 }, groups: { window: 0.5, sky: 0, shelf: 1.25, lounge: 3.2, neonA: 0.5, neonB: 0.4, neonC: 0.5, hex: 0.35, desk: 0.6, vending: 0.9, led: 0.75 } },
  { ...NIGHT, key: 'cinema', label: '電影院', swatch: ['#2b2f45', '#0c0d14'], exposure: 0.95, bloom: [0.36, 1.05], ambient: 0.1, environment: 0.2, sun: { ...MOON, power: 1.7 }, groups: { window: 0.4, sky: 0, shelf: 0.14, lounge: 0.06, neonA: 0.3, neonB: 0.3, neonC: 0.25, hex: 0.3, desk: 0.3, vending: 0.5, led: 0.45 } },
];

/** 燈光選單的最後一項：跟著現在的時間換。 */
export const TIME_MOOD = { key: 'time' as const, label: '隨時間', swatch: ['#8fc6ee', '#2a2f7a'] as [string, string] };

/** 清晨與傍晚是橘色的斜光，白天亮，入夜開霓虹。 */
export function moodAt(date: Date): MoodKey {
  const hour = date.getHours() + date.getMinutes() / 60;
  if (hour >= 6.5 && hour < 16.5) return 'day';
  return (hour >= 5.5 && hour < 6.5) || (hour >= 16.5 && hour < 18.75) ? 'dusk' : 'neon';
}

/** 使用者親手開關的燈；沒動過的照情境走。 */
export type SwitchKey = 'neonA' | 'neonB' | 'neonC' | 'lounge';
export function withSwitches(mood: Mood, switches: Partial<Record<SwitchKey, boolean>>, deskTint?: string): Mood {
  const groups = { ...mood.groups };
  for (const [key, on] of Object.entries(switches) as Array<[SwitchKey, boolean]>) {
    const full = key === 'lounge' ? 2.2 : 1;
    groups[key] = on ? Math.max(groups[key], full) : 0.02;
  }
  return { ...mood, groups, deskTint };
}

/** 發光零件的角色 → 顏色、強度與所屬燈組。 */
export const EMITTERS: Record<string, { color: string; intensity: number; group: GroupKey }> = {
  neon_a: { color: '#ff2f86', intensity: 5.2, group: 'neonA' },
  neon_b: { color: '#25d8ff', intensity: 4.6, group: 'neonB' },
  neon_c: { color: '#ffa21f', intensity: 4.8, group: 'neonC' },
  hex: { color: '#7a4dff', intensity: 1.25, group: 'hex' },
  bulb: { color: '#ffbe78', intensity: 5, group: 'lounge' },
  shelf_led: { color: '#ffb066', intensity: 2.2, group: 'led' },
  media_led: { color: '#ff7a3c', intensity: 2.6, group: 'led' },
  led_strip: { color: '#ffb066', intensity: 2.4, group: 'led' },
  track_lamp: { color: '#ffe2ba', intensity: 5, group: 'shelf' },
  // 燈箱面積大，超過光暈門檻（1.05）會把前面的飲料洗白。
  vending: { color: '#f3faff', intensity: 0.86, group: 'vending' },
  vend_sign: { color: '#ffffff', intensity: 1, group: 'vending' },
  vend_price: { color: '#ffffff', intensity: 0.55, group: 'vending' },
  vend_btn: { color: '#4cc3ff', intensity: 2.2, group: 'vending' },
  // 扭蛋機的燈箱招牌與窗子裡的卡片。
  gacha_sign: { color: '#ffffff', intensity: 0.95, group: 'vending' },
  gacha_card: { color: '#ffffff', intensity: 0.42, group: 'vending' },
  marquee: { color: '#ffffff', intensity: 1.7, group: 'neonC' },
  rgb: { color: '#ff3fd0', intensity: 2.6, group: 'desk' },
};

/** 烘焙到頂點的次要光源（位置、顏色、強度、柔化半徑）。 */
interface BakedLight { p: [number, number, number]; color: string; power: number; soft: number; group: GroupKey }

const BAKED: BakedLight[] = [
  { p: [-3.55, 2.68, -3.72], color: '#ff2f86', power: 5.4, soft: 0.42, group: 'neonA' },
  { p: [-2.1, 2.68, -3.72], color: '#ff2f86', power: 5.4, soft: 0.42, group: 'neonA' },
  { p: [-2.85, 2.95, -3.68], color: '#25d8ff', power: 3.6, soft: 0.4, group: 'neonB' },
  { p: [5.4, 2.72, -1.55], color: '#ffa21f', power: 4.2, soft: 0.42, group: 'neonC' },
  { p: [5.4, 2.72, -0.55], color: '#ffa21f', power: 4.2, soft: 0.42, group: 'neonC' },
  { p: [-4.75, 2.3, -3.6], color: '#7a4dff', power: 6.5, soft: 0.5, group: 'hex' },
  { p: [-4.85, 1.3, 1.5], color: '#e24bff', power: 4.6, soft: 0.5, group: 'desk' },
  { p: [4.65, 1.25, 1.1], color: '#a9e4ff', power: 6, soft: 0.5, group: 'vending' },
  { p: [-3.9, 0.42, -2.75], color: '#ff8a3c', power: 1.5, soft: 0.3, group: 'led' },
  { p: [-1.8, 0.42, -2.75], color: '#ff8a3c', power: 1.5, soft: 0.3, group: 'led' },
  { p: [-2.85, 2.35, -1.0], color: '#ffbe78', power: 7, soft: 0.6, group: 'lounge' },
  ...[0.3, 1.7, 3.1, 4.6].flatMap((x): BakedLight[] => [2.35, 1.0].map((y) => ({ p: [x, y, -3.25], color: '#ffb87a', power: 1.0, soft: 0.6, group: 'led' }))),
  ...[-4.3, -3.3, -2.3, -1.4].map((x): BakedLight => ({ p: [x, 1.15, -2.55], color: '#ffd9b0', power: 0.5, soft: 0.35, group: 'led' })),
  { p: [4.2, 1.5, -1.0], color: '#8f8dff', power: 3.4, soft: 0.6, group: 'neonB' },
  { p: [4.0, 0.7, -0.6], color: '#ffc9a0', power: 1.8, soft: 0.5, group: 'neonC' },
  { p: [-5.3, 2.0, -1.6], color: '#4d6dff', power: 7, soft: 1.1, group: 'window' },
  { p: [-5.3, 2.0, 1.2], color: '#4d6dff', power: 7, soft: 1.1, group: 'window' },
  // 白天的天光在室內來回反射：幾個很柔的大光源，讓房間深處也是亮的。
  { p: [-3.6, 2.2, 0.4], color: '#ffffff', power: 9, soft: 1.8, group: 'sky' },
  { p: [0.2, 2.0, 0.8], color: '#fff4e4', power: 8, soft: 1.8, group: 'sky' },
  { p: [3.4, 1.9, 0.2], color: '#ffeeda', power: 7, soft: 1.8, group: 'sky' },
];

export class RoomLighting {
  readonly group = new THREE.Group();
  /** 電視照亮房間的光；顏色與強度跟著遊戲畫面走。 */
  readonly tvLight = new THREE.SpotLight('#9fc4ff', 0, 9, 1.25, 1, 1.0);
  mood: Mood = MOODS[2];

  private readonly hemisphere = new THREE.HemisphereLight('#8f9dff', '#5a3524', 0.3);
  /** 窗外的主光：夜裡是月光，白天與黃昏是太陽。 */
  private readonly sun = new THREE.SpotLight('#7f9dff', 0, 0, 0.62, 0.5, 0);
  private readonly shelfSpot = new THREE.SpotLight('#ffd3a0', 0, 10, 0.92, 0.9, 1.4);
  private readonly loungeSpot = new THREE.SpotLight('#ffc182', 0, 7, 0.95, 0.9, 1.5);
  private readonly baked: THREE.BufferGeometry[] = [];

  constructor(readonly quality: QualityProfile) {
    this.shelfSpot.position.set(2.4, 3.02, 0.9);
    this.shelfSpot.target.position.set(2.8, 1.35, -3.9);
    this.loungeSpot.position.set(-2.85, 2.9, -0.9);
    this.loungeSpot.target.position.set(-2.85, 0, -0.85);
    // 窗外的光一定要有影子，否則會穿牆；只夠一盞時先給它。
    const shadowed = [this.sun, this.shelfSpot, this.loungeSpot].slice(0, quality.shadowLights);
    for (const light of [this.sun, this.shelfSpot, this.loungeSpot]) {
      this.group.add(light, light.target);
      if (!shadowed.includes(light)) continue;
      light.castShadow = true;
      light.shadow.mapSize.setScalar(quality.shadowSize);
      light.shadow.camera.near = 0.3;
      light.shadow.camera.far = 18;
      light.shadow.bias = -0.0004;
      light.shadow.normalBias = 0.02;
      light.shadow.radius = 3;
    }
    this.group.add(this.hemisphere, this.tvLight, this.tvLight.target);
  }

  /** 讓電視光從某一台螢幕的位置照出去。 */
  aimTv(center: THREE.Vector3, normal: THREE.Vector3): void {
    this.tvLight.position.copy(center).addScaledVector(normal, 0.12);
    this.tvLight.target.position.copy(center).addScaledVector(normal, 3);
    this.tvLight.target.position.y -= 0.7;
    this.tvLight.target.updateMatrixWorld();
    this.tvLight.angle = 1.25;
  }

  /** 玩掌機時改當閱讀燈：從左上方照著機身，液晶才看得清楚。 */
  aimLamp(center: THREE.Vector3, normal: THREE.Vector3): void {
    this.tvLight.position.copy(center).addScaledVector(normal, 0.6).add(new THREE.Vector3(-0.35, 0.5, 0));
    this.tvLight.target.position.copy(center).add(new THREE.Vector3(0, -0.04, 0));
    this.tvLight.target.updateMatrixWorld();
    this.tvLight.angle = 0.42;
  }

  /** 登記要接受烘焙光的網格（世界座標）。 */
  register(geometry: THREE.BufferGeometry): void {
    this.baked.push(geometry);
  }

  apply(mood: Mood): void {
    this.mood = mood;
    const g = mood.groups;
    this.hemisphere.intensity = mood.ambient;
    this.hemisphere.color.set(mood.hemisphere[0]);
    this.hemisphere.groundColor.set(mood.hemisphere[1]);
    this.sun.position.set(...mood.sun.from);
    this.sun.target.position.set(...mood.sun.to);
    this.sun.target.updateMatrixWorld();
    this.sun.color.set(mood.sun.color);
    this.sun.intensity = mood.sun.power;
    this.shelfSpot.intensity = 21 * g.shelf;
    this.loungeSpot.intensity = 20 * g.lounge;
    for (const geometry of this.baked) this.bake(geometry);
  }

  /** 某一點目前收到的烘焙光（給會移動的卡帶使用）。 */
  sample(x: number, y: number, z: number, nx: number, ny: number, nz: number, out: THREE.Color): THREE.Color {
    out.setRGB(0, 0, 0);
    for (const light of this.activeLights()) {
      if (light.group === 'led') continue; // 卡帶牆自己計算層板燈
      const dx = light.p[0] - x, dy = light.p[1] - y, dz = light.p[2] - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      const facing = (dx * nx + dy * ny + dz * nz) / Math.sqrt(d2 + 1e-6) * 0.78 + 0.22;
      if (facing <= 0) continue;
      const e = facing / (d2 + light.soft * light.soft) * fade(d2);
      out.r += light.rgb[0] * e; out.g += light.rgb[1] * e; out.b += light.rgb[2] * e;
    }
    return out;
  }

  private cache: { mood: Mood; lights: Array<BakedLight & { rgb: number[] }> } | null = null;

  private activeLights(): Array<BakedLight & { rgb: number[] }> {
    if (this.cache?.mood !== this.mood) {
      const color = new THREE.Color();
      this.cache = {
        mood: this.mood,
        lights: BAKED.map((light) => {
          color.set(light.group === 'window' ? this.mood.windowTint : light.group === 'desk' ? this.mood.deskTint ?? light.color : light.color).multiplyScalar(light.power * this.mood.groups[light.group]);
          return { ...light, rgb: [color.r, color.g, color.b] };
        }).filter((light) => Math.max(...light.rgb) > 0.01),
      };
    }
    return this.cache.lights;
  }

  private bake(geometry: THREE.BufferGeometry): void {
    const p = geometry.getAttribute('position').array as Float32Array;
    const n = geometry.getAttribute('normal').array as Int8Array;
    const attribute = geometry.getAttribute('aBake') as THREE.BufferAttribute;
    const out = attribute.array as Float32Array;
    const lights = this.activeLights();
    for (let i = 0, count = attribute.count; i < count; i++) {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      const nx = n[i * 4] / 127, ny = n[i * 4 + 1] / 127, nz = n[i * 4 + 2] / 127;
      let r = 0, g = 0, b = 0;
      for (const light of lights) {
        const dx = light.p[0] - x, dy = light.p[1] - y, dz = light.p[2] - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > 36) continue;
        const facing = (dx * nx + dy * ny + dz * nz) / Math.sqrt(d2 + 1e-6) * 0.78 + 0.22;
        if (facing <= 0) continue;
        const e = facing / (d2 + light.soft * light.soft) * fade(d2);
        r += light.rgb[0] * e; g += light.rgb[1] * e; b += light.rgb[2] * e;
      }
      // 頂點已有的環境遮蔽順便擋掉縫隙裡的光。
      const open = out[i * 4 + 3];
      const block = 0.25 + 0.75 * open;
      out[i * 4] = r * block; out[i * 4 + 1] = g * block; out[i * 4 + 2] = b * block;
    }
    attribute.needsUpdate = true;
  }
}

/** 6 公尺外平滑歸零，不留下明顯的光圈邊界。 */
function fade(d2: number): number {
  const t = Math.max(0, 1 - d2 / 36);
  return t * t;
}
