/**
 * DANH MỤC CHỈ TIÊU cho Hermes (P1-5): mỗi con số model được phép đưa vào câu trả lời
 * phải truy về một mã (code). Nhãn tiếng Việt -> mã qua catalog.fact_labels trên đám mây;
 * bản sao cục bộ là bảng fact_catalog trong pos-sqlite.sql (nhận về qua pull cùng danh mục).
 *
 * - factCode(): đối chiếu nhãn với fact_catalog. Không nhãn / nhãn lạ => 'unverified'
 *   (fact đó không được trích theo mã vào mẫu trả lời).
 * - publishFactCatalog(): cổng xuất bản — chỉ ghi khi mọi mã bắt buộc đã có nhãn
 *   (miss = không xuất bản, không ghi một phần).
 * - factCatalogGaps(): liệt kê mã còn thiếu nhãn.
 */
import { all, one, run, tx, type Db } from './db.ts';

export interface FactInput {
  name?: string; // tên trường trong kết quả công cụ, vd 'revenue'
  label?: string; // nhãn tiếng Việt theo catalog.fact_labels, vd 'doanh thu'
  value: number;
  unit?: string; // 'đ', 'đơn', '%', 'kg'...
}

export interface FactCatalogEntry {
  code: string;
  label: string;
  unit?: string;
}

export type FactResolution =
  | { status: 'verified'; code: string; label: string; name?: string; value: number; unit?: string }
  | {
      status: 'unverified';
      code: null;
      label?: string;
      name?: string;
      value: number;
      unit?: string;
      reason: 'no_label' | 'label_not_in_catalog';
    };

/** Nhãn -> mã qua fact_catalog (label UNIQUE). Tra SQL, không quét số tự do bằng JS. */
export function factCode(db: Db, fact: FactInput): FactResolution {
  const label = fact.label?.trim();
  if (!label) {
    return { status: 'unverified', code: null, label: fact.label, name: fact.name, value: fact.value, unit: fact.unit, reason: 'no_label' };
  }
  const row = one(db, 'SELECT code, label, unit FROM fact_catalog WHERE label = ?', label);
  if (!row) {
    return { status: 'unverified', code: null, label, name: fact.name, value: fact.value, unit: fact.unit, reason: 'label_not_in_catalog' };
  }
  return { status: 'verified', code: row.code, label: row.label, name: fact.name, value: fact.value, unit: fact.unit ?? row.unit };
}

/** Các mã trong `codes` chưa có nhãn trong fact_catalog. */
export function factCatalogGaps(db: Db, codes: string[]): string[] {
  if (codes.length === 0) return [];
  const rows = all(db, `SELECT code FROM fact_catalog WHERE code IN (${codes.map(() => '?').join(',')})`, ...codes);
  const have = new Set(rows.map((r) => r.code as string));
  return codes.filter((c) => !have.has(c));
}

/**
 * Cổng xuất bản danh mục: chỉ ghi khi sau khi nhập, mọi mã trong `requiredCodes`
 * đã có nhãn. Còn thiếu => trả `missing` và KHÔNG ghi gì (miss = không xuất bản).
 */
export function publishFactCatalog(
  db: Db,
  rows: FactCatalogEntry[],
  requiredCodes: string[] = [],
): { ok: boolean; missing: string[] } {
  const covered = new Set(all(db, 'SELECT code FROM fact_catalog').map((r) => r.code as string));
  for (const r of rows) covered.add(r.code);
  const missing = requiredCodes.filter((c) => !covered.has(c));
  if (missing.length > 0) return { ok: false, missing };
  tx(db, () => {
    for (const r of rows) {
      run(
        db,
        `INSERT INTO fact_catalog (code, label, unit, version) VALUES (?, ?, ?, 1)
         ON CONFLICT(code) DO UPDATE SET label = excluded.label, unit = excluded.unit, version = fact_catalog.version + 1`,
        r.code,
        r.label,
        r.unit ?? 'đ',
      );
    }
  });
  return { ok: true, missing: [] };
}
