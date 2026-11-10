import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkGrounded, extractMentions } from '../src/grounding.ts';

const tool = {
  period: { from: '2026-10-01', to: '2026-10-31', label: 'tháng 10/2026' },
  revenue: 128_450_000,
  refunds: 1_254_000,
  gross_profit: 23_118_500,
  gross_margin_pct: 18.0,
  compare: { revenue_prev: 119_200_000, revenue_change_pct: 7.76 },
  top: [{ name: 'Sữa tươi 1L', qty: 412 }, { name: 'Bánh mì gối', qty: 305 }, { name: 'Gạo ST25', qty: 198.5 }],
  sources: ['HD-Q1-261031-0142'],
};

test('đọc đúng cách viết số tiếng Việt', () => {
  const m = extractMentions('Doanh thu 128.450.000đ, hoàn 1,25 triệu, tăng 7,8% so với 119,2 triệu; 3 mặt hàng');
  assert.deepEqual(m.map((x) => x.value), [128_450_000, 1_250_000, 7.8, 119_200_000, 3]);
  assert.deepEqual(m.map((x) => x.isPercent), [false, false, true, false, false]);
});

test('bỏ qua ngày tháng, giờ, số chứng từ', () => {
  const m = extractMentions('Tháng 10/2026 lúc 15:30, đơn HD-Q1-261031-0142 ngày 31');
  assert.equal(m.length, 0);
});

test('câu trả lời dùng đúng số từ công cụ (kể cả làm tròn hợp lệ) thì qua', () => {
  const ans = 'Tháng 10/2026 doanh thu 128.450.000đ (khoảng 128,5 triệu), tăng 7,8% so với tháng trước (119,2 triệu). '
    + 'Lãi gộp 23,1 triệu, biên 18%. Bán chạy nhất: Sữa tươi 1L (412), Bánh mì gối (305), Gạo ST25 (198,5 kg) — 3 mặt hàng. Tiền hoàn 1.254.000đ.';
  const r = checkGrounded(ans, [tool]);
  assert.deepEqual(r.ungrounded, []);
  assert.ok(r.ok);
});

test('số tự bịa hoặc tự tính nhẩm sai bị chặn', () => {
  const r = checkGrounded('Doanh thu 130.000.000đ, lãi gộp 25 triệu, tăng 9%.', [tool]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.ungrounded, ['130.000.000', '25 triệu', '9%']);
});

test('làm tròn sai độ chính xác bị chặn: 1,3 triệu khớp 1.254.000 nhưng 1,26 triệu thì không', () => {
  assert.ok(checkGrounded('Hoàn 1,3 triệu', [tool]).ok);
  assert.equal(checkGrounded('Hoàn 1,26 triệu', [tool]).ok, false);
});

test('số có trong câu hỏi được phép nhắc lại', () => {
  assert.ok(checkGrounded('Đây là 5 mặt hàng tồn nhiều nhất', [{ items: [1, 2, 3, 4, 5] }], 'cho tôi 5 món tồn nhiều nhất').ok);
});
