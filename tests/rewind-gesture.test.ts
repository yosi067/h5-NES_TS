import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type RewindControl, scheduleRewindHint, setupRewindGesture } from '../src/features/rewind-gesture';

const control = { isPlaying: vi.fn(() => true), canRewind: vi.fn(() => true), setHeld: vi.fn() } satisfies RewindControl;

/** 目前按在螢幕上的手指，各自按著哪個東西。 */
function touch(type: string, ...selectors: string[]): void {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, 'touches', { value: selectors.map((selector) => ({ target: document.querySelector(selector)! })) });
  document.body.dispatchEvent(event);
}

setupRewindGesture(control);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  document.body.className = '';
  document.body.innerHTML = '<div class="screen-bezel"><canvas id="screen"></canvas><button id="full"></button></div><button id="pad"></button>';
});
afterEach(() => {
  touch('touchend');
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('兩根手指按住畫面倒帶', () => {
  it('按住一下才開始，放開一根就停', () => {
    touch('touchstart', '#screen', '#screen');
    expect(control.setHeld).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(control.setHeld).toHaveBeenLastCalledWith(true);
    touch('touchend', '#screen');
    expect(control.setHeld).toHaveBeenLastCalledWith(false);
  });

  it('只是碰到一下不會倒帶', () => {
    touch('touchstart', '#screen', '#screen');
    vi.advanceTimersByTime(80);
    touch('touchend');
    vi.advanceTimersByTime(500);
    expect(control.setHeld).not.toHaveBeenCalled();
  });

  it('按著手把的手指不算：一根在畫面、一根在按鍵上不倒帶', () => {
    touch('touchstart', '#screen', '#pad');
    vi.advanceTimersByTime(500);
    touch('touchstart', '#screen', '#full');
    vi.advanceTimersByTime(500);
    expect(control.setHeld).not.toHaveBeenCalled();
  });

  it('選單開著時不倒帶', () => {
    control.isPlaying.mockReturnValueOnce(false);
    touch('touchstart', '#screen', '#screen');
    vi.advanceTimersByTime(500);
    expect(control.setHeld).not.toHaveBeenCalled();
  });
});

describe('倒帶的提示', () => {
  it('玩一陣子才提示，而且只提示一次', () => {
    const show = vi.fn();
    scheduleRewindHint(control, show);
    vi.advanceTimersByTime(20_000);
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(show).toHaveBeenCalledTimes(1);
    scheduleRewindHint(control, show);
    vi.advanceTimersByTime(60_000);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it('自己用過的、用電腦的、這款不能倒帶的都不提示', () => {
    const show = vi.fn();
    touch('touchstart', '#screen', '#screen');
    vi.advanceTimersByTime(200);
    scheduleRewindHint(control, show);
    vi.advanceTimersByTime(60_000);
    localStorage.clear();
    document.body.className = 'desktop-ui';
    scheduleRewindHint(control, show);
    vi.advanceTimersByTime(60_000);
    document.body.className = '';
    control.canRewind.mockReturnValueOnce(false);
    scheduleRewindHint(control, show);
    vi.advanceTimersByTime(60_000);
    expect(show).not.toHaveBeenCalled();
  });
});
