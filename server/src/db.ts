/**
 * SQLite：帳號、登入、存檔、朋友丟出來的關卡。
 * 只存代碼和登入權杖的雜湊，資料庫外流也不能拿來登入。
 */
import { createHash, randomInt } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    admin INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL
  );
  -- invite：朋友第一次來；device：自己多登入一台裝置。都只能用一次。
  CREATE TABLE codes (
    hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('invite', 'device')),
    user INTEGER REFERENCES users(id) ON DELETE CASCADE,
    admin INTEGER NOT NULL DEFAULT 0,
    expires INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    hash TEXT PRIMARY KEY,
    user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created INTEGER NOT NULL,
    seen INTEGER NOT NULL
  );
  -- 同一格的每一份都留著，at 最新的那一份就是現在的進度。
  CREATE TABLE saves (
    id INTEGER PRIMARY KEY,
    user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BLOB NOT NULL
  );
  CREATE INDEX saves_latest ON saves (user, key, at DESC, id DESC);
  CREATE TABLE moments (
    id TEXT PRIMARY KEY,
    user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    file TEXT NOT NULL,
    core TEXT NOT NULL,
    parent TEXT,
    picture TEXT NOT NULL,
    created INTEGER NOT NULL,
    data BLOB NOT NULL
  );
  CREATE INDEX moments_recent ON moments (created DESC);
`;

export type Database = DatabaseSync;

export function openDatabase(file: string): Database {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (version === 0) db.exec(`BEGIN; ${SCHEMA} PRAGMA user_version = 1; COMMIT;`);
  return db;
}

/** 全部成功才算數。 */
export function transaction<T>(db: Database, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 沒有 0、1、I、L、O：抄在紙上或唸給別人聽都不會弄錯。 */
const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const newCode = (length: number): string => Array.from({ length }, () => LETTERS[randomInt(LETTERS.length)]).join('');
export const cleanCode = (text: string): string => text.toUpperCase().replace(/[^0-9A-Z]/g, '');
export const digest = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
