/**
 * 手機倒帶：兩根手指按住遊戲畫面就往回倒，放開就從那裡接著玩。
 * 只看落在畫面上的手指，不多放按鈕，也不碰手把。
 */
import { getSafeStorage } from '../app/storage';

/** 遊戲畫面；在 3D 收藏室裡是整個房間（遊戲在電視上）。 */
const PICTURE = '.screen-bezel, .room3d';
/** 兩指都按住這麼久才算，不小心碰到不會倒帶。 */
const HOLD_MS = 160;
/** 玩了一陣子才提示，剛開始玩的時候不打擾。 */
const HINT_DELAY_MS = 25_000;
const HINT_KEY = 'h5emu.rewind-hint.v1';

export interface RewindControl {
  /** 遊戲正在跑：沒有開選單、沒有跳出問題。 */
  isPlaying(): boolean;
  canRewind(): boolean;
  /** 不能倒帶時由它告訴玩家原因。 */
  setHeld(held: boolean): void;
}


function rememberHint(): void {
  try {
    getSafeStorage()?.setItem(HINT_KEY, '1');
  } catch {
    // 瀏覽器的小空間滿了：下次再提示一次也沒關係。
  }
}


export function setupRewindGesture(control: RewindControl): void {
  let waiting: number | undefined;
  let holding = false;
  const onPicture = ({ target }: Touch) => target instanceof Element && target.closest(PICTURE) !== null && !target.closest('button');
  const update = (event: TouchEvent) => {
    const fingers = [...event.touches].filter(onPicture).length;
    if (fingers >= 2 && control.isPlaying()) {
      waiting ??= window.setTimeout(() => {
        holding = true;
        rememberHint();
        control.setHeld(true);
      }, HOLD_MS);
      return;
    }
    window.clearTimeout(waiting);
    waiting = undefined;
    if (!holding) return;
    holding = false;
    control.setHeld(false);
  };
  for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) {
    document.addEventListener(type, update, { capture: true, passive: true });
  }
}


let hintTimer: number | undefined;

/** 每款遊戲開始時呼叫：還沒用過倒帶的手機玩家，玩一陣子後提示一次。 */
export function scheduleRewindHint(control: RewindControl, show: () => void): void {
  window.clearTimeout(hintTimer);
  if (document.body.classList.contains('desktop-ui') || getSafeStorage()?.getItem(HINT_KEY)) return;
  hintTimer = window.setTimeout(() => {
    if (!control.isPlaying() || !control.canRewind()) return;
    rememberHint();
    show();
  }, HINT_DELAY_MS);
}
