import { describe, expect, it, vi } from 'vitest';
import { createStoragePersistence, PERSIST_RETRY_MS } from '../src/storage/persistence';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => data.clear(),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() { return data.size; },
  } as Storage;
}

function setup(options: { persisted?: boolean; grant?: boolean; storage?: Storage; now?: number } = {}) {
  const persist = vi.fn(async () => options.grant ?? true);
  const persisted = vi.fn(async () => options.persisted ?? false);
  const storage = options.storage ?? memoryStorage();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  const persistence = createStoragePersistence({
    manager: () => ({ persist, persisted }),
    storage: () => storage,
    now: () => options.now ?? 1_000_000,
  });
  return { persistence, persist, persisted, storage };
}

describe('持久儲存請求', () => {
  it('尚未持久時向瀏覽器請求一次', async () => {
    const { persistence, persist } = setup();
    expect(await persistence.request()).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('同一次開啟只問一次', async () => {
    const { persistence, persist } = setup({ grant: false });
    await persistence.request();
    await persistence.request();
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('已經是持久儲存時不再請求', async () => {
    const { persistence, persist } = setup({ persisted: true });
    expect(await persistence.request()).toBe(true);
    expect(persist).not.toHaveBeenCalled();
  });

  it('被拒絕後七天內不再詢問，過了才再問', async () => {
    const storage = memoryStorage();
    const first = setup({ grant: false, storage, now: 1_000_000 });
    expect(await first.persistence.request()).toBe(false);

    const soon = setup({ storage, now: 1_000_000 + PERSIST_RETRY_MS - 1 });
    expect(await soon.persistence.request()).toBe(false);
    expect(soon.persist).not.toHaveBeenCalled();

    const later = setup({ storage, now: 1_000_000 + PERSIST_RETRY_MS });
    expect(await later.persistence.request()).toBe(true);
    expect(later.persist).toHaveBeenCalledTimes(1);
  });

  it('瀏覽器不支援或丟出錯誤時安靜略過', async () => {
    const unsupported = createStoragePersistence({ manager: () => undefined, storage: () => null, now: () => 0 });
    expect(await unsupported.request()).toBe(false);

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = createStoragePersistence({
      manager: () => ({ persist: async () => { throw new Error('denied'); }, persisted: async () => false }),
      storage: () => null,
      now: () => 0,
    });
    expect(await broken.request()).toBe(false);
  });
});
