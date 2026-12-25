/**
 * 直立的手機一次只看得清楚一面牆，所以房間拆成幾個站位：手指左右滑，鏡頭跟著手指在站位之間走，
 * 放開後停在最近的一站。由左到右的順序就是房間裡真正的方位。
 */
import * as THREE from 'three';
import type { Season } from './atmosphere';
import { type Pose, pose } from './camera-rig';

export type StationId = 'window' | 'tv' | 'shelf' | 'arcade' | 'corner';

export const STATIONS: ReadonlyArray<{ id: StationId; label: string; pose: Pose }> = [
  { id: 'window', label: '窗邊', pose: pose([-2.2, 1.55, 0.9], [-5.6, 1.6, 0.9], 70) },
  { id: 'tv', label: '電視牆', pose: pose([-2.55, 1.38, 1.05], [-2.85, 1.62, -3.8], 72) },
  { id: 'shelf', label: '卡帶牆', pose: pose([2.0, 1.6, 1.4], [2.45, 1.55, -3.8], 66) },
  { id: 'arcade', label: '街機', pose: pose([1.25, 1.55, 0.35], [5.4, 1.42, -1.02], 71) },
  { id: 'corner', label: '收藏角', pose: pose([3.05, 1.35, 2.8], [5.75, 1.0, 2.8], 70) },
];
/** 掛上節日布置時，窗邊改看沙發旁的擺飾和後面的窗景。 */
const TREE = pose([-1.75, 1.5, 1.55], [-5.3, 1.22, -0.75], 66);
const FESTIVE: Record<Season, Pose> = { xmas: TREE, lny: TREE, halloween: pose([-2.2, 1.5, -2.0], [-5.4, 0.95, -0.75], 62) };
const START = STATIONS.findIndex((station) => station.id === 'tv');
const LAST = STATIONS.length - 1;

export class Stations {
  /** 房間裡掛著哪個節日的布置。 */
  festive: Season | null = null;
  /** 目前的位置；帶小數代表正走在兩站之間。 */
  at = START;
  goal = START;
  private speed = 0;
  private held = false;
  /** 手指按下時停在哪一站：一次滑動最多走一站。 */
  private from = START;

  get current(): number { return Math.min(LAST, Math.max(0, Math.round(this.held ? this.at : this.goal))); }
  get resting(): boolean { return !this.held && this.at === this.goal; }

  index(id: StationId): number { return STATIONS.findIndex((station) => station.id === id); }

  /** 從別的地方回到房間時，直接站在某一站。 */
  place(id: StationId): void {
    this.at = this.goal = this.index(id);
    this.speed = 0;
    this.held = false;
  }

  go(index: number): void { this.goal = Math.min(LAST, Math.max(0, index)); }

  /** @param dx 手指移動了畫面寬度的幾分之幾（往右為正） */
  drag(dx: number, dt: number): void {
    if (!this.held) { this.held = true; this.from = Math.round(this.at); this.speed = 0; }
    // 走到最左或最右後拉不太動，放開會彈回來。
    const past = (this.at < 0 && dx > 0) || (this.at > LAST && dx < 0);
    const step = -dx * (past ? 0.35 : 1.05);
    this.at += step;
    this.speed += (step / Math.max(dt, 0.004) - this.speed) * 0.35;
  }

  /** @param idle 手指放開前已經停住多久（秒）；停住再放開就不算甩。 */
  release(idle = 0): void {
    if (!this.held) return;
    this.held = false;
    if (idle > 0.09) this.speed = 0;
    this.speed = THREE.MathUtils.clamp(this.speed, -5, 5);
    const next = Math.round(this.at + this.speed * 0.22);
    this.go(Math.min(this.from + 1, Math.max(this.from - 1, next)));
  }

  /** @returns 這一幀有沒有移動。 */
  update(dt: number): boolean {
    if (this.held) return true;
    if (this.at === this.goal) return false;
    // 臨界阻尼的彈簧：接續手指的速度，不會彈過頭。
    const pull = 8.5, gap = this.goal - this.at;
    this.speed += (gap * pull * pull - this.speed * 2 * pull) * dt;
    this.at += this.speed * dt;
    if (Math.abs(this.goal - this.at) < 0.002 && Math.abs(this.speed) < 0.02) { this.at = this.goal; this.speed = 0; }
    return true;
  }

  /** 兩站之間的鏡頭。@param lift 畫面往上移幾個像素，下方留給按鈕。 */
  pose(lift: number): Pose {
    const at = THREE.MathUtils.clamp(this.at, -0.12, LAST + 0.12), low = Math.min(LAST - 1, Math.max(0, Math.floor(at))), t = at - low;
    const a = this.festive && low === 0 ? FESTIVE[this.festive] : STATIONS[low].pose, b = STATIONS[low + 1].pose;
    return {
      position: a.position.clone().lerp(b.position, t), target: a.target.clone().lerp(b.target, t),
      fov: THREE.MathUtils.lerp(a.fov, b.fov, t), shift: { x: 0, y: -lift },
    };
  }
}
