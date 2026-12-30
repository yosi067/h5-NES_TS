/**
 * 核心的下一輪什麼時候開始：平常等下一次螢幕更新，要馬上再跑的就讓瀏覽器先忙完手上的事。
 *
 * 顯示晶片忙的時候（換場景時一次送上百張貼圖），瀏覽器可以有 0.1 秒不更新螢幕。
 * 聲音也是核心做的，跟著停的話音樂就斷了，所以等太久就不等了，自己開始。
 */
export interface Turns {
  /** 這一輪是等不到螢幕更新，自己開始的。 */
  readonly overdue: boolean;
  next(run: () => void, soon: boolean): void;
}

/**
 * @param ended 這一局結束的訊號。
 * @param patience 從現在起，最多再等幾毫秒。
 */
export function createTurns(ended: AbortSignal, patience: () => number): Turns {
  const { port1, port2 } = new MessageChannel(); // setTimeout 連續用的話，每次至少要等 4 毫秒。
  let overdue = false;
  let frame = 0;
  let timer = 0;
  let run = (): void => undefined;

  const stopWaiting = (): void => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  const start = (late: boolean): void => {
    stopWaiting();
    overdue = late;
    run();
    overdue = false;
  };

  port1.onmessage = () => run();
  ended.addEventListener('abort', () => {
    stopWaiting();
    port1.close(); // 開著的話，瀏覽器會一直留著它和整顆核心。
    run = () => undefined;
  }, { once: true });

  return {
    get overdue() {
      return overdue;
    },
    next(newRun, soon) {
      if (ended.aborted) return;
      run = newRun;
      if (soon) {
        port2.postMessage(0);
        return;
      }
      frame = requestAnimationFrame(() => start(false));
      // 分頁藏起來時本來就不更新，那是該停的時候。
      if (!document.hidden) timer = window.setTimeout(() => start(true), patience());
    },
  };
}
