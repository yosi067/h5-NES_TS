import { describe, expect, it } from 'vitest';
import { GameHold } from '../src/features/game-hold';

/** 假的遊戲：記下每次停與動，later 由測試決定什麼時候執行。 */
function setup(options: { running?: boolean; playing?: boolean; before?: () => Promise<unknown> | null } = {}) {
  const game = { running: options.running ?? true, playing: options.playing ?? true, log: [] as string[] };
  const waiting: Array<{ run: () => void; ms: number }> = [];
  const hold = new GameHold({
    playing: () => game.playing,
    isRunning: () => game.running,
    stop() { game.running = false; game.log.push('停'); },
    start() { game.running = true; game.log.push('動'); },
    before: options.before ?? (() => null),
    later: (run, ms) => { waiting.push({ run, ms }); },
  });
  return { game, hold, settle: () => { for (const { run } of waiting.splice(0)) run(); }, waiting };
}

describe('選單開著時暫停', () => {
  it('打開就停，關掉就接著玩', () => {
    const { game, hold, settle } = setup();
    const letGo = hold.hold();
    expect(game.running).toBe(false);
    expect(hold.paused).toBe(true);
    letGo();
    settle();
    expect(game.running).toBe(true);
    expect(game.log).toEqual(['停', '動']);
  });

  it('同一個人放手兩次只算一次', () => {
    const { game, hold, settle } = setup();
    const first = hold.hold(), second = hold.hold();
    first();
    first();
    settle();
    expect(game.running).toBe(false);
    second();
    settle();
    expect(game.running).toBe(true);
  });

  it('選單關掉的同時跳出確認視窗：中間不會動一下', () => {
    const { game, hold, settle } = setup();
    const menu = hold.hold();
    menu();
    const dialog = hold.hold();
    settle();
    expect(game.log).toEqual(['停']);
    dialog();
    settle();
    expect(game.log).toEqual(['停', '動']);
  });

  it('本來就是玩家自己停的，關掉選單不會動起來', () => {
    const { game, hold, settle } = setup({ running: false });
    hold.hold()();
    settle();
    expect(game.log).toEqual([]);
  });

  it('在選單裡選擇先停著，關掉選單也不動；再打開選單還是停著', () => {
    const { game, hold, settle } = setup();
    const letGo = hold.hold();
    hold.stay();
    letGo();
    settle();
    expect(game.running).toBe(false);
    hold.hold()();
    settle();
    expect(game.running).toBe(false);
    hold.playOn();
    expect(game.running).toBe(true);
  });

  it('按繼續遊戲就立刻動，之後選單關掉不會再動第二次', () => {
    const { game, hold, settle } = setup();
    const letGo = hold.hold();
    hold.playOn();
    letGo();
    settle();
    expect(game.log).toEqual(['停', '動']);
  });

  it('停的這段時間遊戲已經結束，就不再啟動', () => {
    const { game, hold, settle } = setup();
    const letGo = hold.hold();
    game.playing = false;
    letGo();
    settle();
    expect(game.running).toBe(false);
  });

  it('大廳裡（沒有遊戲）什麼都不做', () => {
    const { game, hold, settle } = setup({ playing: false, running: true });
    hold.hold()();
    settle();
    expect(game.log).toEqual([]);
  });

  it('換了一局之後，之前停過的不算數', () => {
    const { game, hold, settle } = setup();
    const letGo = hold.hold();
    hold.reset();
    game.running = false;
    letGo();
    settle();
    expect(game.log).toEqual(['停']);
  });
});

describe('先拍好畫面再停', () => {
  it('等拍好才停；這段時間已經算是停著', async () => {
    let done = (): void => {};
    const { game, hold } = setup({ before: () => new Promise<void>((resolve) => { done = resolve; }) });
    hold.hold();
    expect(game.running).toBe(true);
    expect(hold.paused).toBe(true);
    done();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(game.running).toBe(false);
  });

  it('還沒拍好選單就關掉：不會停在那裡', async () => {
    let done = (): void => {};
    const { game, hold, settle } = setup({ before: () => new Promise<void>((resolve) => { done = resolve; }) });
    hold.hold()();
    settle();
    done();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(game.log).toEqual([]);
    expect(hold.paused).toBe(false);
  });

  it('拍失敗也要停', async () => {
    const { game, hold } = setup({ before: () => Promise.reject(new Error('拍不到')) });
    hold.hold();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(game.running).toBe(false);
  });
});

describe('停著的時候重畫', () => {
  it('跑一下下又停回去', () => {
    const { game, hold, settle, waiting } = setup();
    hold.hold();
    hold.redraw(60);
    expect(game.running).toBe(true);
    expect(hold.paused).toBe(true);
    expect(waiting[0].ms).toBe(60);
    settle();
    expect(game.running).toBe(false);
  });

  it('重畫到一半玩家關掉選單：繼續玩，不會又停下來', () => {
    const { game, hold, waiting } = setup();
    const letGo = hold.hold();
    hold.redraw(60);
    letGo();
    waiting[1].run();
    waiting[0].run();
    expect(game.running).toBe(true);
    expect(hold.paused).toBe(false);
  });

  it('玩家自己停著的，重畫之後還是停著；這時打開又關掉選單也一樣', () => {
    const { game, hold, settle } = setup({ running: false });
    hold.redraw(60);
    hold.hold()();
    settle();
    settle();
    expect(game.running).toBe(false);
  });

  it('正在跑的遊戲不用重畫', () => {
    const { game, hold } = setup();
    hold.redraw(60);
    expect(game.log).toEqual([]);
  });
});
