/**
 * 雲端存檔。內容原封不動存著，不解讀；同一格留最近幾份，蓋錯了找得回來。
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { type Database, digest, transaction } from './db.ts';

/** 和 src/features/save-backup.ts 的備份範圍一致：只收存檔，不收別的。 */
const KEYS = /^(?:emu_savestate_|emu_sram_|snes9x-save-cache:|n64:\/mupen64plus\/saves\/).{1,300}$/su;
export const MAX_SAVE = 8 * 1024 * 1024;
const KEEP = 8, MAX_TOTAL = 200 * 1024 * 1024, FUTURE = 5 * 60_000;

export interface SaveInfo { id: number; key: string; at: number; hash: string; size: number }

export type PutResult = { ok: true; current: SaveInfo; stored: boolean } | { ok: false; why: 'key' | 'data' | 'full' };

export class Saves {
  private readonly db: Database;
  private readonly now: () => number;

  constructor(db: Database, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** 每一格現在的那一份。 */
  latest(user: number): SaveInfo[] {
    return this.db.prepare(`
      SELECT id, key, at, hash, size FROM (
        SELECT id, key, at, hash, size, ROW_NUMBER() OVER (PARTITION BY key ORDER BY at DESC, id DESC) AS place FROM saves WHERE user = ?
      ) WHERE place = 1 ORDER BY key`).all(user) as unknown as SaveInfo[];
  }

  history(user: number, key: string): SaveInfo[] {
    return this.db.prepare('SELECT id, key, at, hash, size FROM saves WHERE user = ? AND key = ? ORDER BY at DESC, id DESC').all(user, key) as unknown as SaveInfo[];
  }

  /** gzip 過的內容。 */
  read(user: number, id: number): Uint8Array | null {
    return (this.db.prepare('SELECT data FROM saves WHERE user = ? AND id = ?').get(user, id) as { data: Uint8Array } | undefined)?.data ?? null;
  }

  /**
   * 收下一份。比現在的舊也收，放進歷史就好，不會蓋掉新的。
   * @param hash 裝置算好的 SHA-256；對不上代表路上壞了，不收
   */
  put(user: number, key: string, at: number, hash: string, body: Uint8Array): PutResult {
    if (!KEYS.test(key)) return { ok: false, why: 'key' };
    let raw: Uint8Array;
    try {
      const zipped = body[0] === 0x1f && body[1] === 0x8b;
      raw = zipped ? gunzipSync(body, { maxOutputLength: MAX_SAVE }) : body;
    } catch { return { ok: false, why: 'data' }; }
    if (raw.length === 0 || raw.length > MAX_SAVE || digest(raw) !== hash) return { ok: false, why: 'data' };
    // 裝置的時鐘可能不準；不能讓一份「明年的存檔」一直排在最前面。
    const time = Math.min(Math.max(0, Math.floor(at)), this.now() + FUTURE);
    return transaction(this.db, () => {
      const before = this.history(user, key), current = before[0];
      if (current?.hash === hash) {
        if (time > current.at) this.db.prepare('UPDATE saves SET at = ? WHERE id = ?').run(time, current.id);
        return { ok: true, current: { ...current, at: Math.max(time, current.at) }, stored: false };
      }
      const same = before.find((item) => item.hash === hash && item.at === time);
      if (same) return { ok: true, current: current!, stored: false };
      const data = gzipSync(raw, { level: 6 });
      const { total } = this.db.prepare('SELECT COALESCE(SUM(LENGTH(data)), 0) AS total FROM saves WHERE user = ?').get(user) as { total: number };
      if (total + data.length > MAX_TOTAL) return { ok: false, why: 'full' };
      this.db.prepare('INSERT INTO saves (user, key, at, hash, size, data) VALUES (?, ?, ?, ?, ?, ?)').run(user, key, time, hash, raw.length, data);
      const all = this.history(user, key);
      for (const old of all.slice(KEEP)) this.db.prepare('DELETE FROM saves WHERE id = ?').run(old.id);
      return { ok: true, current: all[0]!, stored: true };
    });
  }
}
