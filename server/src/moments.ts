/**
 * 「幫我過這關」：把遊戲的這一刻丟給朋友，朋友從同一個地方接著玩。
 */
import { gunzipSync } from 'node:zlib';
import { type Database, newCode } from './db.ts';

const KEEP = 60, MAX_STATE = 4 * 1024 * 1024, MAX_PICTURE = 60_000;

export interface MomentInfo { id: string; name: string; user: number; file: string; core: string; parent: string | null; picture: string; created: number }

export class Moments {
  private readonly db: Database;
  private readonly now: () => number;

  constructor(db: Database, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  add(user: number, info: { file: string; core: string; parent?: string | null; picture: string }, data: Uint8Array): string | null {
    if (!/^[a-z0-9]{1,12}$/.test(info.core)) return null;
    if (!/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(info.picture) || info.picture.length > MAX_PICTURE) return null;
    try { if (gunzipSync(data, { maxOutputLength: MAX_STATE }).length === 0) return null; } catch { return null; }
    const parent = info.parent && this.get(info.parent) ? info.parent : null;
    const id = newCode(8);
    this.db.prepare('INSERT INTO moments (id, user, file, core, parent, picture, created, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, user, info.file, info.core, parent, info.picture, this.now(), data);
    this.db.prepare('DELETE FROM moments WHERE id NOT IN (SELECT id FROM moments ORDER BY created DESC, rowid DESC LIMIT ?)').run(KEEP);
    return id;
  }

  private static readonly COLUMNS = 'm.id, u.name, m.user, m.file, m.core, m.parent, m.picture, m.created FROM moments m JOIN users u ON u.id = m.user';

  recent(limit = 12): MomentInfo[] {
    return this.db.prepare(`SELECT ${Moments.COLUMNS} ORDER BY m.created DESC, m.rowid DESC LIMIT ?`).all(limit) as unknown as MomentInfo[];
  }

  get(id: string): MomentInfo | null {
    return (this.db.prepare(`SELECT ${Moments.COLUMNS} WHERE m.id = ?`).get(id) as unknown as MomentInfo | undefined) ?? null;
  }

  read(id: string): Uint8Array | null {
    return (this.db.prepare('SELECT data FROM moments WHERE id = ?').get(id) as { data: Uint8Array } | undefined)?.data ?? null;
  }

  /** 只有丟出來的人可以收回。 */
  remove(id: string, user: number): boolean {
    return this.db.prepare('DELETE FROM moments WHERE id = ? AND user = ?').run(id, user).changes === 1;
  }
}
