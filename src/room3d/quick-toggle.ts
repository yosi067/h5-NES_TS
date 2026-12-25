/**
 * 手機遊戲中的「3D／掌機」切換鈕：固定待在 ☰ 旁邊的空位，兩種模式都在同一個地方。
 * 只找沒有任何按鍵的位置放；真的沒有空位就不顯示，改用 ☰ 選單裡的同一個功能。
 */
import { CONTROLS, isFree, type Box } from '../ui/free-spot';

const SIZE = 34;
const GAP = 6;

const HANDHELD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="2.500" width="13" height="19" rx="2.500"/><rect x="8.500" y="5.500" width="7" height="6"/><path d="M9 15.500h3M10.500 14v3M15 15.500h.01"/></svg>';

/** 在 ☰ 四周找一個不會碰到任何東西的位置。 */
export function findFreeSpot(trigger: Box, taken: Box[], width: number, height: number): { x: number; y: number } | null {
  const options = [
    [trigger.right + GAP, trigger.top], [trigger.left, trigger.bottom + GAP], [trigger.left - GAP - SIZE, trigger.top], [trigger.left, trigger.top - GAP - SIZE],
  ];
  for (const [x, y] of options) {
    if (x < 2 || y < 2 || x + SIZE > width - 2 || y + SIZE > height - 2) continue;
    if (isFree(x, y, SIZE, taken, 2)) return { x: Math.round(x), y: Math.round(y) };
  }
  return null;
}

export class QuickToggle {
  private readonly button = document.createElement('button');
  private readonly watcher = new MutationObserver(() => this.later());
  private timer = 0;

  constructor(onClick: () => void) {
    this.button.type = 'button';
    this.button.className = 'room3d-quick';
    this.button.hidden = true;
    this.button.addEventListener('click', () => { this.button.blur(); onClick(); });
    document.body.appendChild(this.button);
    this.watcher.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-system'] });
    window.addEventListener('resize', this.later);
  }

  /** 原本的版面會分幾次定位，等它停下來再量一次。 */
  private readonly later = (): void => {
    this.place();
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.place(), 420);
  };

  place(): void {
    const { classList } = document.body;
    const wanted = classList.contains('game-active') && !classList.contains('desktop-ui') && !classList.contains('mobile-tools-open');
    const trigger = wanted ? document.querySelector<HTMLElement>('.mobile-tools-trigger') : null;
    const box = trigger?.getBoundingClientRect();
    if (!box?.width) { this.button.hidden = true; return; }
    const taken = [...document.querySelectorAll<HTMLElement>(`${CONTROLS}, .screen-bezel`)].map((node) => node.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0);
    const spot = findFreeSpot(box, taken, window.innerWidth, window.innerHeight);
    this.button.hidden = !spot;
    if (!spot) return;
    this.button.style.left = `${spot.x}px`;
    this.button.style.top = `${spot.y}px`;
    const inRoom = classList.contains('room3d-live');
    const label = inRoom ? '切換成掌機模式' : '回到 3D 畫面';
    if (this.button.title === label) return;
    this.button.title = label;
    this.button.setAttribute('aria-label', label);
    this.button.innerHTML = inRoom ? HANDHELD : '3D';
  }

}
