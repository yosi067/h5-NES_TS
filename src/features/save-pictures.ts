/**
 * 存檔格旁邊的小圖：存檔成功時記下當時的畫面。
 *
 * 放在自己的資料庫，不動存檔本身，也不會進備份檔。每張圖都記著是哪一次存的，
 * 時間對不上（還原了備份、換了方式重新存過）就不顯示，不會配錯圖。
 */
import { gamePicture } from './game-picture';
import { onSaveRecorded } from './save-meta';

const DATABASE = 'h5emu-save-pictures', STORE = 'pictures';
/** 一張約 5–15 KB；太多就從最舊的開始丟。 */
const LIMIT = 400;

interface SavedPicture { key: string; at: number; url: string }

const listeners = new Set<() => void>();
let database: Promise<IDBDatabase> | null = null;

/** 有新的小圖存好了。 */
export function onPictureSaved(listener: () => void): void { listeners.add(listener); }

/** 圖要和現在這次存檔對得上才算數。 */
export function matchPicture(entry: SavedPicture | undefined, at: number | null): string | null {
  return entry && at !== null && entry.at === at && entry.url.startsWith('data:image/') ? entry.url : null;
}

function openDatabase(): Promise<IDBDatabase> {
  if (database) return database;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE, { keyPath: 'key' }).createIndex('at', 'at'); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const forget = (): void => { if (database === opening) database = null; };
      request.result.onversionchange = () => { request.result.close(); forget(); };
      request.result.onclose = forget;
      resolve(request.result);
    };
  });
  database = opening;
  return opening;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>, retry = true): Promise<T> {
  try {
    const db = await openDatabase();
    return await new Promise<T>((resolve, reject) => {
      const request = work(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    // 手機把分頁放到背景時，連線可能已經被收掉；重開一次。
    database = null;
    if (!retry) throw error;
    return run(mode, work, false);
  }
}

/** 轉成可以存、可以傳的小圖。 */
export function pictureUrl(canvas: HTMLCanvasElement): string {
  const webp = canvas.toDataURL('image/webp', 0.75);
  // 不會存 webp 的瀏覽器會給很大的 png，改用 jpeg。
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.75);
}

/** 記下這次存檔的畫面。只是輔助資訊，出錯不影響存檔。 */
export async function keepPicture(key: string, at: number, picture: ReturnType<typeof gamePicture>): Promise<void> {
  try {
    const canvas = await picture;
    if (!canvas) return;
    const entry: SavedPicture = { key, at, url: pictureUrl(canvas) };
    await run('readwrite', (store) => store.put(entry));
    const extra = await run('readonly', (store) => store.count()) - LIMIT;
    if (extra > 0) for (const old of await run('readonly', (store) => store.index('at').getAllKeys(null, extra))) await run('readwrite', (store) => store.delete(old));
    for (const listener of listeners) listener();
  } catch (error) {
    console.warn('[存檔畫面] 沒有存到:', error);
  }
}

/** 存檔換了位置，當時的畫面跟著過去。 */
export async function copyPicture(from: string, to: string): Promise<void> {
  try {
    const entry = await run('readonly', (store) => store.get(from) as IDBRequest<SavedPicture | undefined>);
    if (entry) await run('readwrite', (store) => store.put({ ...entry, key: to }));
  } catch (error) {
    console.warn('[存檔畫面] 沒有帶過去:', error);
  }
}

/** 這一格存檔當時的畫面；沒拍到、或不是這一次存的，就是 null。 */
export async function savedPicture(key: string, at: number | null): Promise<string | null> {
  if (at === null) return null;
  try {
    return matchPicture(await run('readonly', (store) => store.get(key) as IDBRequest<SavedPicture | undefined>), at);
  } catch {
    return null;
  }
}

/** 玩家存檔時自動拍照；離開時的自動存檔由 autosave 自己拍（那時遊戲馬上就要收掉）。 */
export function setupSavePictures(): void {
  onSaveRecorded((key, at) => { if (!key.endsWith('_auto')) void keepPicture(key, at, gamePicture()); });
}
