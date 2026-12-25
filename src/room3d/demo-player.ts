/**
 * 播放 FC 遊戲自己的示範畫面：用同一個模擬核心靜音地跑，不讀也不寫任何存檔。
 *
 * 每一台先顯示預先存好的一張畫面，再從示範最熱鬧的那一刻接著跑（tools/room3d/tune-channels.mjs 準備的快照），
 * 轉過去就有東西看。快照不能用時改成從開機開始跑。真正的模擬在背景執行緒（demo-worker.ts）；
 * 瀏覽器開不了背景執行緒的話，就停在那一張靜止的畫面。
 */
import { getPublicAssetUrl } from '../app/assets';
import { NES_OVERSCAN_BOTTOM, NES_OVERSCAN_TOP } from '../backends/native/native-render';
import { getRomCatalogEntry } from '../catalog/machines';
import { getRomAssetUrl } from '../rom-assets';

export interface Channel { id: string; file: string }

export type DemoRequest =
  | { kind: 'load'; id: number; rom: string; state: string; overscan: [top: number, bottom: number] }
  | { kind: 'run'; id: number; frames: number; pixels: ArrayBuffer | null }
  | { kind: 'free'; id: number };
export type DemoReply =
  | { kind: 'ready'; id: number; width: number; height: number }
  | { kind: 'frame'; id: number; pixels: ArrayBuffer; spent: number }
  | { kind: 'failed'; id: number; reason: string };

const FOLDER = 'assets/room3d/tv/';
/** 一張畫面最多花多久算（毫秒）：算得動就兩格算一張、必要時多跑幾格追上原本的速度；慢的裝置一格一張，動作慢一點但看起來連續。 */
const BURST = 18;
let channels: Promise<Channel[]> | null = null;

/** 會自己播示範的遊戲，依頻道順序。 */
export function loadChannels(): Promise<Channel[]> {
  return channels ??= fetch(getPublicAssetUrl(`${FOLDER}channels.json`))
    .then((response) => (response.ok ? response.json() as Promise<{ channels: Channel[] }> : { channels: [] }))
    .then((data) => data.channels, () => { channels = null; return []; });
}

/** 所有播放器共用一條背景執行緒，第一次要播才開。 */
let worker: Worker | null = null;
let serial = 0;
const listeners = new Map<number, (reply: DemoReply) => void>();

