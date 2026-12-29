const KEEP_MS = 500;

/**
 * 量元素的位置會逼瀏覽器當場重排版面，手指每動一下就量，遊戲會跟著卡。
 * 所以手指碰到時量一次，接下來半秒都沿用；按著時把手機轉向，最慢半秒後也會跟上。
 */
export function createMeasured<T>(measure: () => T, now = () => performance.now()): { read(): T; forget(): void } {
  let last: { value: T; at: number } | null = null;
  return {
    read() {
      if (!last || now() - last.at >= KEEP_MS) last = { value: measure(), at: now() };
      return last.value;
    },
    /** 下一次一定重量。 */
    forget() { last = null; },
  };
}
