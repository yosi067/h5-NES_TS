/** 印標籤的窗口：交給背景執行緒，瀏覽器做不到就由主程式自己印。 */
import type { PressReply, PressRequest } from './label-worker';
import { press, type Print, type PrintJob } from './labels';

export class LabelPress {
  private worker: Worker | null = null;
  private serial = 0;
  private closed = false;
  /** 自己印的時候，上一份什麼時候印完。 */
  private last: Promise<unknown> = Promise.resolve();
  private readonly open = new Map<number, { job: PrintJob; done(print: Print | null): void }>();

  constructor() {
    if (typeof OffscreenCanvas === 'undefined') return;
    try {
      this.worker = new Worker(new URL('./label-worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data: { id, print } }: MessageEvent<PressReply>) => {
        if (!print) { this.takeOver(); return; }
        this.open.get(id)?.done(print);
        this.open.delete(id);
      };
      this.worker.onerror = () => this.takeOver();
    } catch { /* 開不了就自己印 */ }
  }

  /** @returns 印不出來就是 null */
  print(job: PrintJob): Promise<Print | null> {
    if (this.closed) return new Promise(() => undefined);
    if (!this.worker) return this.own(job);
    const request: PressRequest = { ...job, id: ++this.serial };
    return new Promise((done) => { this.open.set(request.id, { job, done }); this.worker!.postMessage(request); });
  }

  /** 背景執行緒做不到：還沒印完的都接過來自己印。 */
  private takeOver(): void {
    this.worker?.terminate();
    this.worker = null;
    const left = [...this.open.values()];
    this.open.clear();
    for (const { job, done } of left) void this.own(job).then(done);
  }

  /** 由主程式自己印：一次一份，中間讓房間先畫一格。 */
  private own(job: PrintJob): Promise<Print | null> {
    const print = this.last.then(() => press(job)).catch(() => null);
    this.last = print.then(() => new Promise((next) => { requestAnimationFrame(next); }));
    return print;
  }

  close(): void {
    this.closed = true;
    this.worker?.terminate();
    this.worker = null;
    this.open.clear();
  }
}
