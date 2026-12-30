import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTurns } from '../src/n64/turns';

describe('N64 核心的下一輪', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] }); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  const begin = (patience = 25) => {
    const game = new AbortController(), turns = createTurns(game.signal, () => patience), ran: string[] = [];
    return { game, turns, ran, run: () => { ran.push(turns.overdue ? '等不到' : '準時'); } };
  };
  /** 訊息要等瀏覽器忙完才會到。 */
  const messages = () => new Promise((resolve) => { setImmediate(() => setImmediate(resolve)); });

  it('螢幕更新時跑一次，計時器不會再跑第二次', () => {
    const { turns, ran, run } = begin();
    turns.next(run, false);
    vi.advanceTimersByTime(100);
    expect(ran).toEqual(['準時']);
  });

  it('螢幕一直不更新：等到不耐煩就自己跑，之後才來的更新不算', () => {
    const late: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => late.push(callback));
    const cancelled = vi.fn();
    vi.stubGlobal('cancelAnimationFrame', cancelled);
    const { turns, ran, run } = begin(25);
    turns.next(run, false);
    vi.advanceTimersByTime(24);
    expect(ran).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(ran).toEqual(['等不到']);
    expect(cancelled).toHaveBeenCalledWith(1);
    expect(turns.overdue).toBe(false);
    vi.unstubAllGlobals();
  });

  it('分頁藏起來時不自己跑', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const { turns, ran, run } = begin();
    turns.next(run, false);
    vi.advanceTimersByTime(1000);
    expect(ran).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('要馬上再跑的，不等螢幕更新', async () => {
    const { turns, ran, run } = begin();
    turns.next(run, true);
    expect(ran).toEqual([]);
    await messages();
    expect(ran).toEqual(['準時']);
  });

  it('離開遊戲之後什麼都不再跑', async () => {
    const { game, turns, ran, run } = begin();
    turns.next(run, false);
    turns.next(run, true);
    game.abort();
    vi.advanceTimersByTime(1000);
    await messages();
    turns.next(run, true);
    await messages();
    expect(ran).toEqual([]);
  });
});
