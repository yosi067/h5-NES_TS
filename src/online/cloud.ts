/**
 * 雲端存檔：這台裝置的存檔和伺服器上的互相補齊，內容原封不動。
 *
 * 每一格都記得「上次兩邊一樣的內容」（note.hash），所以知道是哪一邊改過：
 * 只有一邊改過，就照改過的那一邊；兩邊都改過，比較新的當作現在的進度，另一份留在伺服器的歷史裡。
 */
export interface Remote { key: string; id: number; at: number; hash: string; size: number }

/** 這台裝置上的存檔；測試時換成假的。 */
export interface SaveStore {
  /** 每一格和它的記號；記號沒變就代表內容沒變，不用整份讀出來。 */
  list(): Promise<Map<string, string>>;
  read(key: string): Promise<Uint8Array | null>;
  /** 寫進這台裝置；放不下就回傳 false。 */
  write(key: string, bytes: Uint8Array, at: number): Promise<boolean>;
  /** 玩家什麼時候存的；不知道就是 null。 */
  time(key: string): number | null;
  /** 正在玩這一款，現在不能換掉。 */
  busy(key: string): boolean;
}

export interface CloudServer {
  list(): Promise<Remote[]>;
  get(id: number): Promise<Uint8Array>;
  /** 回傳伺服器上現在的那一份；空間滿了是 null。 */
  put(key: string, at: number, hash: string, bytes: Uint8Array): Promise<Remote | null>;
}

/** 記在這台裝置上的事。 */
interface Note {
  /** 上次兩邊一樣的內容，以及那時候的記號。 */
  hash?: string;
  stamp?: string;
  /** 上次看到的記號、什麼時候發現它變了。 */
  seen: string;
  at?: number;
}
export type Notes = Record<string, Note>;

export interface Local { hash: string; at: number | null }

/** 這一格該怎麼辦。at 是上傳時要寫的時間。 */
export function decide(local: Local | null, remote: Pick<Remote, 'hash' | 'at'> | null, base: string | null, now: number): { step: 'none' | 'agree' | 'up' | 'down'; at: number; then?: 'down' } {
  if (!local) return { step: remote ? 'down' : 'none', at: 0 };
  // 不知道什麼時候存的：雲端還沒有就當作剛存的，已經有了就當作比較舊。
  const at = local.at ?? (remote ? 1 : now);
  if (!remote) return { step: 'up', at };
  if (local.hash === remote.hash) return { step: 'agree', at };
  if (base === local.hash) return { step: 'down', at: 0 };
  // 只有這台改過：就算這台的時鐘慢，也要排在伺服器那一份後面。
  if (base === remote.hash) return { step: 'up', at: Math.max(at, remote.at + 1) };
  // 兩邊都改過，或第一次遇到就不一樣：比較舊的那一份也送上去留著。
  return at > remote.at ? { step: 'up', at } : { step: 'up', at, then: 'down' };
}

