/**
 * KIỂM SỐ cho câu trả lời của Hermes (lớp phòng thủ cuối, chạy ở AI gateway trước khi trả lời người dùng).
 *
 * P1-5 — số theo THAM CHIẾU, không theo giá trị:
 * - Mỗi con số model được nhắc tới phải đi qua một mã chỉ tiêu ({{revenue}}, {{inventory_cost}}...)
 *   khai báo trong mcp.grounding.contracts (specs/mcp/hermes-tools.json). Mẫu trả lời không được
 *   tự gõ chữ số cho các nhãn này — gateway điền số theo mã.
 * - bindFacts(): điền vào mẫu theo mã, chỉ dùng fact đã kiểm (facts.ts + fact_numbers.ts).
 *   Mỗi ô giữ chỗ được thay bằng CẢ NHÃN LẪN GIÁ TRỊ ("doanh thu 128.450.000đ") để nhãn
 *   không thể bị gắn nhầm sang số khác; nếu mẫu đã viết sẵn đúng nhãn ngay trước ô giữ chỗ
 *   thì chỉ điền giá trị. Trả 'refused' khi hợp đồng thiếu mã, chưa có fact đã kiểm, mẫu còn
 *   số tự do, hoặc văn xuôi gán nhầm nhãn chỉ tiêu (label_mismatch).
 * - checkGrounded(): lớp dự phòng cuối — mọi con số trong câu trả lời cuối phải nằm trong
 *   tập số đã điền (hoặc trong câu hỏi). Không còn gom mọi số từ JSON công cụ.
 *
 * Đây là kiểm tra heuristic, KHÔNG thay thế nguyên tắc "model không tự tính" (xem docs/07-hermes-ai.md).
 */
import { readFileSync } from 'node:fs';
import { factNumberBase, formatFactNumber, readFactNumber, type FactNumber, type FactNumberBase } from './fact_numbers.ts';
import type { FactResolution } from './facts.ts';

const UNIT: Record<string, number> = {
  nghìn: 1e3, ngàn: 1e3, k: 1e3, triệu: 1e6, tr: 1e6, tỷ: 1e9, tỉ: 1e9,
};

const NUM_RE = /(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)(\s*(?:%|phần trăm|nghìn|ngàn|triệu|tỷ|tỉ|tr(?![a-zà-ỹ])|k(?![a-zà-ỹ])))?/giu;
const DATE_WORDS = /(?:^|[\s(,;])(tháng|ngày|năm|tuần|quý|lúc|giờ|top|thứ|mã|quầy|ca)\s*$/iu;

export interface Mention {
  raw: string;
  value: number;
  tolerance: number;
  isPercent: boolean;
}

function parseToken(tok: string): { value: number; decimals: number } {
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(tok)) {
    const [int, dec] = tok.split(',');
    const v = Number(int.replace(/\./g, '') + (dec ? `.${dec}` : ''));
    return { value: v, decimals: dec ? dec.length : 0 };
  }
  const norm = tok.replace(',', '.');
  const dec = norm.includes('.') ? norm.split('.')[1].length : 0;
  return { value: Number(norm), decimals: dec };
}

