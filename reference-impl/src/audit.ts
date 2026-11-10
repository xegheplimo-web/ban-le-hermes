import type { Db } from './db.ts';
import { one, all, run } from './db.ts';
import { canonicalJson, sha256 } from './util.ts';

export interface AuditEntry {
  userId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  details?: unknown;
}

function chainHash(prev: string, at: string, e: { userId: string; action: string; entity: string; entityId: string; details: string }) {
  return sha256([prev, at, e.userId, e.action, e.entity, e.entityId, e.details].join('|'));
}

/** Ghi nhật ký có chuỗi băm. Gọi BÊN TRONG giao dịch nghiệp vụ để nhật ký và chứng từ cùng thành công hoặc cùng hủy. */
export function appendAudit(db: Db, at: string, e: AuditEntry): void {
  const prev = (one(db, 'SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1')?.hash as string) ?? 'GENESIS';
  const rec = {
    userId: e.userId ?? '',
    action: e.action,
    entity: e.entity,
    entityId: e.entityId ?? '',
    details: canonicalJson(e.details ?? {}),
  };
  const hash = chainHash(prev, at, rec);
  run(
    db,
    `INSERT INTO audit_log (at, user_id, action, entity, entity_id, details, prev_hash, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    at, e.userId ?? null, e.action, e.entity, e.entityId ?? null, rec.details, prev, hash,
  );
}

/** Kiểm tra toàn bộ chuỗi. Trả về seq đầu tiên bị sửa/xóa nếu có. */
export function verifyAuditChain(db: Db): { ok: boolean; brokenAtSeq?: number } {
  let prev = 'GENESIS';
  for (const r of all(db, 'SELECT * FROM audit_log ORDER BY seq')) {
    const expect = chainHash(prev, r.at, {
      userId: r.user_id ?? '',
      action: r.action,
      entity: r.entity,
      entityId: r.entity_id ?? '',
      details: r.details,
    });
    if (r.prev_hash !== prev || r.hash !== expect) return { ok: false, brokenAtSeq: r.seq };
    prev = r.hash;
  }
  return { ok: true };
}
