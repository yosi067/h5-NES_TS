/**
 * 回憶牆的照片：離開遊戲時最後的畫面，存在自己的資料庫裡，和遊戲存檔完全分開。
 * 一張連同最後幾秒的動態，大多是幾十 KB，只留最近的二十四張。無痕模式等不能存的情況就只留在記憶體裡。
 */
import type { Shot } from './photo-camera';

/** 以前拍的照片沒有動態（reel），就是不會動而已。 */
export interface Photo extends Shot {
  id: number;
  file: string;
  at: number;
  /** 玩了幾秒。 */
  seconds: number;
}

export const PHOTO_LIMIT = 24;
/** 同一款遊戲在這段時間內再玩，照片換新、時間累加，牆上不會整排都是同一款。 */
const SAME_SITTING = 12 * 3600 * 1000;
const DATABASE = 'h5emu-room3d', STORE = 'photos';

/** 決定這張新照片要取代哪一張（沒有就 null），以及哪些太舊要拿下來。list 由新到舊。 */
export function placePhoto(list: ReadonlyArray<Pick<Photo, 'id' | 'file' | 'at'>>, file: string, at: number): { replace: number | null; drop: number[] } {
  const same = list.find((photo) => photo.file === file && at - photo.at < SAME_SITTING);
  const rest = list.filter((photo) => photo !== same);
  return { replace: same?.id ?? null, drop: rest.slice(PHOTO_LIMIT - 1).map((photo) => photo.id) };
}

const wait = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('照片資料庫無法使用')); });

export class PhotoStore {
  /** 由新到舊。 */
  list: Photo[] = [];
  private database: IDBDatabase | null = null;
  private next = -1;

  async open(): Promise<void> {
    try {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true }); };
      this.database = await wait(request);
      this.database.onversionchange = () => { this.database?.close(); this.database = null; };
      this.list = (await wait(this.store('readonly').getAll() as IDBRequest<Photo[]>)).sort((a, b) => b.at - a.at).slice(0, PHOTO_LIMIT);
    } catch { this.database = null; }
  }

  private store(mode: IDBTransactionMode): IDBObjectStore { return this.database!.transaction(STORE, mode).objectStore(STORE); }

  async add(shot: Omit<Photo, 'id'>): Promise<Photo> {
    const { replace, drop } = placePhoto(this.list, shot.file, shot.at);
    const before = this.list.find((photo) => photo.id === replace);
    const photo: Photo = { ...shot, seconds: shot.seconds + (before?.seconds ?? 0), id: replace ?? 0 };
    try {
      if (!this.database) throw new Error('沒有資料庫');
      const store = this.store('readwrite');
      for (const id of drop) store.delete(id);
      const { id, ...rest } = photo;
      photo.id = Number(await wait(store.put(id ? photo : rest)));
    } catch { photo.id ||= this.next--; }
    this.list = [photo, ...this.list.filter((item) => item.id !== replace && !drop.includes(item.id))];
    return photo;
  }

  async remove(id: number): Promise<void> {
    this.list = this.list.filter((photo) => photo.id !== id);
    try { if (this.database && id > 0) await wait(this.store('readwrite').delete(id)); } catch { /* 下次打開時還在，可以再拿一次 */ }
  }

  close(): void { this.database?.close(); this.database = null; }
}