function send(request: DemoRequest, transfer: Transferable[] = []): void {
  if (!worker) {
    worker = new Worker(new URL('./demo-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<DemoReply>) => listeners.get(data.id)?.(data);
    // 出錯的背景執行緒不能再用；下次要播時重開一條。
    worker.onerror = ({ message }) => {
      worker?.terminate();
      worker = null;
      for (const [id, tell] of [...listeners]) tell({ kind: 'failed', id, reason: message });
    };
  }
  worker.postMessage(request, transfer);
}

const absolute = (url: string) => new URL(url, document.baseURI).href;

export class DemoPlayer {
  readonly canvas = document.createElement('canvas');
  channel: Channel | null = null;
  /** 有畫面可以看了（可能還是靜止的那一張）。 */
  lit = false;
  /** 每換一張畫面就加一；看它有沒有變就知道要不要重新上傳。 */
  version = 0;
  private readonly context: CanvasRenderingContext2D;
  /** 正在播的那一台在背景執行緒裡的編號；0 是沒有在播。 */
  private id = 0;
  private turn = 0;
  /** 已經請背景執行緒算下一張，還沒拿到；那一張跑了幾格。 */
  private waiting = false;
  private asked = 1;
  /** 這一台播不了，不必再試。 */
  private failed = false;
  /** 上一張用完的記憶體，下一張接著用。 */
  private spare: ArrayBuffer | null = null;
  /** 上一次往前跑的時間，以及下一次最早什麼時候跑。 */
  private last = 0;
  private next = 0;
  private share = 1;
  /** 模擬器跑一格要幾毫秒（量到的平均）。 */
  private cost = 4;

  constructor() {
    this.canvas.width = 256;
    this.canvas.height = 224;
    this.context = this.canvas.getContext('2d')!;
  }

  /** 正在即時播放。 */
  get live(): boolean { return this.id > 0; }

  /** 轉到某一台：先放上靜止的畫面。之後呼叫 play() 才開始真的跑。 */
  async tune(channel: Channel): Promise<void> {
    this.stop();
    const { turn } = this;
    this.channel = channel;
    this.lit = this.failed = false;
    try {
      const image = new Image();
      image.src = getPublicAssetUrl(`${FOLDER}${channel.id}.webp`);
      await image.decode();
      if (turn !== this.turn) return;
      this.canvas.width = image.naturalWidth;
      this.canvas.height = image.naturalHeight;
      this.context.drawImage(image, 0, 0);
      this.lit = true;
      this.version++;
    } catch { /* 沒有那張圖就等模擬器跑起來 */ }
  }

  /** 下載卡帶並接著示範往下播。@returns 有沒有成功 */
  play(): Promise<boolean> {
    const { channel, turn, canvas } = this;
    if (!channel || this.live || this.failed) return Promise.resolve(this.live);
    const id = ++serial;
    return new Promise((done) => {
      listeners.set(id, (reply) => {
        if (turn !== this.turn) {
          // 下載的時候已經轉走了。
          listeners.delete(id);
          if (reply.kind === 'ready') send({ kind: 'free', id });
          done(false);
        } else if (reply.kind === 'failed') {
          console.warn('[3D 電視] 這一台沒有訊號:', reply.reason);
          listeners.delete(id);
          this.id = 0;
          this.failed = true;
          done(false);
        } else if (reply.kind === 'ready') {
          if (canvas.width !== reply.width || canvas.height !== reply.height) { canvas.width = reply.width; canvas.height = reply.height; }
          this.id = id;
          this.lit = true;
          this.waiting = false;
          done(true);
        } else this.show(reply.pixels, reply.spent);
      });
      try {
        send({ kind: 'load', id, rom: absolute(getRomAssetUrl(import.meta.env.BASE_URL, channel.file, getRomCatalogEntry(channel.file).rev)), state: absolute(getPublicAssetUrl(`${FOLDER}${channel.id}.zip`)), overscan: [NES_OVERSCAN_TOP, NES_OVERSCAN_BOTTOM] });
      } catch (error) {
        // 沒有背景執行緒可用：停在靜止的畫面。
        console.warn('[3D 電視] 不能播示範:', error);
        listeners.delete(id);
        this.failed = true;
        done(false);
      }
    });
  }

  /**
   * 照原本的速度往下播，但背景執行緒最多忙幾成的時間；跑不動時寧可慢動作。
   * @param share 0–1
   */
  step(now: number, share: number): void {
    if (!this.id || this.waiting || now < this.next) return;
    this.share = share;
    const room = Math.min(4, Math.max(1, Math.floor(BURST / this.cost))), frames = Math.min(room, Math.max(1, Math.round((now - this.last) * 0.06))), { spare } = this;
    this.last = now;
    this.next = now + Math.min(room, 2) * 15;
    this.waiting = true;
    this.spare = null;
    this.asked = frames;
    send({ kind: 'run', id: this.id, frames, pixels: spare }, spare ? [spare] : []);
  }

  private show(pixels: ArrayBuffer, spent: number): void {
    this.waiting = false;
    this.cost += (spent / this.asked - this.cost) * 0.2;
    this.next = Math.max(this.next, this.last + spent / this.share);
    this.context.putImageData(new ImageData(new Uint8ClampedArray(pixels), this.canvas.width, this.canvas.height), 0, 0);
    this.spare = pixels;
    this.version++;
  }

  /** 停下來並釋放模擬器；畫面留在最後一格。 */
  stop(): void {
    this.turn++;
    if (this.id) { listeners.delete(this.id); send({ kind: 'free', id: this.id }); }
    this.id = 0;
    this.spare = null;
  }
}
