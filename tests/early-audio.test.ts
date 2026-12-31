import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { closeAudio, dropAudio, prepareAudio, takeAudio } from '../src/audio/early-audio';

class Context {
  static made: Context[] = [];
  state = 'suspended';
  constructor() { Context.made.push(this); }
  resume = vi.fn(() => { this.state = 'running'; return Promise.resolve(); });
  close = vi.fn(() => { this.state = 'closed'; return Promise.resolve(); });
}
beforeEach(() => { Context.made = []; vi.stubGlobal('AudioContext', Context); });
afterEach(() => { dropAudio(); vi.unstubAllGlobals(); });

it('點擊的當下就開好並且開始，核心拿到同一個', () => {
  prepareAudio();
  expect(Context.made[0].resume).toHaveBeenCalledOnce();
  prepareAudio(); // 收藏室插卡時叫一次，開始下載時再叫一次
  expect(Context.made).toHaveLength(1);
  expect(takeAudio()).toBe(Context.made[0]);
  expect(takeAudio()).toBeUndefined();
});

it('交給核心之後，載入流程的收尾不會把它關掉', () => {
  prepareAudio();
  takeAudio();
  dropAudio();
  expect(Context.made[0].state).toBe('running');
});

it('沒有用到就關掉，下一次開新的', () => {
  prepareAudio();
  dropAudio();
  expect(Context.made[0].state).toBe('closed');
  prepareAudio();
  expect(Context.made).toHaveLength(2);
});

it('核心已經自己關過就不再關', () => {
  prepareAudio();
  const context = takeAudio()!;
  void context.close();
  closeAudio(context);
  expect(context.close).toHaveBeenCalledOnce();
});

it('瀏覽器不給開時不出錯，照舊由核心自己開', () => {
  vi.stubGlobal('AudioContext', class { constructor() { throw new Error('too many'); } });
  expect(() => prepareAudio()).not.toThrow();
  expect(takeAudio()).toBeUndefined();
});
