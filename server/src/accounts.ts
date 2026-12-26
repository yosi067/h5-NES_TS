/**
 * 帳號：沒有密碼。朋友用邀請碼進來、取個名字；多一台裝置就用自己產生的登入碼。
 */
import { randomBytes } from 'node:crypto';
import { cleanCode, type Database, digest, newCode, transaction } from './db.ts';

export interface User { id: number; name: string; admin: boolean }

const DAY = 86_400_000;
export const SESSION_DAYS = 180;
const INVITE_DAYS = 7, DEVICE_MINUTES = 10;

export type Entry =
  | { ok: true; token: string; user: User }
  /** 邀請碼是對的，還要取名字；或名字不能用。 */
  | { ok: false; why: 'code' | 'name' | 'taken' };

/** 名字會給朋友看到：最多 12 個字，不能有看不見的字元。 */
export function cleanName(text: string): string {
  const name = text.normalize('NFC').replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim();
  return [...name].length <= 12 ? name : '';
}

export class Accounts {
  private readonly db: Database;
  private readonly now: () => number;

  constructor(db: Database, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  invite(admin = false): string {
    return this.code('invite', null, admin, INVITE_DAYS * DAY, 10);
  }

  /** 舊的登入碼一起作廢，同時只有一組有效。 */
  deviceCode(user: number, minutes = DEVICE_MINUTES): string {
    this.db.prepare("DELETE FROM codes WHERE kind = 'device' AND user = ?").run(user);
    return this.code('device', user, false, minutes * 60_000, 8);
  }

  /** 朋友的每台裝置都進不來了（換手機、清掉瀏覽器資料）：站長給他一個新的登入連結。 */
  wayBack(name: string): string | null {
    const user = this.idOf(name);
    return user === null ? null : this.deviceCode(user, INVITE_DAYS * 24 * 60);
  }

  /** 每台裝置都登出，手上的登入碼也作廢。存檔留著，之後給他登入連結就能回來。 */
  signOut(name: string): boolean {
    const user = this.idOf(name);
    if (user === null) return false;
    this.db.prepare('DELETE FROM sessions WHERE user = ?').run(user);
    this.db.prepare("DELETE FROM codes WHERE kind = 'device' AND user = ?").run(user);
    return true;
  }

  /** 每個人，和上次什麼時候來（一天記一次）；都登出了是 null。 */
  people(): Array<{ name: string; admin: number; seen: number | null }> {
    return this.db.prepare('SELECT name, admin, (SELECT MAX(seen) FROM sessions WHERE user = users.id) AS seen FROM users ORDER BY id').all() as unknown as Array<{ name: string; admin: number; seen: number | null }>;
  }

  private idOf(name: string): number | null {
    return (this.db.prepare('SELECT id FROM users WHERE name = ?').get(cleanName(name)) as { id: number } | undefined)?.id ?? null;
  }

  private code(kind: string, user: number | null, admin: boolean, life: number, length: number): string {
    this.db.prepare('DELETE FROM codes WHERE expires < ?').run(this.now());
    const code = newCode(length);
    this.db.prepare('INSERT INTO codes (hash, kind, user, admin, expires) VALUES (?, ?, ?, ?, ?)').run(digest(code), kind, user, Number(admin), this.now() + life);
    return code;
  }

  enter(text: string, nickname: string): Entry {
    return transaction(this.db, () => {
      const hash = digest(cleanCode(text));
      const code = this.db.prepare('SELECT kind, user, admin FROM codes WHERE hash = ? AND expires >= ?').get(hash, this.now()) as { kind: string; user: number | null; admin: number } | undefined;
      if (!code) return { ok: false, why: 'code' };
      let user = code.user;
      if (code.kind === 'invite') {
        const name = cleanName(nickname);
        if (!name) return { ok: false, why: 'name' };
        if (this.db.prepare('SELECT 1 FROM users WHERE name = ?').get(name)) return { ok: false, why: 'taken' };
        user = Number(this.db.prepare('INSERT INTO users (name, admin, created) VALUES (?, ?, ?)').run(name, code.admin, this.now()).lastInsertRowid);
      }
      this.db.prepare('DELETE FROM codes WHERE hash = ?').run(hash);
      const token = randomBytes(32).toString('base64url');
      this.db.prepare('INSERT INTO sessions (hash, user, created, seen) VALUES (?, ?, ?, ?)').run(digest(token), user, this.now(), this.now());
      return { ok: true, token, user: this.user(user!)! };
    });
  }

  private user(id: number): User | null {
    const row = this.db.prepare('SELECT id, name, admin FROM users WHERE id = ?').get(id) as { id: number; name: string; admin: number } | undefined;
    return row ? { id: row.id, name: row.name, admin: row.admin === 1 } : null;
  }

  /** 這個權杖是誰的；過期或登出了是 null。 */
  who(token: string | undefined): User | null {
    if (!token) return null;
    const hash = digest(token);
    const row = this.db.prepare('SELECT user, seen FROM sessions WHERE hash = ?').get(hash) as { user: number; seen: number } | undefined;
    if (!row) return null;
    const now = this.now();
    if (row.seen < now - SESSION_DAYS * DAY) { this.leave(token); return null; }
    // 每次請求都寫資料庫太浪費，一天記一次就夠。
    if (row.seen < now - DAY) this.db.prepare('UPDATE sessions SET seen = ? WHERE hash = ?').run(now, hash);
    return this.user(row.user);
  }

  leave(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE hash = ?').run(digest(token));
  }
}

/** 猜代碼的人要等：同一個位址 10 分鐘內最多錯 10 次，全部加起來最多 200 次。 */
export class Throttle {
  private readonly wrong = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) { this.now = now; }

  private recent(key: string): number[] {
    const list = (this.wrong.get(key) ?? []).filter((at) => at > this.now() - 600_000);
    if (list.length) this.wrong.set(key, list); else this.wrong.delete(key);
    return list;
  }

  blocked(address: string): boolean { return this.recent(address).length >= 10 || this.recent('*').length >= 200; }

  miss(address: string): void {
    for (const key of [address, '*']) this.wrong.set(key, [...this.recent(key), this.now()]);
  }
}