/** Trích các con số "có nghĩa" trong văn bản tiếng Việt, bỏ qua ngày tháng, giờ, số chứng từ. */
export function extractMentions(text: string): Mention[] {
  const out: Mention[] = [];
  for (const m of text.matchAll(NUM_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const before = text.slice(Math.max(0, start - 12), start);
    const prevCh = text[start - 1] ?? ' ';
    const nextCh = text[start + m[1].length] ?? ' ';
    if (/[\p{L}\-/:_#]/u.test(prevCh)) continue; // HD-Q1-261110-0042, Q1, 10/11
    if (/[/:\-]/.test(nextCh) && /\d/.test(text[start + m[1].length + 1] ?? '')) continue; // 10/11/2026, 15:30
    if (!m[2] && /[\p{L}]/u.test(nextCh) && nextCh !== 'đ') continue; // tên/quy cách hàng: 1L, 500g, ST25
    if (DATE_WORDS.test(before)) continue;
    const { value, decimals } = parseToken(m[1]);
    const unitRaw = (m[2] ?? '').trim().toLowerCase();
    const isPercent = unitRaw === '%' || unitRaw === 'phần trăm';
    const mult = isPercent ? 1 : (UNIT[unitRaw] ?? 1);
    out.push({
      raw: text.slice(start, end).trim(),
      value: Math.round(value * mult * 1000) / 1000,
      tolerance: 0.5 * Math.pow(10, -decimals) * mult,
      isPercent,
    });
  }
  return out;
}

// ---------------------------------------------------------------------
// Hợp đồng mã chỉ tiêu (mcp.grounding.contracts) + điền số theo mã
// ---------------------------------------------------------------------

export interface GroundingContract {
  code: string;
  label: string;
  unit?: string;
}

const TOOLS_SPEC = new URL('../../specs/mcp/hermes-tools.json', import.meta.url);

/** Hợp đồng mã chỉ tiêu từ specs/mcp/hermes-tools.json -> grounding.contracts. */
export function groundingContracts(): GroundingContract[] {
  try {
    const doc = JSON.parse(readFileSync(TOOLS_SPEC, 'utf8')) as { grounding?: { contracts?: GroundingContract[] } };
    return Array.isArray(doc?.grounding?.contracts) ? doc.grounding.contracts : [];
  } catch {
    return [];
  }
}

/** Mã có nằm trong hợp đồng grounding.contracts không. */
export function requireFactCode(code: string, contract: GroundingContract[]): boolean {
  return contract.some((c) => c.code === code);
}

const PLACEHOLDER_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Chuẩn hóa để so nhãn: thường hóa, bỏ dấu tiếng Việt (đ/ư/ơ không phân rã NFD), gộp khoảng trắng. */
function normVi(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/ư/g, 'u')
    .replace(/ơ/g, 'o')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Nhãn hợp đồng nằm NGAY trước một ô giữ chỗ — tức phần văn xuôi cuối `before`
 * (đã xóa các ô giữ chỗ khác, chỉ cho phép khoảng trắng/dấu ':' ngăn cách).
 * Trả nhãn khớp dài nhất; null nếu không có.
 */
function adjacentContractLabel(
  before: string,
  contract: GroundingContract[],
): { code: string; label: string } | null {
  const tail = normVi(before.replace(/[\s:]*$/, ''));
  if (!tail) return null;
  let best: { code: string; label: string; len: number } | null = null;
  for (const c of contract) {
    if (!c.label) continue;
    const lab = normVi(c.label);
    if (!lab || !tail.endsWith(lab)) continue;
    const at = tail.length - lab.length;
    if (at > 0 && /[a-z0-9]/.test(tail[at - 1])) continue; // "xdoanh thu" không phải nhãn
    if (!best || lab.length > best.len) best = { code: c.code, label: c.label, len: lab.length };
  }
  return best;
}

/** Nhãn đã chứa sẵn đơn vị chưa ("số đơn" + "đơn") — tránh lặp "số đơn 1.832 đơn". */
function labelEndsWithUnit(label: string, unit: string): boolean {
  const nl = normVi(label);
  const nu = normVi(unit);
  return nl === nu || nl.endsWith(` ${nu}`);
}

export type BindResult =
  | { status: 'grounded'; answer: string; numbers: number[] }
  | { status: 'refused'; reasons: string[] };

/**
 * Điền vào mẫu trả lời theo mã chỉ tiêu — mỗi ô giữ chỗ thành "nhãn giá trị"
 * (vd "doanh thu 128.450.000đ", "tiền hoàn 1.254.000đ", "biên lãi gộp 18%").
 * Nhãn lấy từ hợp đồng grounding.contracts (fallback: FactNumber.label).
 * Trả 'refused' khi: mã không có trong hợp đồng (contract_missing_code),
 * chưa có fact đã kiểm cho mã đó (fact_missing), mẫu còn số tự do
 * (free_number — chỉ cho phép số nhắc lại từ câu hỏi; ngày tháng/số chứng từ
 * đã được extractMentions lọc), hoặc văn xuôi gán nhầm nhãn chỉ tiêu
 * (label_mismatch — an toàn hơn là để model tự sửa).
 */
export function bindFacts(
  template: string,
  facts: FactResolution[],
  contract: GroundingContract[],
  question = '',
): BindResult {
  const reasons: string[] = [];
  const base: FactNumberBase = factNumberBase(facts);
  const matches = [...template.matchAll(PLACEHOLDER_RE)];
  const codes = [...new Set(matches.map((m) => m[1]))];
  const bound = new Map<string, FactNumber>();
  for (const code of codes) {
    if (!requireFactCode(code, contract)) {
      reasons.push(`contract_missing_code:${code}`);
      continue;
    }
    const n = readFactNumber(base, code);
    if (!n) {
      reasons.push(`fact_missing:${code}`);
      continue;
    }
    bound.set(code, n);
  }
  // Ô giữ chỗ đã có nhãn đúng ngay trước ("Doanh thu {{revenue}}") chỉ điền giá trị;
  // văn xuôi gán nhãn của chỉ tiêu KHÁC ("Doanh thu {{refunds}}") => label_mismatch.
  const valueOnly = new Set<number>();
  const mismatched = new Set<string>();
  for (const m of matches) {
    const idx = m.index ?? 0;
    const before = template.slice(0, idx).replace(PLACEHOLDER_RE, ' ');
    const adj = adjacentContractLabel(before, contract);
    if (!adj) continue;
    if (adj.code === m[1]) valueOnly.add(idx);
    else mismatched.add(m[1]);
  }
  for (const code of mismatched) reasons.push(`label_mismatch:${code}`);
  const questionNums = extractMentions(question).map((m) => m.value);
  const stripped = template.replace(PLACEHOLDER_RE, ' ');
  for (const m of extractMentions(stripped)) {
    const allowed = questionNums.some((q) => Math.abs(Math.abs(q) - m.value) <= m.tolerance + 1e-9);
    if (!allowed) reasons.push(`free_number:${m.raw}`);
  }
  if (reasons.length > 0) return { status: 'refused', reasons };
  const answer = template.replace(PLACEHOLDER_RE, (_all: string, code: string, offset: number) => {
    const n = bound.get(code)!;
    const label = contract.find((c) => c.code === code)?.label ?? n.label;
    const unit = n.unit ?? '';
    const dropUnit = unit !== '' && unit !== '%' && labelEndsWithUnit(label, unit);
    const v = formatFactNumber(dropUnit ? { ...n, unit: undefined } : n);
    return valueOnly.has(offset) ? v : `${label} ${v}`;
  });
  return { status: 'grounded', answer, numbers: [...bound.values()].map((n) => n.value) };
}

/**
 * Lớp dự phòng cuối: mọi con số trong câu trả lời cuối phải xuất hiện trong tập số
 * được cho (`allowedNumbers` — thường là `numbers` từ bindFacts) hoặc trong câu hỏi.
 * Tập số được cho do caller dựng từ fact đã kiểm — hàm này không quét JSON thô.
 */
export function checkGrounded(
  answer: string,
  allowedNumbers: Iterable<number>,
  question = '',
): { ok: boolean; ungrounded: string[] } {
  const nums = [...allowedNumbers];
  extractMentions(question).forEach((m) => nums.push(m.value));
  const ungrounded: string[] = [];
  for (const m of extractMentions(answer)) {
    const candidates = m.isPercent ? nums.flatMap((n) => [n, n * 100]) : nums;
    const ok = candidates.some((n) => Math.abs(Math.abs(n) - m.value) <= m.tolerance + 1e-9);
    if (!ok) ungrounded.push(m.raw);
  }
  return { ok: ungrounded.length === 0, ungrounded };
}
