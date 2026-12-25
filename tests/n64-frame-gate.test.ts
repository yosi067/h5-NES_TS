import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFrameGate } from '../src/n64/frame-gate';

describe('N64 的畫面關卡', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('暫停時不放行，繼續後放行', () => {
    const gate = createFrameGate();
    expect(gate.mayRun()).toBe(true);
    gate.setFrozen(true);
    expect(gate.mayRun()).toBe(false);
    gate.setFrozen(false);
    expect(gate.mayRun()).toBe(true);
  });

  it('離開前等核心跑完手上的畫面，之後就不再放行', async () => {
    const gate = createFrameGate(), parked = vi.fn();
    void gate.park().then(parked);
    await vi.advanceTimersByTimeAsync(500);
    expect(parked).not.toHaveBeenCalled();
    expect(gate.mayRun()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(parked).toHaveBeenCalledTimes(1);
    // 收選單時會叫遊戲繼續，但這時已經要離開了。
    gate.setFrozen(false);
    expect(gate.mayRun()).toBe(false);
  });

  it('暫停著也停得好', async () => {
    const gate = createFrameGate(), parked = vi.fn();
    gate.setFrozen(true);
    void gate.park().then(parked);
    gate.mayRun();
    await vi.advanceTimersByTimeAsync(0);
    expect(parked).toHaveBeenCalled();
  });

  it('核心已經不動了，等一下就放棄', async () => {
    const gate = createFrameGate(), parked = vi.fn();
    void gate.park(4000).then(parked);
    await vi.advanceTimersByTimeAsync(3999);
    expect(parked).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(parked).toHaveBeenCalled();
  });
});
