/**
 * 兩台裝置直接相連（WebRTC）。連得上就不用繞伺服器，延遲短很多；連不上也沒關係，照樣走伺服器。
 */
const SERVERS: RTCIceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
/** 試了這麼久還沒通，或通了又斷，就重來一次。 */
const PATIENCE = 12_000, TRIES = 4;

type Signal = { offer?: string; answer?: string; ice?: RTCIceCandidateInit };

export class Peer {
  private connection: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private early: RTCIceCandidateInit[] = [];
  private tries = 0;
  private timer = 0;
  private closed = false;

  /** @param caller 由房主先開口 */
  constructor(private readonly caller: boolean, private readonly signal: (data: Signal) => void, private readonly receive: (bytes: Uint8Array) => void) {
    if (caller) void this.call();
  }

  get open(): boolean { return this.channel?.readyState === 'open'; }

  /** 送不出去就回傳 false，改走伺服器。 */
  send(bytes: Uint8Array): boolean {
    if (!this.open) return false;
    try { this.channel!.send(bytes as Uint8Array<ArrayBuffer>); return true; } catch { return false; }
  }

  close(): void {
    this.closed = true;
    this.drop();
  }

  private drop(): void {
    window.clearTimeout(this.timer);
    this.channel?.close();
    this.connection?.close();
    this.channel = this.connection = null;
    this.early = [];
  }

  private create(): RTCPeerConnection | null {
    this.drop();
    if (typeof RTCPeerConnection === 'undefined') return null;
    const connection = new RTCPeerConnection({ iceServers: SERVERS });
    this.connection = connection;
    // 晚到的按鍵沒有用，後面的封包會再帶一次：不排隊、不重送。
    const channel = connection.createDataChannel('keys', { ordered: false, maxRetransmits: 0, negotiated: true, id: 1 });
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => { this.tries = 0; window.clearTimeout(this.timer); };
    channel.onmessage = ({ data }) => { if (data instanceof ArrayBuffer) this.receive(new Uint8Array(data)); };
    this.channel = channel;
    connection.onicecandidate = ({ candidate }) => { if (candidate) this.signal({ ice: candidate.toJSON() }); };
    connection.onconnectionstatechange = () => {
      if (this.connection === connection && ['failed', 'disconnected'].includes(connection.connectionState)) this.again(connection.connectionState === 'failed' ? 500 : 4000);
    };
    this.again(PATIENCE);
    return connection;
  }

  /** 過一會兒還是不通，就由房主重新撥。 */
  private again(wait: number): void {
    window.clearTimeout(this.timer);
    if (!this.caller || this.closed) return;
    this.timer = window.setTimeout(() => { if (!this.open && ++this.tries < TRIES) void this.call(); }, wait);
  }

  private async call(): Promise<void> {
    try {
      const connection = this.create();
      if (!connection) return;
      await connection.setLocalDescription();
      this.signal({ offer: connection.localDescription!.sdp });
    } catch (error) { console.warn('[連線] 不能直接相連，改走伺服器:', error); }
  }

  async handle({ offer, answer, ice }: Signal): Promise<void> {
    if (this.closed) return;
    try {
      if (offer && !this.caller) {
        const connection = this.create();
        if (!connection) return;
        await connection.setRemoteDescription({ type: 'offer', sdp: offer });
        await connection.setLocalDescription();
        this.signal({ answer: connection.localDescription!.sdp });
        await this.flush(connection);
      } else if (answer && this.connection?.signalingState === 'have-local-offer') {
        const { connection } = this;
        await connection.setRemoteDescription({ type: 'answer', sdp: answer });
        await this.flush(connection);
      } else if (ice) {
        if (this.connection?.remoteDescription) await this.connection.addIceCandidate(ice);
        else this.early.push(ice);
      }
    } catch (error) { console.warn('[連線] 直接相連時出錯:', error); }
  }

  /** 比對方的說明早到的位址，等說明到了再加。 */
  private async flush(connection: RTCPeerConnection): Promise<void> {
    for (const ice of this.early.splice(0)) await connection.addIceCandidate(ice);
  }
}
