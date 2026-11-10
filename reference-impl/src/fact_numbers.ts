/**
 * CỔNG ĐIỀN SỐ (P1-5): chỉ số đã gắn mã (fact verified qua factCode) mới được đọc
 * theo code để điền vào mẫu trả lời. Không quét số tự do trong JSON kết quả công cụ —
 * số không có mã thì không tồn tại đối với mẫu.
 */
import type { FactResolution } from './facts.ts';

export interface FactNumber {
  code: string;
  label: string;
  value: number;
  unit?: string;
}

/** "Cơ sở" số theo mã của một câu hỏi: Map<code, FactNumber>, chỉ chứa fact verified. */
export type FactNumberBase = Map<string, FactNumber>;

/** Dựng cơ sở số từ các fact đã qua factCode; fact unverified bị loại. */
export function factNumberBase(facts: FactResolution[]): FactNumberBase {
  const base: FactNumberBase = new Map();
  for (const f of facts) {
    if (f.status !== 'verified') continue;
    base.set(f.code, { code: f.code, label: f.label, value: f.value, unit: f.unit });
  }
  return base;
}

/** Đọc số theo code từ cơ sở; undefined nếu mã chưa có số đã kiểm. */
export function readFactNumber(base: FactNumberBase, code: string): FactNumber | undefined {
  return base.get(code);
}

function groupThousands(intPart: string): string {
  const neg = intPart.startsWith('-');
  const digits = neg ? intPart.slice(1) : intPart;
  return (neg ? '-' : '') + digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Định dạng số kiểu tiếng Việt để điền vào mẫu: 89.100.000đ · 1.832 đơn · 18% · 198,5 kg. */
export function formatFactNumber(n: FactNumber): string {
  const v = n.value;
  const unit = n.unit ?? '';
  if (unit === '%') {
    const s = Number.isInteger(v) ? String(v) : String(v).replace('.', ',');
    return `${s}%`;
  }
  let s: string;
  if (Number.isInteger(v)) {
    s = groupThousands(String(v));
  } else {
    const [i, d] = String(v).split('.');
    s = `${groupThousands(i)}${d ? `,${d}` : ''}`;
  }
  if (unit === 'đ') return `${s}đ`;
  return unit ? `${s} ${unit}` : s;
}
