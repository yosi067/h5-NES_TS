/**
 * 讓遊戲先停著，全部的人都放手才繼續。純計算，實際怎麼停由外面給。
 *
 * 可能同時有好幾個地方要遊戲停著（例如從選單按「返回大廳」，選單關掉的同時跳出確認視窗），
 * 所以用計數的方式。玩家自己選擇停著的，不會因為關掉選單就動起來。
 */
export interface HoldTarget {
  /** 有一局遊戲正在進行。 */
  playing(): boolean;
  isRunning(): boolean;
  stop(): void;
  start(): void;
  /** 停下來之前要先做完的事；沒有就回傳 null，直接停。 */
  before(): Promise<unknown> | null;
  /** 過一會兒再做；0 是排到目前這串動作之後。 */
  later(run: () => void, ms: number): void;
}

export class GameHold {
  private holders = 0;
  /** 是這裡停的；玩家自己停的不算，也就不會自動繼續。 */
  private ours = false;
  /** 停著的時候補畫一張，馬上又會停。 */
  private redrawing = false;
  private round = 0;

  constructor(private readonly target: HoldTarget) {}

  /** 現在是停著的（包含馬上就要停下來的那一瞬間）。 */
  get paused(): boolean { return this.ours || this.redrawing || !this.target.isRunning(); }

  /** 讓遊戲停著，直到呼叫回傳的函式。 */
  hold(): () => void {
    this.holders++;
    if (!this.paused && this.target.playing()) this.stop();
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.holders--;
      this.target.later(() => { if (this.holders === 0 && this.ours) this.playOn(); }, 0);
    };
  }

  /** 玩家要繼續玩：不管還有誰開著，立刻繼續。 */
  playOn(): void {
    this.reset();
    if (this.target.playing() && !this.target.isRunning()) this.target.start();
  }

  /** 玩家要停著：選單關掉之後也不動。 */
  stay(): void {
    this.reset();
    if (this.target.isRunning()) this.target.stop();
  }

  /** 換了一局遊戲：之前停過的都不算數。 */
  reset(): void { this.ours = false; this.redrawing = false; this.round++; }

  /** 停著的時候跑一下下，讓畫面重畫一次。 */
  redraw(ms: number): void {
    if (!this.target.playing() || this.target.isRunning() || this.redrawing) return;
    this.redrawing = true;
    const { round } = this;
    this.target.start();
    this.target.later(() => {
      // 這段時間玩家已經決定繼續，或換了遊戲。
      if (round !== this.round) return;
      this.redrawing = false;
      this.target.stop();
    }, ms);
  }

  private stop(): void {
    this.ours = true;
    const round = ++this.round, first = this.target.before();
    if (!first) { this.target.stop(); return; }
    void first.catch(() => null).then(() => { if (this.ours && round === this.round && this.target.isRunning()) this.target.stop(); });
  }
}
