/** 牆上的時鐘：指針（3D Builds 的零件）走現在的時間。 */
import type * as THREE from 'three';
import type { RoomScene } from './room-scene';

/** 時、分、秒針各轉幾圈（0–1），12 點整為 0。 */
export function handTurns(date: Date): { hour: number; minute: number; second: number } {
  const second = date.getSeconds(), minute = date.getMinutes() + second / 60, hour = date.getHours() % 12 + minute / 60;
  return { hour: hour / 12, minute: minute / 60, second: second / 60 };
}

export class WallClock {
  private readonly hands: Array<['hour' | 'minute' | 'second', THREE.Group]> = [];
  private shown = -1;

  constructor(room: RoomScene) {
    for (const id of ['hour', 'minute', 'second'] as const) { const hand = room.mover(id); if (hand) this.hands.push([id, hand]); }
  }

  /** @returns 指針有沒有動：不動、跳了一秒、或是換了一分鐘。 */
  update(): 'still' | 'second' | 'minute' {
    const date = new Date(), at = Math.floor(date.getTime() / 1000);
    if (at === this.shown || !this.hands.length) return 'still';
    const minute = Math.floor(at / 60) !== Math.floor(this.shown / 60);
    this.shown = at;
    const turns = handTurns(date);
    for (const [id, hand] of this.hands) hand.rotation.z = -turns[id] * Math.PI * 2;
    return minute ? 'minute' : 'second';
  }
}
