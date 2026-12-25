/**
 * 玩遊戲時在旁邊看著：算玩了多久、隔幾秒記下畫面，離開時交出最後那一張。
 * 只讀畫布，不碰模擬器與存檔；3D 畫面和掌機模式都一樣有紀錄。
 */
import { runtime } from '../app/runtime';
import { PlayTimer } from './coins';
import { findEmulatorScreen } from './emulator-screen';
import { Snapshot } from './photo-store';

const EVERY = 3500;

export interface Session {
  /** 清單裡的檔名；從裝置讀取的 ROM 是空字串。 */
  file: string;
  seconds: number;
  picture: { type: string; bytes: ArrayBuffer } | null;
}

export class PlayDiary {
  private readonly timer = new PlayTimer();
  private readonly snapshot = new Snapshot();
  private readonly channel = new MessageChannel();
  private beat = 0;
  private file = '';
  private after: (() => void) | null = null;

  /**
   * @param onAway 頁面被切走時先交出目前的紀錄；手機上常常就這樣直接關掉了。
   * @param onBeat 玩的時候隔幾秒告訴一次：哪一款、這一段到目前玩了幾秒
   */
  constructor(private readonly onAway: (session: Session) => void, private readonly onBeat: (file: string, seconds: number) => void) { this.channel.port1.onmessage = () => { const { after } = this; this.after = null; after?.(); }; }

  get writing(): boolean { return this.beat !== 0; }

  start(): void {
    if (this.beat) return;
    this.file = runtime.currentCatalogFile;
    this.snapshot.reset();
    this.timer.start(performance.now());
    if (document.hidden) this.timer.pause(performance.now());
    this.beat = window.setInterval(() => this.look(), EVERY);
    document.addEventListener('visibilitychange', this.onVisible);
  }

  stop(): Promise<Session> {
    window.clearInterval(this.beat);
    this.beat = 0;
    document.removeEventListener('visibilitychange', this.onVisible);
    return this.cut();
  }

  /** 房間突然要收掉：只交出時間，照片來不及洗。 */
  tally(): Session { return { file: this.file, seconds: this.timer.stop(performance.now()), picture: null }; }

  /** 到目前為止的紀錄；之後的時間重新算起。 */
  private async cut(): Promise<Session> {
    const seconds = this.timer.stop(performance.now()), { file } = this;
    return { file, seconds, picture: await this.snapshot.develop().catch(() => null) };
  }

  /** 切到別的分頁或鎖上手機時不算在玩。 */
  private readonly onVisible = (): void => {
    if (document.hidden) void this.cut().then((session) => this.onAway(session));
    else this.timer.resume(performance.now());
  };

  /** 排在模擬器這一幀之後讀：WebGL 的畫布只有那一刻有內容，讀到空的就等下一幀再試。 */
  private look(tries = 4): void {
    if (document.hidden || !this.beat) return;
    // 停著的時間不算在玩；畫面也沒有變，不用拍。
    if (!runtime.isRunning) { this.timer.pause(performance.now()); return; }
    this.timer.resume(performance.now());
    if (tries === 4) this.onBeat(this.file, this.timer.read(performance.now()));
    const found = findEmulatorScreen();
    if (!found) return;
    this.after = () => {
      try {
        found.view.requestAnimationFrame(() => { if (this.beat && !this.snapshot.take(found.canvas, found.aspect) && tries > 0) this.look(tries - 1); });
      } catch { /* 遊戲剛好關掉 */ }
    };
    this.channel.port2.postMessage(0);
  }

  dispose(): void { if (this.beat) void this.stop(); this.channel.port1.close(); }
}
