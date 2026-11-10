/**
 * KIỂM SỐ cho câu trả lời của Hermes (lớp phòng thủ cuối, chạy ở AI gateway trước khi trả lời người dùng).
 *
 * Quy tắc: mọi con số tiền/số lượng/tỷ lệ trong câu trả lời phải xuất hiện trong kết quả công cụ
 * (hoặc trong câu hỏi), cho phép làm tròn đúng theo cách viết (vd "1,3 triệu" khớp 1.254.000).
 * Không khớp => gateway yêu cầu model trả lời lại một lần; vẫn sai => trả bảng số liệu gốc kèm cảnh báo.
 *
 * Đây là kiểm tra heuristic, KHÔNG thay thế nguyên tắc "model không tự tính" (xem docs/07-hermes-ai.md).
 */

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

function collectNumbers(v: unknown, acc: number[]): void {
  if (typeof v === 'number' && Number.isFinite(v)) acc.push(v);
  else if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) acc.push(Number(v));
  else if (Array.isArray(v)) {
    acc.push(v.length);
    v.forEach((x) => collectNumbers(x, acc));
  } else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectNumbers(x, acc));
}

export function checkGrounded(answer: string, toolOutputs: unknown[], question = ''): { ok: boolean; ungrounded: string[] } {
  const nums: number[] = [];
  toolOutputs.forEach((o) => collectNumbers(o, nums));
  extractMentions(question).forEach((m) => nums.push(m.value));
  const ungrounded: string[] = [];
  for (const m of extractMentions(answer)) {
    const candidates = m.isPercent ? nums.flatMap((n) => [n, n * 100]) : nums;
    const ok = candidates.some((n) => Math.abs(Math.abs(n) - m.value) <= m.tolerance + 1e-9);
    if (!ok) ungrounded.push(m.raw);
  }
  return { ok: ungrounded.length === 0, ungrounded };
}
