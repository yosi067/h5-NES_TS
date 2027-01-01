/**
 * 錄音帶放在自己的資料庫裡，和遊戲存檔、回憶牆的照片都分開。
 * 標籤和聲音分兩處存：列出有哪些錄音帶時，不必把每一卷的聲音都讀進記憶體。
 */
import type { TapeSound } from './tape-sound';

export interface TapeInfo extends Omit<TapeSound, 'data'> {
  id: number;
  /** 清單裡的檔名；從裝置讀取的 ROM 是空字串。 */
  file: string;
  title: string;
  at: number;
}

export const TAPE_LIMIT = 12;
const DATABASE = 'h5emu-tapes', LABELS = 'labels', SOUNDS = 'sounds';

const wait = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('錄音帶的資料庫無法使用')); });
const done = (transaction: IDBTransaction) => new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('錄音帶存不進去')); });

export class TapeStore {
  /** 由新到舊。 */
  list: TapeInfo[] = [];
  private database: IDBDatabase | null = null;
  private opening: Promise<void> | null = null;
  /** 存不進資料庫的（無痕模式、空間滿了）只留在這裡，關掉網頁就沒了。 */
  private readonly loose = new Map<number, Uint8Array>();
  private next = -1;
  private readonly watchers = new Set<() => void>();

  watch(watcher: () => void): () => void { this.watchers.add(watcher); return () => { this.watchers.delete(watcher); }; }
  private changed(): void { for (const watcher of this.watchers) watcher(); }

  open(): Promise<void> { return this.opening ??= this.connect(); }

  private async connect(): Promise<void> {
    try {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore(LABELS, { keyPath: 'id', autoIncrement: true }); request.result.createObjectStore(SOUNDS); };
      const database = await wait(request);
      this.database = database;
      database.onversionchange = () => { database.close(); this.database = null; };
      const saved = await wait(database.transaction(LABELS).objectStore(LABELS).getAll() as IDBRequest<TapeInfo[]>);
      this.list = [...this.list, ...saved].sort((a, b) => b.at - a.at);
    } catch { this.database = null; }
    this.changed();
  }

  get full(): boolean { return this.list.length >= TAPE_LIMIT; }

  /** @returns kept 是 false 代表只留在記憶體裡 */
  async add({ data, ...label }: TapeSound & Pick<TapeInfo, 'file' | 'title' | 'at'>): Promise<{ tape: TapeInfo; kept: boolean }> {
    await this.open();
    let id = 0;
    try {
      if (!this.database) throw new Error('沒有資料庫');
      const transaction = this.database.transaction([LABELS, SOUNDS], 'readwrite'), finished = done(transaction);
      // 兩邊一起存好才算數；先接住失敗，等一下再看結果。
      finished.catch(() => undefined);
      const key = Number(await wait(transaction.objectStore(LABELS).add(label)));
      transaction.objectStore(SOUNDS).put(data, key);
      await finished;
      id = key;
    } catch {
      id = this.next--;
      this.loose.set(id, data);
    }
    const tape = { ...label, id };
    this.list = [tape, ...this.list];
    this.changed();
    return { tape, kept: id > 0 };
  }

  async sound(id: number): Promise<Uint8Array | null> {
    if (id < 0) return this.loose.get(id) ?? null;
    try { return (await wait(this.database!.transaction(SOUNDS).objectStore(SOUNDS).get(id) as IDBRequest<Uint8Array | undefined>)) ?? null; } catch { return null; }
  }

  async remove(id: number): Promise<void> {
    this.loose.delete(id);
    try {
      if (id > 0 && this.database) {
        const transaction = this.database.transaction([LABELS, SOUNDS], 'readwrite'), finished = done(transaction);
        transaction.objectStore(LABELS).delete(id);
        transaction.objectStore(SOUNDS).delete(id);
        await finished;
      }
    } catch { /* 下次打開時還在，可以再丟一次 */ }
    this.list = this.list.filter((tape) => tape.id !== id);
    this.changed();
  }
}

export const tapes = new TapeStore();
