/**
 * 用實體手把逛收藏室。只負責讀手把、換成「按了什麼」；要做什麼由房間決定。
 * 遊戲進行中的按鍵仍由原本的 gamepad.ts 處理，這裡只看「SELECT＋START 按住」離開遊戲。
 */
import { getFirstGamepad } from '../input/gamepad';
import { triggerHaptic } from '../ui/controls/feedback';

export type PadButton = 'accept' | 'back' | 'extra' | 'more' | 'previous' | 'next' | 'select' | 'start' | 'up' | 'down' | 'left' | 'right';

const BUTTONS: Array<[PadButton, number]> = [
  ['accept', 0], ['back', 1], ['extra', 2], ['more', 3], ['previous', 4], ['next', 5], ['select', 8], ['start', 9], ['up', 12], ['down', 13], ['left', 14], ['right', 15],
];
const REPEATS = new Set<PadButton>(['up', 'down', 'left', 'right', 'previous', 'next']);
const FIRST_REPEAT = 400, NEXT_REPEAT = 115, HOLD_TO_LEAVE = 1200;

export interface PadState { buttons: ReadonlyArray<{ readonly pressed: boolean }>; axes: readonly number[] }
export interface PadActions {
  press(button: PadButton): void;
  /** 右搖桿：-1 到 1，每一幀呼叫。 */
  look(x: number, y: number): void;
  leave(): void;
}

/** 目前按住的按鈕；左搖桿推過一半就當成方向鍵。 */
export function pressedButtons(pad: PadState): Set<PadButton> {
  const held = new Set<PadButton>();
  for (const [name, index] of BUTTONS) if (pad.buttons[index]?.pressed) held.add(name);
  const x = pad.axes[0] ?? 0, y = pad.axes[1] ?? 0;
  if (Math.abs(x) > 0.55 && Math.abs(x) >= Math.abs(y)) held.add(x < 0 ? 'left' : 'right');
  else if (Math.abs(y) > 0.55) held.add(y < 0 ? 'up' : 'down');
  return held;
}

/** 插卡、轉蛋落下時，手機和手把都輕輕震一下。 */
export function thump(ms = 24): void {
  triggerHaptic(ms);
  const motor = (getFirstGamepad() as { vibrationActuator?: { playEffect?(type: string, options: object): Promise<unknown> } } | null)?.vibrationActuator;
  void motor?.playEffect?.('dual-rumble', { duration: ms * 4, strongMagnitude: 0.45, weakMagnitude: 0.6 }).catch(() => undefined);
}

const soften = (value = 0) => (Math.abs(value) < 0.18 ? 0 : (value - Math.sign(value) * 0.18) / 0.82);

export class RoomPad {
  /** 正按著的按鈕，以及下次連發的時間。 */
  private readonly held = new Map<PadButton, number>();
  private leaveAt = 0;
  private active = false;

  constructor(private readonly actions: PadActions) {}

  /** @returns 這一幀手把有沒有動作。 */
  update(pad: PadState | null, now: number, playing: boolean): boolean {
    if (!pad) { this.held.clear(); this.leaveAt = 0; return false; }
    const current = pressedButtons(pad);
    // 第一次看到這支手把時，已經按著的按鈕不算。
    if (!this.active) { this.active = true; for (const button of current) this.held.set(button, Infinity); }
    for (const button of [...this.held.keys()]) if (!current.has(button)) this.held.delete(button);
    if (playing && current.has('select') && current.has('start')) {
      if (!this.leaveAt) this.leaveAt = now + HOLD_TO_LEAVE;
      if (now >= this.leaveAt) { this.leaveAt = Infinity; this.actions.leave(); }
    } else this.leaveAt = 0;
    for (const button of current) {
      const next = this.held.get(button);
      if (next !== undefined && now < next) continue;
      this.held.set(button, !REPEATS.has(button) ? Infinity : now + (next === undefined ? FIRST_REPEAT : NEXT_REPEAT));
      this.actions.press(button);
    }
    const x = soften(pad.axes[2]), y = soften(pad.axes[3]);
    if ((x || y) && !playing) this.actions.look(x, y);
    return current.size > 0 || Boolean(x || y);
  }
}
