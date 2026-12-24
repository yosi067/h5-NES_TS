/**
 * 茶几上最近玩過的卡帶：平放、標籤朝上，點了就直接插進主機繼續玩。
 * 紀錄沿用大廳原本的「最近玩過」，這裡只讀不寫。
 */
import * as THREE from 'three';
import type { RomInfo, SystemKey } from '../app/types';
import type { RecentEntry } from '../features/lobby-prefs';
import { type CartridgeWall, cartScale, type HeroCart } from './cartridges';

export interface RecentGame { system: SystemKey; index: number; rom: RomInfo; at: number }

/** 茶几桌面的高度，以及三個空位（x、z、轉幾度）：避開兩支手把、杯子與靠電視那排飲料。 */
const TOP = 0.4065;
const SPOTS: Array<[number, number, number]> = [[-2.81, -0.87, 4], [-3.1, -0.765, -7], [-2.5, -0.8, 9]];

/** 距離現在多久，用平常說話的方式。 */
export function sinceText(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 2) return '剛剛';
  if (minutes < 60) return `${minutes} 分鐘前`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} 小時前`;
  const days = Math.floor(minutes / 1440);
  if (days === 1) return '昨天';
  if (days < 30) return `${days} 天前`;
  const date = new Date(at);
  return `${date.getFullYear() === new Date(now).getFullYear() ? '' : `${date.getFullYear()} 年 `}${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** 把最近玩過的紀錄對應到架上的卡帶；已經不在清單裡的略過。 */
export function recentGames(entries: RecentEntry[], shelves: Map<SystemKey, RomInfo[]>, limit = SPOTS.length): RecentGame[] {
  const list: RecentGame[] = [];
  for (const { file, at } of entries) {
    for (const [system, roms] of shelves) {
      const index = roms.findIndex((rom) => rom.file === file);
      if (index >= 0) { list.push({ system, index, rom: roms[index], at }); break; }
    }
    if (list.length >= limit) break;
  }
  return list;
}

export class RecentCarts {
  readonly items: Array<{ game: RecentGame; hero: HeroCart; middle: THREE.Vector3; radius: number }> = [];

  constructor(private readonly scene: THREE.Scene, private readonly wall: CartridgeWall, private readonly moved: () => void) {}

  /** 依紀錄重新擺放；沒有變動就不重做。 */
  show(games: RecentGame[]): void {
    const same = games.length === this.items.length && games.every((game, i) => game.rom.file === this.items[i].game.rom.file);
    if (same) { games.forEach((game, i) => { this.items[i].game = game; }); return; }
    this.clear();
    games.forEach((game, i) => {
      const [x, z, turn] = SPOTS[i], scale = cartScale(game.system);
      const hero = this.wall.createHero(game.system, game.rom, 0.42);
      const { group, size } = hero;
      group.rotation.order = 'YXZ';
      group.rotation.set(-Math.PI / 2, THREE.MathUtils.degToRad(turn), 0);
      group.scale.setScalar(scale);
      const middle = new THREE.Vector3(x, TOP + size.z * scale / 2, z);
      group.position.copy(middle).sub(new THREE.Vector3(0, size.y * scale / 2, 0).applyEuler(group.rotation));
      group.traverse((node) => { node.castShadow = node.receiveShadow = node instanceof THREE.Mesh; });
      this.scene.add(group);
      this.items.push({ game, hero, middle, radius: Math.max(size.x, size.y) * scale * 0.55 });
    });
    this.moved();
  }

  /** 視線指到桌上的哪一片。 */
  aim(ray: THREE.Ray): number {
    let best = -1, nearest = Infinity;
    this.items.forEach(({ middle, radius }, i) => {
      const d = ray.distanceToPoint(middle) / radius;
      if (d < 1 && d < nearest) { nearest = d; best = i; }
    });
    return best;
  }

  /** 手把或鍵盤選到的那片稍微浮起來。 */
  lift(index: number): void {
    this.items.forEach(({ hero, middle }, i) => { hero.group.position.y = middle.y + (i === index ? 0.035 : 0); });
  }

  /** 拿走一片交給插卡流程；之後由呼叫端負責釋放。 */
  take(index: number): { game: RecentGame; hero: HeroCart } | null {
    const [item] = this.items.splice(index, 1);
    return item ?? null;
  }

  private clear(): void {
    for (const { hero } of this.items) hero.dispose();
    this.items.length = 0;
  }

  dispose(): void { this.clear(); }
}
