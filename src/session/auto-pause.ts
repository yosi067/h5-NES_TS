/**
 * 打開選單、跳出確認視窗，或正在準備 3D 房間時，遊戲自動暫停；關掉就接著玩。
 */
import { runtime } from '../app/runtime';
import { startEmulation, stopEmulation } from '../backends/lifecycle';
import { GameHold } from '../features/game-hold';
import { holdPicture } from '../features/game-picture';

export const gameHold = new GameHold({
  playing: () => runtime.gameSessionActive,
  isRunning: () => runtime.isRunning,
  stop() { stopEmulation(); watchSize(); },
  start: startEmulation,
  before: holdPicture,
  later: (run, ms) => { window.setTimeout(run, ms); },
});

// ---- 停著的時候改了視窗大小、轉了手機、換了外框 ----
// SFC／MD／N64 用 WebGL 畫，畫布一改大小內容就清空；補畫一張，才不會剩一片黑。

/** 補畫一張要跑多久（毫秒）；N64 收到新的大小之後要重新準備畫面，比較久。 */
const REDRAW: Partial<Record<typeof runtime.activeBackend, number>> = { snes9x: 60, mupen64: 420 };
let settle = 0, sizes: ResizeObserver | null = null, size = '';

function redrawSoon(): void {
  const time = REDRAW[runtime.activeBackend];
  if (!time || !gameHold.paused) return;
  window.clearTimeout(settle);
  settle = window.setTimeout(() => { if (gameHold.paused) gameHold.redraw(time); }, 160);
}

function watchSize(): void {
  sizes?.disconnect();
  const screen = REDRAW[runtime.activeBackend] ? document.getElementById('snes9x-screen') ?? document.getElementById('canvas') : null;
  if (!screen || typeof ResizeObserver === 'undefined') return;
  size = '';
  sizes ??= new ResizeObserver(([entry]) => {
    const now = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
    // 開始看的時候會先通知一次，那不是改變。
    if (size && size !== now) redrawSoon();
    size = now;
  });
  sizes.observe(screen);
}

if (typeof window !== 'undefined') window.addEventListener('resize', redrawSoon);
