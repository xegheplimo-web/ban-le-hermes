import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const POS_SCHEMA = new URL('../../specs/db/pos-sqlite.sql', import.meta.url);

export type Db = DatabaseSync;
export type Row = Record<string, any>;

/**
 * Mở CSDL quầy với các PRAGMA bắt buộc.
 * synchronous=FULL + WAL: COMMIT chỉ trả về khi dữ liệu đã fsync xuống đĩa,
 * nên "đã báo lưu thành công" = "không mất khi mất điện".
 */
export function openPosDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(readFileSync(POS_SCHEMA, 'utf8'));
  return db;
}

export function openDbWithSchema(path: string, schemaSql: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schemaSql);
  return db;
}

/** Giao dịch ghi: BEGIN IMMEDIATE để giữ khóa ghi ngay từ đầu; lỗi bất kỳ => ROLLBACK toàn bộ. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* đã rollback */
    }
    throw e;
  }
}

export function one(db: Db, sql: string, ...params: any[]): Row | undefined {
  return db.prepare(sql).get(...params) as Row | undefined;
}

export function all(db: Db, sql: string, ...params: any[]): Row[] {
  return db.prepare(sql).all(...params) as Row[];
}

export function run(db: Db, sql: string, ...params: any[]) {
  return db.prepare(sql).run(...params);
}
