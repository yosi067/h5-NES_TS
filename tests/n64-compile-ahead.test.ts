import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCompileAhead } from '../src/n64/compile-ahead';

const CHROME = 'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';
const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

class FakeWorker {
  static last: FakeWorker;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly asked: unknown[] = [];
  stopped = false;
  constructor() { FakeWorker.last = this; }
  postMessage(request: unknown) { this.asked.push(request); }
  terminate() { this.stopped = true; }
}

describe('先在背景編好 N64 的程式', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const begin = (userAgent = CHROME) => {
    vi.stubGlobal('Worker', FakeWorker);
    const game = new AbortController();
    return { game, compile: createCompileAhead(game.signal, userAgent)!, module: {} as WebAssembly.Module };
  };

  it('只有 Chrome 這一類需要', () => {
    expect(begin(SAFARI).compile).toBeUndefined();
    expect(begin().compile).toBeTypeOf('function');
  });

  it('照順序交回編好的；做不到的交回原來的程式', async () => {
    const { compile, module } = begin(), a = Uint8Array.of(1), b = Uint8Array.of(2), first = compile(a, 10), second = compile(b, 20);
    expect(FakeWorker.last.asked).toEqual([{ bytes: a, tableSize: 10 }, { bytes: b, tableSize: 20 }]);
    FakeWorker.last.onmessage!({ data: module });
    FakeWorker.last.onmessage!({ data: null });
    expect(await first).toBe(module);
    expect(await second).toBe(b);
  });

  it('背景執行緒壞了，等著的和之後的都讓核心自己編', async () => {
    const { compile } = begin(), a = Uint8Array.of(1), b = Uint8Array.of(2), first = compile(a, 10);
    FakeWorker.last.onerror!();
    expect(await first).toBe(a);
    expect(await compile(b, 10)).toBe(b);
    expect(FakeWorker.last.stopped).toBe(true);
  });

  it('離開遊戲就關掉背景執行緒', () => {
    const { game } = begin();
    game.abort();
    expect(FakeWorker.last.stopped).toBe(true);
  });
});

/** 小小的模組：和核心編出來的一樣，匯入記憶體、函式表和八個函式，把自己的函式放進指定的兩格。 */
function sampleModule(slots: [number, number]): Uint8Array {
  const vector = (items: number[][]) => [items.length, ...items.flat()], section = (id: number, content: number[]) => [id, content.length, ...content];
  const name = (text: string) => [text.length, ...[...text].map((letter) => letter.charCodeAt(0))];
  const load = [0, 0x41, 0, 0x28, 2, 0, 0x1A, 0x0B]; // i32.load 0; drop
  return Uint8Array.of(
    0, 0x61, 0x73, 0x6D, 1, 0, 0, 0,
    ...section(1, vector([[0x60, 0, 0]])),
    ...section(2, vector([[...name('e'), ...name('m'), 2, 0, 0], [...name('e'), ...name('t'), 1, 0x70, 0, 1], ...Array.from({ length: 8 }, (_, i) => [...name('e'), ...name(String(i)), 0, 0])])),
    ...section(3, vector([[0], [0]])),
    ...section(9, vector(slots.map((slot, i) => [0, 0x41, slot, 0x0B, 1, 8 + i]))),
    ...section(10, vector([[load.length, ...load], [load.length, ...load]])),
  );
}

describe('背景執行緒', () => {
  it('每個函式都跑一次，交回可以直接用的模組；看不懂的交回 null', async () => {
    const replies: unknown[] = [], scope = { postMessage: (reply: unknown) => replies.push(reply), onmessage: null as unknown as (event: { data: unknown }) => void };
    vi.stubGlobal('self', scope);
    await import('../src/n64/compile-worker');
    vi.unstubAllGlobals();
    const get = WebAssembly.Table.prototype.get, ran: number[] = [];
    const spy = vi.spyOn(WebAssembly.Table.prototype, 'get').mockImplementation(function (this: WebAssembly.Table, slot: number) {
      const run = get.call(this, slot) as (() => void) | null;
      return run && (() => { ran.push(slot); run(); });
    });
    scope.onmessage({ data: { bytes: sampleModule([3, 5]), tableSize: 8 } });
    scope.onmessage({ data: { bytes: Uint8Array.of(1, 2, 3), tableSize: 8 } });
    spy.mockRestore();
    expect(ran).toEqual([3, 5]);
    expect(replies[0]).toBeInstanceOf(WebAssembly.Module);
    expect(replies[1]).toBeNull();

    // 換成真的記憶體，兩個函式就跑得完。
    const table = new WebAssembly.Table({ element: 'anyfunc', initial: 8 }), e: Record<string, WebAssembly.ExportValue> = { m: new WebAssembly.Memory({ initial: 1 }), t: table };
    for (let i = 0; i < 8; i++) e[i] = () => 0;
    new WebAssembly.Instance(replies[0] as WebAssembly.Module, { e });
    expect(() => { (table.get(3) as () => void)(); (table.get(5) as () => void)(); }).not.toThrow();
  });
});
