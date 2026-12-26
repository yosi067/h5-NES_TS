/**
 * 和伺服器的即時連線：斷了會自己連回來。只管收送，誰在房間裡、怎麼一起玩在 party.ts。
 */
type Listener = (message: any) => void;

/** 這麼久沒有任何回音，就當作斷了。 */
const SILENCE = 8_000, ECHO_EVERY = 20_000;
const RETRY = [500, 1000, 2000, 4000, 8000, 15_000];

export class Link {
  /** 伺服器轉送的二進位訊息，第一個位元組是誰送的。 */
  onBytes: (bytes: Uint8Array) => void = () => {};
  /** 到伺服器來回多久（毫秒）；還不知道是 null。 */
  delay: number | null = null;
  private socket: WebSocket | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();
  private tries = 0;
  private retry = 0;
  private pulse = 0;
  private silence = 0;

  constructor(private readonly address: string) {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.wake(); });
    window.addEventListener('online', () => this.wake());
  }

  get up(): boolean { return this.socket?.readyState === WebSocket.OPEN; }

  /** 'up'、'down' 是連上和斷線，其他是伺服器送來的訊息。 */
  on(type: string, listener: Listener): void {
    const all = this.listeners.get(type) ?? new Set();
    all.add(listener);
    this.listeners.set(type, all);
  }

  private emit(type: string, message: unknown = null): void {
    for (const listener of this.listeners.get(type) ?? []) {
      try { listener(message); } catch (error) { console.error('[連線]', type, error); }
    }
  }

  connect(): void {
    window.clearTimeout(this.retry);
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;
    const socket = new WebSocket(this.address);
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      this.tries = 0;
      this.pulse = window.setInterval(() => this.echo(), ECHO_EVERY);
      this.echo();
      this.emit('up');
    };
    socket.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer) { this.onBytes(new Uint8Array(data)); return; }
      const message = JSON.parse(String(data)) as { t: string; at?: number };
      if (message.t === 'echo') {
        window.clearTimeout(this.silence);
        this.delay = performance.now() - (message.at ?? 0);
      } else this.emit(message.t, message);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      window.clearInterval(this.pulse);
      window.clearTimeout(this.silence);
      this.delay = null;
      this.emit('down');
      this.retry = window.setTimeout(() => this.connect(), RETRY[Math.min(this.tries++, RETRY.length - 1)]);
    };
  }

  /** 手機從背景回來時，連線可能早就斷了但還沒發現：問一聲，沒回音就重連。 */
  private wake(): void {
    if (this.up) this.echo();
    else { this.tries = 0; this.connect(); }
  }

  private echo(): void {
    this.send({ t: 'echo', at: performance.now() });
    window.clearTimeout(this.silence);
    this.silence = window.setTimeout(() => {
      const dead = this.socket;
      dead?.close();
      // 真的斷了的連線，關閉也要等很久才有通知。
      dead?.onclose?.(new CloseEvent('close'));
    }, SILENCE);
  }

  send(message: object): boolean {
    if (!this.up) return false;
    this.socket!.send(JSON.stringify(message));
    return true;
  }

  sendBytes(bytes: Uint8Array): void { if (this.up) this.socket!.send(bytes); }
}
