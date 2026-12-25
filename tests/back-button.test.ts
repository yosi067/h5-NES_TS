import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackLayer } from '../src/session/back-button';

const device = vi.hoisted(() => ({ ios: false }));
vi.mock('../src/ui/responsive', () => ({ isIOSDevice: () => device.ios }));

let onPop: EventListener | undefined;

/** 假的畫面：stack 最後一個是疊在最上面的，按返回就收掉它。 */
async function setup(stack: string[], answer: (layer: string) => boolean = () => true) {
  vi.resetModules();
  const { setupBackButton, syncBackButton } = await import('../src/session/back-button');
  const asked: string[] = [];
  const layer = (name: string): BackLayer => ({
    isOpen: () => stack.includes(name),
    goBack: () => {
      asked.push(name);
      if (answer(name)) stack.splice(stack.indexOf(name), 1);
    },
  });
  const listen = vi.spyOn(window, 'addEventListener');
  setupBackButton(['選單', '遊戲', '清單'].map(layer));
  onPop = listen.mock.calls.find(([type]) => type === 'popstate')?.[1] as EventListener | undefined;
  listen.mockRestore();
  syncBackButton();
  return { asked, stack, sync: syncBackButton };
}

const onExtraStep = () => (history.state as { kind?: string } | null)?.kind === 'h5emu-step';

/** 玩家按返回：等瀏覽器通知，再等處理完。 */
async function pressBack() {
  const told = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  history.back();
  await told;
  await new Promise((resolve) => setTimeout(resolve, 10));
}

beforeEach(() => { device.ios = false; });
afterEach(() => {
  if (onPop) window.removeEventListener('popstate', onPop);
  onPop = undefined;
  history.replaceState(null, '');
});

describe('手機的返回鍵', () => {
  // 要排第一：這時分頁還沒有上一頁，和 iPhone 剛打開網站時一樣。
  it('iPhone 沒有上一頁時不多放紀錄，滑動照舊沒有作用', async () => {
    device.ios = true;
    expect(history.length).toBe(1);
    await setup(['遊戲']);
    expect(history.length).toBe(1);
    expect(onExtraStep()).toBe(false);
  });

  it('在首頁不多放紀錄，進清單才放', async () => {
    const { stack, sync } = await setup([]);
    expect(onExtraStep()).toBe(false);
    stack.push('清單');
    sync();
    expect(onExtraStep()).toBe(true);
  });

  it('一次只退一層，最上面的先退', async () => {
    const { asked, stack } = await setup(['清單', '遊戲', '選單']);
    await pressBack();
    expect(asked).toEqual(['選單']);
    expect(stack).toEqual(['清單', '遊戲']);
    expect(onExtraStep()).toBe(true);
    await pressBack();
    expect(asked).toEqual(['選單', '遊戲']);
    expect(onExtraStep()).toBe(true);
  });

  it('玩家選擇留在遊戲，下次按返回還是會先問', async () => {
    const { asked, stack } = await setup(['遊戲'], () => false);
    await pressBack();
    await pressBack();
    expect(asked).toEqual(['遊戲', '遊戲']);
    expect(stack).toEqual(['遊戲']);
    expect(onExtraStep()).toBe(true);
  });

  it('自己走回首頁時把多放的那筆拿掉，不當成玩家按了返回', async () => {
    const { asked, stack, sync } = await setup(['清單']);
    stack.length = 0;
    const told = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    sync();
    await told;
    expect(onExtraStep()).toBe(false);
    expect(asked).toEqual([]);
  });

  it('玩到一半重新整理，停在多放的那筆也當作首頁', async () => {
    history.replaceState({ kind: 'h5emu-step' }, '');
    await setup([]);
    expect(onExtraStep()).toBe(false);
  });
});