export async function hashOf(bytes: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface CloudState { busy: boolean; error: '' | 'offline' | 'full'; count: number; at: number | null }

export class Cloud {
  state: CloudState = { busy: false, error: '', count: 0, at: null };
  private job: Promise<void> | null = null;
  private again = false;

  /**
   * @param changed 狀態變了
   * @param arrived 有存檔從別的裝置來了
   */
  constructor(
    private readonly store: SaveStore,
    private readonly server: CloudServer,
    private readonly notes: { load(): Notes; save(notes: Notes): void },
    private readonly changed: () => void = () => {},
    private readonly arrived: (keys: string[]) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  /** 補齊一次。已經在做的話，做完再來一次。 */
  sync(): Promise<void> {
    if (this.job) { this.again = true; return this.job; }
    this.set({ busy: true });
    this.job = (async () => {
      try {
        do { this.again = false; await this.pass(); } while (this.again);
      } catch (error) {
        console.warn('[雲端存檔] 沒有做完，等一下再試:', error);
        this.set({ error: 'offline' });
      } finally {
        this.job = null;
        this.set({ busy: false });
      }
    })();
    return this.job;
  }

  /** 看看哪幾格變了、記下現在的時間。不用網路，所以離線時存的進度也知道是什麼時候。 */
  async look(): Promise<void> {
    const notes = this.notes.load();
    if (this.note(notes, await this.store.list())) this.notes.save(notes);
  }

  /** 玩家剛從備份還原了這幾格：當作現在存的，不會被雲端上的舊進度蓋掉。 */
  async restored(keys: readonly string[]): Promise<void> {
    const notes = this.notes.load(), stamps = await this.store.list();
    for (const key of keys) if (stamps.has(key)) notes[key] = { ...notes[key], seen: stamps.get(key)!, at: this.now() };
    this.notes.save(notes);
  }

  private note(notes: Notes, stamps: Map<string, string>): boolean {
    let changed = false;
    for (const [key, stamp] of stamps) {
      const note = notes[key];
      if (note?.seen === stamp) continue;
      // 第一次看到的不知道是什麼時候存的。
      notes[key] = { ...note, seen: stamp, ...(note ? { at: this.now() } : {}) };
      changed = true;
    }
    return changed;
  }

  private set(change: Partial<CloudState>): void { this.state = { ...this.state, ...change }; this.changed(); }

  private async pass(): Promise<void> {
    const notes = this.notes.load(), stamps = await this.store.list(), arrived: string[] = [];
    this.note(notes, stamps);
    this.notes.save(notes);
    const remotes = new Map((await this.server.list()).map((remote) => [remote.key, remote]));
    let full = false, count = 0;
    for (const key of new Set([...stamps.keys(), ...remotes.keys()])) {
      const done = await this.one(key, stamps.get(key), remotes.get(key) ?? null, notes);
      if (done === 'full') full = true; else count++;
      if (done === 'down') arrived.push(key);
      // 一格一格記，中途斷線也不用從頭來。
      if (done !== 'same') this.notes.save(notes);
    }
    this.set({ error: full ? 'full' : '', count, at: this.now() });
    if (arrived.length) this.arrived(arrived);
  }

  private async one(key: string, stamp: string | undefined, remote: Remote | null, notes: Notes): Promise<'same' | 'up' | 'down' | 'full'> {
    const note = notes[key], base = note?.hash ?? null;
    if (base && stamp !== undefined && note.stamp === stamp && remote?.hash === base) return 'same';
    let bytes: Uint8Array | null = null, hash = base && note.stamp === stamp ? base : null;
    if (stamp !== undefined && !hash) {
      bytes = await this.store.read(key);
      hash = bytes ? await hashOf(bytes) : null;
    }
    const { step, at, then } = decide(hash ? { hash, at: this.store.time(key) ?? note?.at ?? null } : null, remote, base, this.now());
    const agree = (agreed: string, mark: string): void => { notes[key] = { ...notes[key], hash: agreed, stamp: mark, seen: mark }; };
    if (step === 'none') return 'same';
    if (step === 'agree') { agree(hash!, stamp!); return 'up'; }
    let current = remote;
    if (step === 'up') {
      bytes ??= await this.store.read(key);
      if (!bytes) return 'same';
      current = await this.server.put(key, at, hash!, bytes);
      if (!current) return 'full';
      if (current.hash === hash) { agree(hash!, stamp!); return 'up'; }
      if (!then && current.at <= at) return 'up';
    }
    // 正在玩的這一款先不換，離開遊戲後會再來一次。
    if (!current || this.store.busy(key)) return 'same';
    const next = await this.server.get(current.id);
    if (await hashOf(next) !== current.hash) throw new Error(`下載的內容不對：${key}`);
    // 下載的這段時間，玩家可能又存了一次。
    if ((await this.store.list()).get(key) !== stamp) { this.again = true; return 'same'; }
    if (!await this.store.write(key, next, current.at)) return 'full';
    agree(current.hash, (await this.store.list()).get(key) ?? '');
    notes[key].at = current.at;
    return 'down';
  }
}
