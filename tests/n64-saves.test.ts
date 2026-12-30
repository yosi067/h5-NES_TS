import { afterEach, describe, expect, it, vi } from 'vitest';
import { listN64Saves } from '../src/features/save-backup';

/** 只有一個資料表、只會從頭讀到尾的假資料庫。 */
function pretend(records: Array<[string, unknown]>): void {
  const later = (run: () => void): void => { setTimeout(run); };
  const db = {
    objectStoreNames: { contains: () => true },
    close() {},
    transaction() {
      const transaction: { oncomplete?: () => void; objectStore: () => unknown } = {
        objectStore: () => ({
          openCursor() {
            const request: { result?: unknown; onsuccess?: () => void } = {};
            let at = 0;
            const next = (): void => later(() => {
              request.result = at < records.length ? { key: records[at][0], value: records[at][1], continue: () => { at++; next(); } } : null;
              request.onsuccess?.();
              if (!request.result) transaction.oncomplete?.();
            });
            next();
            return request;
          },
        }),
      };
      return transaction;
    },
  };
  vi.stubGlobal('indexedDB', {
    databases: async () => [{ name: '/mupen64plus' }],
    open() { const request: { result: unknown; onsuccess?: () => void } = { result: db }; later(() => request.onsuccess?.()); return request; },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('讀出 N64 的存檔（備份和帳號同步都從這裡拿）', () => {
  it('核心自己存的（Int8Array）和還原進來的（Uint8Array）都要，內容一樣；資料夾和設定不要', async () => {
    pretend([
      ['/mupen64plus/data/mupen64plus.cfg', { contents: new Uint8Array([1]) }],
      ['/mupen64plus/saves', { mode: 16832 }],
      ['/mupen64plus/saves/Mario.eep', { contents: new Int8Array([-1, 0, 127, -128]) }],
      ['/mupen64plus/saves/Zelda.sra', { contents: new Uint8Array([255, 0, 127, 128]) }],
    ]);
    expect(await listN64Saves()).toEqual([
      ['/mupen64plus/saves/Mario.eep', new Uint8Array([255, 0, 127, 128])],
      ['/mupen64plus/saves/Zelda.sra', new Uint8Array([255, 0, 127, 128])],
    ]);
  });
});
