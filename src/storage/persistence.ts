/**
 * 請瀏覽器把本站的儲存空間標為「持久」，降低存檔被自動清除的機會
 * （例如 iPhone Safari 會清掉一段時間沒開啟的網站資料）。
 *
 * 只是提出請求：瀏覽器可以拒絕，拒絕時一切照舊。不會改動任何已存在的資料。
 */
import { getSafeStorage } from '../app/storage';

const LAST_REQUEST_KEY = 'h5emu.storage-persist.v1';
/** 被拒絕後隔多久再問一次（部分瀏覽器每次請求都會跳出詢問視窗）。 */
export const PERSIST_RETRY_MS = 7 * 24 * 60 * 60 * 1000;

interface PersistenceDeps {
  manager: () => Pick<StorageManager, 'persist' | 'persisted'> | undefined;
  storage: () => Storage | null;
  now: () => number;
}


export function createStoragePersistence(deps: PersistenceDeps): { request(): Promise<boolean> } {
  let requestedThisSession = false;
  return {
    /** 回傳目前是否為持久儲存。同一次開啟只會真正詢問瀏覽器一次。 */
    async request(): Promise<boolean> {
      if (requestedThisSession) return false;
      requestedThisSession = true;
      try {
        const manager = deps.manager();
        if (!manager || typeof manager.persist !== 'function') return false;
        if (typeof manager.persisted === 'function' && await manager.persisted()) return true;

        const storage = deps.storage();
        const now = deps.now();
        const lastRequest = Number(storage?.getItem(LAST_REQUEST_KEY) ?? 0);
        if (Number.isFinite(lastRequest) && lastRequest > 0 && now - lastRequest < PERSIST_RETRY_MS) return false;
        try {
          storage?.setItem(LAST_REQUEST_KEY, String(now));
        } catch {
          // 記不住上次詢問時間時，只是下次開啟會再問一次。
        }
        const granted = await manager.persist();
        console.info(`[儲存] 持久儲存${granted ? '已啟用' : '未獲瀏覽器同意'}`);
        return granted;
      } catch (error) {
        console.warn('[儲存] 無法請求持久儲存:', error);
        return false;
      }
    },
  };
}


const storagePersistence = createStoragePersistence({
  manager: () => (typeof navigator === 'undefined' ? undefined : navigator.storage),
  storage: getSafeStorage,
  now: Date.now,
});

/** 玩家第一次成功存檔後呼叫。 */
export function requestPersistentStorage(): Promise<boolean> {
  return storagePersistence.request();
}
