#!/usr/bin/env node
/**
 * export-fixtures.mjs — xuất fixture JSON từ reference-impl làm "thước đo" cho bản Dart.
 *
 * Chạy:  node tools/export-fixtures.mjs        (ghi specs/fixtures/<nhóm>.json)
 *        node tools/export-fixtures.mjs --check (ghi rồi chạy lại verify logic, không ghi file)
 *
 * Mỗi ca trong catalog:
 *   { id, title, verified_by: 'hand' | 'impl', given, when, then? , after?, checks? }
 *   - hand: `then` viết tay (giá trị kỳ vọng do người tính từ quy tắc nghiệp vụ).
 *   - impl: không có `then`; script chạy kịch bản qua fixtures-engine rồi CHÉP kết quả
 *           thật vào `then` (kèm checks[] đánh giá tại thời điểm đó).
 *
 * Fixture là JSON thuần: mọi tham chiếu động đi qua "$users.x" / "$products.x" /
 * "$pins.x" / "$<bí-danh-bắt-bằng-as>" — không UUID/Date.now nào được ghi cứng.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runStep, runAfter, matchThen, captureThen } from './fixtures-engine.mjs';
import { assertStockLedgerSum } from '../reference-impl/test/helpers.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'specs', 'fixtures');

// ---------------------------------------------------------------- helpers

const U = (k) => `$users.${k}`;
const P = (k) => `$products.${k}`;
const PIN = (k) => `$pins.${k}`;
const MGR = { userId: U('manager'), pin: PIN('manager') };
const CASHIER2_APPROVER = { userId: U('cashier2'), pin: PIN('cashier2') };

const openShift = (cashier, openingCash, extra = {}) => ({
  op: 'openShift', args: { cashierId: U(cashier), openingCash }, ...extra,
});
const cash = (amount, tendered = amount) => [{ method: 'cash', amount, tendered }];
const qr = (amount, intent) => [{ method: 'transfer_qr', amount, intentId: intent }];
const L = (product, qtyMilli, extra = {}) => ({ productId: P(product), qtyMilli, ...extra });
const LO = (productRef, qtyMilli, extra = {}) => ({ productId: productRef, qtyMilli, ...extra }); // productRef đã là "$..."

const saleArgs = (txn, cashier, lines, payments, extra = {}) => ({
  clientTxnId: txn, cashierId: U(cashier), lines, payments, ...extra,
});
const commit = (txn, cashier, lines, payments, opts = {}) => ({
  op: 'commitSale',
  args: saleArgs(txn, cashier, lines, payments, opts.cmd ?? {}),
  ...(opts.on ? { on: opts.on } : {}),
  ...(opts.as ? { as: opts.as } : {}),
  ...(opts.expectError ? { expectError: opts.expectError } : {}),
  ...(opts.failAt ? { failAt: opts.failAt } : {}),
});
const ret = (txn, orderRef, user, lines, reason, opts = {}) => ({
  op: 'createReturn',
  args: {
    clientTxnId: txn, orderId: orderRef, userId: U(user),
    ...(opts.approver === null ? {} : { approver: opts.approver ?? MGR }),
    lines, reason, ...(opts.refundMethod ? { refundMethod: opts.refundMethod } : {}),
  },
  ...(opts.as ? { as: opts.as } : {}),
  ...(opts.expectError ? { expectError: opts.expectError } : {}),
});
const voidOrder = (orderRef, user, reason, opts = {}) => ({
  op: 'voidOrder',
  args: { orderId: orderRef, userId: U(user), reason, ...(opts.approver ? { approver: opts.approver } : {}) },
  ...(opts.as ? { as: opts.as } : {}),
  ...(opts.expectError ? { expectError: opts.expectError } : {}),
});
const sync = (pos, extra = {}) => ({ op: 'sync', args: { ...(pos ? { pos } : {}), ...extra } });
const advance = (ms) => ({ op: 'advanceClock', args: { ms } });
const line1 = (orderRef, as = 'line') => ({
  op: 'sql', as,
  args: {
    db: 'pos', first: true,
    sql: 'SELECT id, qty_milli, net_amount FROM order_lines WHERE order_id = ? ORDER BY line_no LIMIT 1',
    params: [orderRef],
  },
});

// ------------------------------------------------------------- case shape
// hand: { id, title, verified_by:'hand', given, when, then:{ok,code?,result?,checks?,after?} }
// impl: { id, title, verified_by:'impl', given, when, after?, checks:[spec không expect] }

const GROUPS = {};

// ===================================================================== SALE
GROUPS.sale = {
  source: 'reference-impl/test/sale.test.ts',
  cases: [
    {
      id: 'sale-001', title: 'bán 3 món (1 món cân, 1 món không quản lý tồn): chứng từ, tiền thối, sổ kho, outbox, in bill',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 500_000)] },
      when: commit('txn-sale-001', 'cashier',
        [L('milk', 2000), L('rice', 1250), L('bag', 1000)],
        cash(110_000, 200_000), { as: 'sale' }),
      then: {
        ok: true,
        result: { docNo: 'HD-Q1-261110-0001', total: 110_000, changeDue: 90_000, duplicate: false },
        checks: [
          { op: 'posStock', product: P('milk'), expect: 18_000 },
          { op: 'posStock', product: P('rice'), expect: 48_750 },
          { op: 'posStock', product: P('bag'), expect: 0 },
          { op: 'count', db: 'pos', table: 'orders', expect: 1 },
          { op: 'count', db: 'pos', table: 'order_lines', expect: 3 },
          { op: 'count', db: 'pos', table: 'payments', expect: 1 },
          { op: 'count', db: 'pos', table: 'stock_movements', expect: 2 },
          { op: 'count', db: 'pos', table: 'outbox', where: { event_type: 'order.completed' }, expect: 1 },
          { op: 'count', db: 'pos', table: 'print_jobs', expect: 1 },
          { op: 'auditChain', expect: { ok: true } },
        ],
      },
    },
    {
      id: 'sale-002', title: 'chống trùng: gửi lại cùng lệnh trả về đơn cũ, không tạo đơn thứ hai',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-dup-1', 'cashier', [L('milk', 1000)], cash(32_000), { as: 's1' }),
      ] },
      when: commit('txn-dup-1', 'cashier', [L('milk', 1000)], cash(32_000)),
      then: {
        ok: true,
        result: { orderId: '$s1.orderId', docNo: '$s1.docNo', total: 32_000, changeDue: 0, duplicate: true },
        checks: [
          { op: 'count', db: 'pos', table: 'orders', expect: 1 },
          { op: 'posStock', product: P('milk'), expect: 19_000 },
        ],
      },
    },
    {
      id: 'sale-003', title: 'cùng clientTxnId nhưng nội dung khác -> IDEMPOTENCY_CONFLICT',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-tamper', 'cashier', [L('milk', 1000)], cash(32_000), { as: 's1' }),
      ] },
      when: commit('txn-tamper', 'cashier', [L('milk', 2000)], cash(64_000)),
      then: {
        ok: false, code: 'IDEMPOTENCY_CONFLICT',
        checks: [{ op: 'count', db: 'pos', table: 'orders', expect: 1 }],
      },
    },
    ...['after_outbox', 'after_order', 'after_lines', 'after_payments', 'after_movements'].map((fp, i) => ({
      id: `sale-00${4 + i}`, title: `nguyên tử: lỗi giữa chừng (${fp}) không để lại dấu vết`,
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-fail', 'cashier', [L('milk', 1000)], cash(32_000), { failAt: fp }),
      then: {
        ok: false, code: 'INJECTED_FAILURE',
        checks: [
          { op: 'count', db: 'pos', table: 'orders', expect: 0 },
          { op: 'count', db: 'pos', table: 'order_lines', expect: 0 },
          { op: 'count', db: 'pos', table: 'payments', expect: 0 },
          { op: 'count', db: 'pos', table: 'stock_movements', expect: 0 },
          { op: 'count', db: 'pos', table: 'outbox', expect: 1 }, // chỉ còn shift.opened
          { op: 'count', db: 'pos', table: 'audit_log', expect: 1 },
          { op: 'posStock', product: P('milk'), expect: 20_000 },
        ],
      },
    })),
    {
      id: 'sale-009', title: 'thử lại cùng mã sau lỗi giữa chừng: thành công, số chứng từ không nhảy',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-retry', 'cashier', [L('milk', 1000)], cash(32_000), { failAt: 'after_movements', expectError: 'INJECTED_FAILURE' }),
      ] },
      when: commit('txn-retry', 'cashier', [L('milk', 1000)], cash(32_000)),
      then: {
        ok: true,
        result: { docNo: 'HD-Q1-261110-0001', total: 32_000, changeDue: 0, duplicate: false },
        checks: [
          { op: 'count', db: 'pos', table: 'orders', expect: 1 },
          { op: 'posStock', product: P('milk'), expect: 19_000 },
        ],
      },
    },
    {
      id: 'sale-010', title: 'đóng/mở lại ứng dụng: đơn đã báo thành công còn nguyên, chờ đồng bộ; từ chối CSDL của máy khác',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-persist', 'cashier', [L('bread', 3000)], cash(55_500), { as: 's' }),
      ] },
      when: { op: 'reopen' },
      then: {
        ok: true,
        checks: [
          { op: 'sql', db: 'pos', sql: 'SELECT doc_no FROM orders WHERE id = ?', params: ['$s.orderId'], first: true, expect: { doc_no: '$s.docNo' } },
          { op: 'count', db: 'pos', table: 'outbox', where: { event_type: 'order.completed' }, expect: 1 },
          { op: 'posOpenError', pos: 'pos', deviceId: 'dev-X', prefix: 'Q9', expect: 'DEVICE_MISMATCH' },
        ],
      },
    },
    {
      id: 'sale-011', title: 'bất biến: UPDATE/DELETE trên chứng từ, dòng, thanh toán, sổ kho, nhật ký, outbox đều bị CSDL chặn',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-immut', 'cashier', [L('milk', 1000)], cash(32_000), { as: 's' }),
      ] },
      when: {
        op: 'execSqlBatch',
        args: {
          db: 'pos',
          sqls: [
            { sql: "UPDATE orders SET total = 1 WHERE id = '$s.orderId'", expectError: 'IMMUTABLE' },
            { sql: "DELETE FROM orders WHERE id = '$s.orderId'", expectError: 'IMMUTABLE' },
            { sql: 'UPDATE order_lines SET qty_milli = 1', expectError: 'IMMUTABLE' },
            { sql: 'DELETE FROM payments', expectError: 'IMMUTABLE' },
            { sql: 'UPDATE stock_movements SET qty_delta_milli = 5', expectError: 'IMMUTABLE' },
            { sql: 'DELETE FROM audit_log', expectError: 'IMMUTABLE' },
            { sql: "UPDATE outbox SET payload = '{}'", expectError: 'IMMUTABLE' },
          ],
        },
      },
      then: { ok: true, result: { total: 7, passed: 7 } },
    },
    {
      id: 'sale-012', title: 'giảm giá trong hạn mức: phân bổ khớp từng đồng (Σalloc=3000, Σnet=59488)',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-disc-ok', 'cashier',
        [L('milk', 1000), L('bread', 1000), L('rice', 333)],
        cash(59_488, 60_000),
        { cmd: { orderDiscount: 3_000 }, as: 's' }),
      then: {
        ok: true,
        result: { docNo: 'HD-Q1-261110-0001', total: 59_488, changeDue: 512, duplicate: false },
        checks: [
          { op: 'sql', db: 'pos', sql: 'SELECT COALESCE(SUM(order_discount_alloc),0) AS s FROM order_lines', scalar: true, expect: 3_000 },
          { op: 'sql', db: 'pos', sql: 'SELECT COALESCE(SUM(net_amount),0) AS s FROM order_lines', scalar: true, expect: 59_488 },
        ],
      },
    },
    {
      id: 'sale-013', title: 'giảm giá vượt hạn mức không người duyệt -> PERMISSION_REQUIRED',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-disc-big', 'cashier',
        [L('milk', 1000), L('bread', 1000), L('rice', 333)],
        cash(52_488),
        { cmd: { orderDiscount: 10_000 } }),
      then: { ok: false, code: 'PERMISSION_REQUIRED' },
    },
    {
      id: 'sale-014', title: 'giảm giá vượt hạn mức, người duyệt là thu ngân khác -> PERMISSION_DENIED',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-disc-deny', 'cashier',
        [L('milk', 1000), L('bread', 1000), L('rice', 333)],
        cash(52_488),
        { cmd: { orderDiscount: 10_000, approver: CASHIER2_APPROVER } }),
      then: { ok: false, code: 'PERMISSION_DENIED' },
    },
    {
      id: 'sale-015', title: 'giảm giá vượt hạn mức, PIN quản lý sai -> PIN_INVALID',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-disc-pin', 'cashier',
        [L('milk', 1000), L('bread', 1000), L('rice', 333)],
        cash(52_488),
        { cmd: { orderDiscount: 10_000, approver: { userId: U('manager'), pin: '0000' } } }),
      then: { ok: false, code: 'PIN_INVALID' },
    },
    {
      id: 'sale-016', title: 'giảm giá vượt hạn mức có quản lý duyệt -> đơn ghi nhận approved_by trên nhật ký',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-disc-mgr', 'cashier',
        [L('milk', 1000), L('bread', 1000), L('rice', 333)],
        cash(52_488),
        { cmd: { orderDiscount: 10_000, approver: MGR }, as: 's' }),
      then: {
        ok: true,
        result: { total: 52_488, docNo: 'HD-Q1-261110-0001' },
        checks: [
          { op: 'sql', db: 'pos', sql: "SELECT json_extract(details,'$.approved_by') AS ab FROM audit_log WHERE action = 'sale.commit' AND entity_id = ?", params: ['$s.orderId'], first: true, expect: { ab: U('manager') } },
        ],
      },
    },
    {
      id: 'sale-017', title: 'sửa giá tại quầy không người duyệt -> PERMISSION_REQUIRED',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-override', 'cashier', [L('milk', 1000, { unitPrice: 30_000 })], cash(30_000)),
      then: { ok: false, code: 'PERMISSION_REQUIRED' },
    },
    {
      id: 'sale-018', title: 'sửa giá có quản lý duyệt -> bán được; sau đồng bộ đám mây gắn cờ price_override',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-override-ok', 'cashier', [L('milk', 1000, { unitPrice: 30_000 })], cash(30_000), { cmd: { approver: MGR } }),
      ] },
      when: sync(),
      then: {
        ok: true,
        checks: [
          { op: 'anomalies', kind: 'price_override', expect: 1 },
          { op: 'posStock', product: P('milk'), expect: 19_000 },
        ],
      },
    },
    {
      id: 'sale-019', title: 'không mở ca thì không bán được -> NO_OPEN_SHIFT',
      verified_by: 'hand',
      given: {},
      when: commit('txn-noshift', 'cashier', [L('milk', 1000)], cash(32_000)),
      then: { ok: false, code: 'NO_OPEN_SHIFT' },
    },
    {
      id: 'sale-020', title: 'tiền thanh toán không khớp tổng đơn -> PAYMENT_MISMATCH',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-mismatch', 'cashier', [L('milk', 1000)], cash(31_000)),
      then: { ok: false, code: 'PAYMENT_MISMATCH' },
    },
    {
      id: 'sale-021', title: 'khách đưa thiếu tiền mặt -> INSUFFICIENT_CASH',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-short', 'cashier', [L('milk', 1000)], cash(32_000, 20_000)),
      then: { ok: false, code: 'INSUFFICIENT_CASH' },
    },
    {
      id: 'sale-022', title: 'bán bằng ca của thu ngân khác -> SHIFT_OWNER_MISMATCH',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-owner', 'cashier2', [L('milk', 1000)], cash(32_000)),
      then: { ok: false, code: 'SHIFT_OWNER_MISMATCH' },
    },
    {
      id: 'sale-023', title: 'giỏ hàng trống -> EMPTY_CART',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-empty', 'cashier', [], []),
      then: { ok: false, code: 'EMPTY_CART' },
    },
    {
      id: 'sale-024', title: 'tra mã vạch thùng: đúng sản phẩm và quy đổi 12.000 phần nghìn',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: { op: 'lookupBarcode', args: { code: '8930000000028' } },
      then: {
        ok: true,
        result: { qtyMilli: 12_000, product: { id: P('milk') } },
      },
    },
    {
      id: 'sale-025', title: 'tra mã vạch không tồn tại -> null',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: { op: 'lookupBarcode', args: { code: '0000' } },
      then: { ok: true, result: null },
    },
    {
      id: 'sale-026', title: 'giỏ hàng tự lưu: nháp bị xóa sau khi bán, tồn trừ đúng 12.000',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'saveCartDraft', args: { clientTxnId: 'txn-cart-1', data: { lines: [L('milk', 12_000)] } } },
        commit('txn-cart-1', 'cashier', [L('milk', 12_000, { barcode: '8930000000028' })], cash(384_000, 400_000)),
      ] },
      when: { op: 'loadCartDraft' },
      then: {
        ok: true, result: null,
        checks: [
          { op: 'posStock', product: P('milk'), expect: 8_000 },
          { op: 'count', db: 'pos', table: 'orders', expect: 1 },
        ],
      },
    },
    {
      id: 'sale-027', title: 'PIN sai 5 lần -> khóa tạm PIN_LOCKED, nhật ký pin.failed đủ 5 dòng',
      verified_by: 'hand',
      given: { setup: [
        ...Array.from({ length: 5 }, () => ({ op: 'checkPin', args: { userId: U('manager'), pin: '9999' }, expectError: 'PIN_INVALID' })),
      ] },
      when: { op: 'checkPin', args: { userId: U('manager'), pin: PIN('manager') } },
      then: {
        ok: false, code: 'PIN_LOCKED',
        checks: [{ op: 'count', db: 'pos', table: 'audit_log', where: { action: 'pin.failed' }, expect: 5 }],
      },
    },
    {
      id: 'sale-028', title: 'hết hạn khóa PIN: PIN đúng được chấp nhận lại',
      verified_by: 'hand',
      given: { setup: [
        ...Array.from({ length: 5 }, () => ({ op: 'checkPin', args: { userId: U('manager'), pin: '9999' }, expectError: 'PIN_INVALID' })),
        advance(5 * 60 * 1000 + 1),
      ] },
      when: { op: 'checkPin', args: { userId: U('manager'), pin: PIN('manager') } },
      then: { ok: true, result: { id: U('manager'), role: 'manager' } },
    },
  ],
};

// ============================================================= PAYMENT-INTENT
GROUPS['payment-intent'] = {
  source: 'reference-impl/test/payment-intent.test.ts',
  cases: [
    {
      id: 'pi-001', title: 'P0-1: intent đã dùng không trả được cho đơn thứ hai -> PAYMENT_INTENT_USED',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'verifiedIntent', args: { clientTxnId: 'txn-pi-a', amount: 32_000 }, as: 'intent' },
        commit('txn-pi-a', 'cashier', [L('milk', 1000)], qr(32_000, '$intent.id'), { as: 's1' }),
      ] },
      when: commit('txn-pi-b', 'cashier', [L('milk', 1000)], qr(32_000, '$intent.id')),
      then: {
        ok: false, code: 'PAYMENT_INTENT_USED',
        checks: [
          { op: 'count', db: 'pos', table: 'orders', expect: 1 },
          { op: 'count', db: 'pos', table: 'payments', where: { intent_id: '$intent.id' }, expect: 1 },
        ],
      },
    },
    {
      id: 'pi-002', title: 'P0-1: intent thuộc giỏ khác -> PAYMENT_INTENT_MISMATCH, không ghi gì',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'verifiedIntent', args: { clientTxnId: 'txn-other', amount: 32_000 }, as: 'intent' },
      ] },
      when: commit('txn-pi-x', 'cashier', [L('milk', 1000)], qr(32_000, '$intent.id')),
      then: {
        ok: false, code: 'PAYMENT_INTENT_MISMATCH',
        checks: [
          { op: 'count', db: 'pos', table: 'orders', expect: 0 },
          { op: 'count', db: 'pos', table: 'payments', expect: 0 },
        ],
      },
    },
    {
      id: 'pi-003', title: 'P0-1: hai kết nối CSDL cùng intent — chỉ một đơn được chấp nhận',
      verified_by: 'hand',
      given: {
        pos: [
          { name: 'a', deviceId: 'dev-1', prefix: 'Q1' },
          { name: 'b', deviceId: 'dev-1', prefix: 'Q1', sameFileAs: 'a' },
        ],
        setup: [
          openShift('cashier', 0, { on: 'a' }),
          { op: 'verifiedIntent', args: { clientTxnId: 'txn-pi-a', amount: 32_000 }, on: 'a', as: 'intent' },
          commit('txn-pi-a', 'cashier', [L('milk', 1000)], qr(32_000, '$intent.id'), { on: 'a', as: 's1' }),
        ],
      },
      when: commit('txn-pi-b', 'cashier', [L('milk', 1000)], qr(32_000, '$intent.id'), { on: 'b' }),
      then: {
        ok: false, code: 'PAYMENT_INTENT_USED',
        checks: [
          { op: 'count', db: 'a', table: 'orders', expect: 1 },
          { op: 'count', db: 'a', table: 'payments', where: { intent_id: '$intent.id' }, expect: 1 },
        ],
      },
    },
    {
      id: 'pi-004', title: 'P0-1: tầng CSDL chặn intent đã dùng / sai giỏ (UNIQUE index + trigger)',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'verifiedIntent', args: { clientTxnId: 'txn-pi-a', amount: 32_000 }, as: 'intent' },
        commit('txn-pi-a', 'cashier', [L('milk', 1000)], qr(32_000, '$intent.id'), { as: 's1' }),
        { op: 'verifiedIntent', args: { clientTxnId: 'txn-pi-c', amount: 18_500 }, as: 'intent2' },
        commit('txn-pi-b2', 'cashier', [L('bread', 1000)], cash(18_500), { as: 's2' }),
      ] },
      when: {
        op: 'execSqlBatch',
        args: {
          db: 'pos',
          sqls: [
            { sql: "INSERT INTO payments (id, order_id, method, amount, verification, intent_id, created_at) VALUES ('pay-x', ?, 'transfer_qr', 32000, 'provider_verified', ?, 'now')", params: ['$s1.orderId', '$intent.id'], expectError: 'UNIQUE' },
            { sql: "INSERT INTO payments (id, order_id, method, amount, verification, intent_id, created_at) VALUES ('pay-y', ?, 'transfer_qr', 32000, 'provider_verified', ?, 'now')", params: ['$s2.orderId', '$intent.id'], expectError: 'UNIQUE' },
            { sql: "INSERT INTO payments (id, order_id, method, amount, verification, intent_id, created_at) VALUES ('pay-z', ?, 'transfer_qr', 18500, 'provider_verified', ?, 'now')", params: ['$s2.orderId', '$intent2.id'], expectError: 'PAYMENT_NOT_VERIFIED' },
          ],
        },
      },
      then: { ok: true, result: { total: 3, passed: 3 } },
    },
    {
      id: 'pi-005', title: 'P0-1: cùng một intent xuất hiện hai lần trong một đơn -> PAYMENT_INTENT_USED',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'verifiedIntent', args: { clientTxnId: 'txn-pi-a', amount: 32_000 }, as: 'intent' },
      ] },
      when: commit('txn-pi-a', 'cashier', [L('milk', 2000)], [
        { method: 'transfer_qr', amount: 32_000, intentId: '$intent.id' },
        { method: 'transfer_qr', amount: 32_000, intentId: '$intent.id' },
      ]),
      then: {
        ok: false, code: 'PAYMENT_INTENT_USED',
        checks: [{ op: 'count', db: 'pos', table: 'orders', expect: 0 }],
      },
    },
  ],
};

// ================================================================== QUICK-ADD
GROUPS['quick-add'] = {
  source: 'reference-impl/test/quick-add.test.ts',
  cases: [
    {
      id: 'qa-001', title: 'T03b: thu ngân thêm nhanh không người duyệt -> PERMISSION_REQUIRED',
      verified_by: 'hand',
      given: {},
      when: { op: 'quickAddProduct', args: { userId: U('cashier'), barcode: '8930000007773', name: 'Nước mắm Phú Quốc 650ml', sellPrice: 45_000 } },
      then: { ok: false, code: 'PERMISSION_REQUIRED' },
    },
    {
      id: 'qa-002', title: 'T03b: người duyệt là thu ngân khác (không quyền Y) -> PERMISSION_DENIED',
      verified_by: 'hand',
      given: {},
      when: { op: 'quickAddProduct', args: { userId: U('cashier'), barcode: '8930000007773', name: 'Nước mắm Phú Quốc 650ml', sellPrice: 45_000, approver: CASHIER2_APPROVER } },
      then: { ok: false, code: 'PERMISSION_DENIED' },
    },
    {
      id: 'qa-003', title: 'T03b: có PIN quản lý -> origin=quick_add, quét được ngay, outbox có product.quick_added',
      verified_by: 'hand',
      given: {},
      when: {
        op: 'quickAddProduct', as: 'qa',
        args: { userId: U('cashier'), barcode: '8930000007773', name: 'Nước mắm Phú Quốc 650ml', sellPrice: 45_000, approver: MGR },
      },
      then: {
        ok: true,
        result: { productId: '$uuid' },
        checks: [
          { op: 'sql', db: 'pos', sql: 'SELECT origin, name, sell_price FROM products WHERE id = ?', params: ['$qa.productId'], first: true, expect: { origin: 'quick_add', name: 'Nước mắm Phú Quốc 650ml', sell_price: 45_000 } },
          { op: 'sql', db: 'pos', sql: 'SELECT product_id, qty_milli FROM barcodes WHERE code = ?', params: ['8930000007773'], first: true, expect: { product_id: '$qa.productId', qty_milli: 1000 } },
          { op: 'count', db: 'pos', table: 'outbox', where: { event_type: 'product.quick_added', aggregate_id: '$qa.productId' }, expect: 1 },
        ],
      },
    },
    {
      id: 'qa-004', title: 'T03b: GTIN-13 sai số kiểm tra -> INVALID_BARCODE',
      verified_by: 'hand',
      given: {},
      when: { op: 'quickAddProduct', args: { userId: U('cashier'), barcode: '8930000007774', name: 'Hàng thêm nhanh', sellPrice: 10_000, approver: MGR } },
      then: { ok: false, code: 'INVALID_BARCODE' },
    },
    {
      id: 'qa-005', title: 'T03b: mã 12 số (không phải GTIN-13, không tiền tố 2) -> INVALID_BARCODE',
      verified_by: 'hand',
      given: {},
      when: { op: 'quickAddProduct', args: { userId: U('cashier'), barcode: '893000000777', name: 'Hàng thêm nhanh', sellPrice: 10_000, approver: MGR } },
      then: { ok: false, code: 'INVALID_BARCODE' },
    },
    {
      id: 'qa-006', title: 'T03b: mã chứa ký tự lạ -> INVALID_BARCODE',
      verified_by: 'hand',
      given: {},
      when: { op: 'quickAddProduct', args: { userId: U('cashier'), barcode: '893000000777A', name: 'Hàng thêm nhanh', sellPrice: 10_000, approver: MGR } },
      then: { ok: false, code: 'INVALID_BARCODE' },
    },
    {
      id: 'qa-007', title: 'T03b: mã nội bộ tự in tem (tiền tố 2) được chấp nhận',
      verified_by: 'hand',
      given: {},
      when: { op: 'quickAddProduct', as: 'qa', args: { userId: U('cashier'), barcode: '2000123', name: 'Hàng thêm nhanh', sellPrice: 10_000, approver: MGR } },
      then: {
        ok: true,
        result: { productId: '$uuid' },
        checks: [
          { op: 'sql', db: 'pos', sql: 'SELECT product_id FROM barcodes WHERE code = ?', params: ['2000123'], first: true, expect: { product_id: '$qa.productId' } },
        ],
      },
    },
    {
      id: 'qa-008', title: 'T03b: đám mây áp dụng quick_added — mã trống thì gắn, mã đã có chủ thì barcode_conflict warn',
      verified_by: 'hand',
      given: { setup: [
        { op: 'quickAddProduct', args: { userId: U('cashier'), approver: MGR, barcode: '8930000005557', name: 'Mì gói Hảo Hảo', sellPrice: 4_500 }, as: 'qa1' },
        sync(),
        { op: 'createProduct', on: 'cloud', args: { sku: 'WEB-1', name: 'Hàng tạo trên web', sellPrice: 20_000, barcodes: [{ code: '8930000008886' }] }, as: 'web' },
        { op: 'quickAddProduct', args: { userId: U('cashier'), approver: MGR, barcode: '8930000008886', name: 'Hàng thêm nhanh trùng mã', sellPrice: 21_000 }, as: 'qa2' },
        sync(),
      ] },
      when: sync(),
      then: {
        ok: true,
        checks: [
          { op: 'sql', db: 'cloud', sql: 'SELECT needs_review FROM products WHERE id = ?', params: ['$qa2.productId'], first: true, expect: { needs_review: 1 } },
          { op: 'sql', db: 'cloud', sql: 'SELECT product_id FROM barcodes WHERE code = ?', params: ['8930000008886'], first: true, expect: { product_id: '$web' } },
          { op: 'anomalies', kind: 'barcode_conflict', severity: 'warn', where: { ref_id: '$qa2.productId' }, expect: 1 },
          { op: 'sql', db: 'pos', sql: 'SELECT product_id FROM barcodes WHERE code = ?', params: ['8930000008886'], first: true, expect: { product_id: '$web' } },
        ],
      },
    },
    {
      id: 'qa-009', title: 'T03b: bán món thêm nhanh khi mất mạng rồi đồng bộ — đơn ghi nhận đúng trên đám mây',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'quickAddProduct', args: { userId: U('cashier'), approver: MGR, barcode: '8930000006660', name: 'Trứng gà ta', sellPrice: 30_000 }, as: 'qa' },
        commit('txn-qa-sale', 'cashier', [LO('$qa.productId', 2000, { barcode: '8930000006660' })], cash(60_000), { as: 'sale' }),
      ] },
      when: sync(),
      then: {
        ok: true,
        checks: [
          { op: 'sql', db: 'cloud', sql: 'SELECT total FROM orders WHERE id = ?', params: ['$sale.orderId'], scalar: true, expect: 60_000 },
          { op: 'sql', db: 'cloud', sql: 'SELECT sl.qty_milli, p.name AS product_name FROM sale_lines sl JOIN products p ON p.id = sl.product_id WHERE sl.order_id = ?', params: ['$sale.orderId'], first: true, expect: { qty_milli: 2000, product_name: 'Trứng gà ta' } },
          { op: 'sql', db: 'cloud', sql: 'SELECT method, amount FROM payments WHERE order_id = ?', params: ['$sale.orderId'], first: true, expect: { method: 'cash', amount: 60_000 } },
          { op: 'cloudStock', product: '$qa.productId', expect: { qtyMilli: -2000 } },
          { op: 'summary', expect: { revenue: 60_000, orders: 1 } },
        ],
      },
    },
  ],
};

// ============================================================= RETURN-SHIFT
GROUPS['return-shift'] = {
  source: 'reference-impl/test/return-shift.test.ts',
  cases: [
    {
      id: 'rs-001', title: 'trả từng phần: tổng hoàn đúng 95.000đ (31666+31666+31668), không trả vượt, hàng móp không nhập kho',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 100_000),
        commit('txn-rs-1', 'cashier', [L('milk', 3000)], cash(95_000), { cmd: { orderDiscount: 1_000 }, as: 'sale' }),
        line1('$sale.orderId'),
        ret('txn-ret-1', '$sale.orderId', 'cashier', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: true }], 'khách đổi ý', { as: 'r1' }),
        ret('txn-ret-2', '$sale.orderId', 'cashier', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: true }], 'khách đổi ý', { as: 'r2' }),
        ret('txn-ret-x', '$sale.orderId', 'cashier', [{ orderLineId: '$line.id', qtyMilli: 2_000, restock: true }], 'x', { expectError: 'RETURN_EXCEEDS_SOLD' }),
      ] },
      when: ret('txn-ret-3', '$sale.orderId', 'cashier', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: false }], 'hộp móp', { as: 'r3' }),
      then: {
        ok: true,
        result: { refundTotal: 31_668, docNo: 'TH-Q1-261110-0003', duplicate: false },
        checks: [
          { op: 'value', ref: '$r1.refundTotal', expect: 31_666 },
          { op: 'value', ref: '$r2.refundTotal', expect: 31_666 },
          { op: 'sql', db: 'pos', sql: 'SELECT refund_total FROM returns ORDER BY doc_no', expect: [{ refund_total: 31_666 }, { refund_total: 31_666 }, { refund_total: 31_668 }] },
          { op: 'sql', db: 'pos', sql: 'SELECT COALESCE(SUM(refund_total),0) AS s FROM returns', scalar: true, expect: 95_000 },
          { op: 'posStock', product: P('milk'), expect: 19_000 },
        ],
      },
    },
    {
      id: 'rs-002', title: 'trả hàng không người duyệt -> PERMISSION_REQUIRED',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-rs-2', 'cashier', [L('bread', 2000)], cash(37_000), { as: 'sale' }),
        line1('$sale.orderId'),
      ] },
      when: ret('txn-ret-p', '$sale.orderId', 'cashier', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: true }], 'hết hạn', { approver: null }),
      then: { ok: false, code: 'PERMISSION_REQUIRED' },
    },
    {
      id: 'rs-003', title: 'trả hàng chống trùng: lệnh lặp trả về phiếu cũ, không tạo phiếu mới',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-rs-3', 'cashier', [L('bread', 2000)], cash(37_000), { as: 'sale' }),
        line1('$sale.orderId'),
        ret('txn-ret-d', '$sale.orderId', 'cashier', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: true }], 'hết hạn', { as: 'a' }),
      ] },
      when: ret('txn-ret-d', '$sale.orderId', 'cashier', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: true }], 'hết hạn'),
      then: {
        ok: true,
        result: { returnId: '$a.returnId', docNo: '$a.docNo', refundTotal: '$a.refundTotal', duplicate: true },
        checks: [{ op: 'count', db: 'pos', table: 'returns', expect: 1 }],
      },
    },
    {
      id: 'rs-004', title: 'cùng mã trả nhưng nội dung khác -> IDEMPOTENCY_CONFLICT',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-rs-4', 'cashier', [L('bread', 2000)], cash(37_000), { as: 'sale' }),
        line1('$sale.orderId'),
        ret('txn-ret-c', '$sale.orderId', 'cashier', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: true }], 'hết hạn', { as: 'a' }),
      ] },
      when: ret('txn-ret-c', '$sale.orderId', 'cashier', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: false }], 'hết hạn'),
      then: { ok: false, code: 'IDEMPOTENCY_CONFLICT' },
    },
    {
      id: 'rs-005', title: 'hủy đơn không người duyệt -> PERMISSION_REQUIRED',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 200_000),
        commit('txn-v-1', 'cashier', [L('milk', 2000)], cash(64_000), { as: 's1' }),
        commit('txn-v-2', 'cashier', [L('bread', 1000)], cash(18_500), { as: 's2' }),
      ] },
      when: voidOrder('$s1.orderId', 'cashier', 'quét nhầm'),
      then: { ok: false, code: 'PERMISSION_REQUIRED' },
    },
    {
      id: 'rs-006', title: 'hủy đơn trong ca: trả lại tồn, loại khỏi quỹ dự kiến',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 200_000, { as: 'shift' }),
        commit('txn-v-3', 'cashier', [L('milk', 2000)], cash(64_000), { as: 's1' }),
        commit('txn-v-4', 'cashier', [L('bread', 1000)], cash(18_500), { as: 's2' }),
      ] },
      when: voidOrder('$s1.orderId', 'cashier', 'quét nhầm', { approver: MGR }),
      then: {
        ok: true,
        result: { duplicate: false },
        checks: [
          { op: 'posStock', product: P('milk'), expect: 20_000 },
          { op: 'expectedCash', shift: '$shift', expect: 218_500 },
        ],
      },
    },
    {
      id: 'rs-007', title: 'hủy đơn lặp lại -> duplicate, không đảo tồn hai lần',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-v-5', 'cashier', [L('milk', 1000)], cash(32_000), { as: 's1' }),
        voidOrder('$s1.orderId', 'cashier', 'quét nhầm', { approver: MGR, as: 'v' }),
      ] },
      when: voidOrder('$s1.orderId', 'cashier', 'quét nhầm', { approver: MGR }),
      then: {
        ok: true,
        result: { duplicate: true },
        checks: [{ op: 'posStock', product: P('milk'), expect: 20_000 }],
      },
    },
    {
      id: 'rs-008', title: 'đơn đã có phiếu trả thì không hủy được -> ORDER_HAS_RETURNS',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-v-6', 'cashier', [L('bread', 1000)], cash(18_500), { as: 's2' }),
        line1('$s2.orderId'),
        ret('txn-ret-v', '$s2.orderId', 'manager', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: true }], 'lỗi', { approver: null, as: 'ret' }),
      ] },
      when: voidOrder('$s2.orderId', 'manager', 'x'),
      then: { ok: false, code: 'ORDER_HAS_RETURNS' },
    },
    {
      id: 'rs-009', title: 'đơn đã hủy không trả hàng được -> ORDER_NOT_RETURNABLE',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-v-7', 'cashier', [L('milk', 1000)], cash(32_000), { as: 's1' }),
        voidOrder('$s1.orderId', 'cashier', 'quét nhầm', { approver: MGR }),
      ] },
      when: ret('txn-ret-void', '$s1.orderId', 'manager', [], 'x', { approver: null }),
      then: { ok: false, code: 'ORDER_NOT_RETURNABLE' },
    },
    {
      id: 'rs-010', title: 'hủy đơn ngoài ca đang mở -> VOID_OUTSIDE_SHIFT',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-v-8', 'cashier', [L('milk', 1000)], cash(32_000), { as: 's3' }),
        { op: 'closeShift', args: { userId: U('cashier'), countedCash: 32_000 } },
        openShift('cashier', 0),
        { op: 'closeShift', args: { userId: U('cashier'), countedCash: 0 } },
      ] },
      when: voidOrder('$s3.orderId', 'manager', 'x'),
      then: { ok: false, code: 'VOID_OUTSIDE_SHIFT' },
    },
    {
      id: 'rs-011', title: 'chốt ca: quỹ dự kiến = đầu ca + tiền mặt + nộp − chi − hoàn; chênh lệch lên đám mây',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 500_000),
        commit('txn-sc-1', 'cashier', [L('milk', 3000)], cash(96_000, 100_000), { as: 's1' }),
        commit('txn-sc-2', 'cashier', [L('bread', 2000)], [{ method: 'card_manual', amount: 37_000, slipRef: 'POS-778812' }], { as: 's2' }),
        { op: 'cashMove', args: { userId: U('cashier'), kind: 'out', amount: 50_000, reason: 'trả tiền đá' }, expectError: 'PERMISSION_REQUIRED' },
        { op: 'cashMove', args: { userId: U('cashier'), kind: 'out', amount: 50_000, reason: 'trả tiền đá', approver: MGR } },
        { op: 'cashMove', args: { userId: U('manager'), kind: 'in', amount: 200_000, reason: 'đổi tiền lẻ' } },
        line1('$s1.orderId'),
        ret('txn-ret-sc', '$s1.orderId', 'manager', [{ orderLineId: '$line.id', qtyMilli: 1_000, restock: true }], 'lỗi', { approver: null }),
      ] },
      when: { op: 'closeShift', args: { userId: U('cashier'), countedCash: 704_000, note: 'thiếu 10k' } },
      then: {
        ok: true,
        result: { expected: 714_000, counted: 704_000, difference: -10_000 },
        after: [sync()],
        checks: [
          { op: 'anomalies', kind: 'cash_discrepancy', severity: 'warn', expect: 1 },
          { op: 'posStock', product: P('milk'), expect: 18_000 },
        ],
      },
    },
    {
      id: 'rs-012', title: 'tiền: phân bổ giảm giá và hoàn tiền không lệch đồng nào (2000 trường hợp LCG seed 42)',
      verified_by: 'impl',
      given: { setup: [] },
      when: { op: 'moneyFuzz', args: { seed: 42, rounds: 2000 } },
      checks: [],
    },
    {
      id: 'rs-013', title: 'phân quyền: thủ kho không mở ca được -> PERMISSION_DENIED',
      verified_by: 'hand',
      given: {},
      when: { op: 'openShift', args: { cashierId: U('stockkeeper'), openingCash: 0 } },
      then: { ok: false, code: 'PERMISSION_DENIED' },
    },
    {
      id: 'rs-014', title: 'phân quyền: thu ngân không xem giá vốn -> PERMISSION_DENIED',
      verified_by: 'hand',
      given: {},
      when: { op: 'authorize', args: { userId: U('cashier'), permission: 'product.view_cost' } },
      then: { ok: false, code: 'PERMISSION_DENIED' },
    },
    {
      id: 'rs-015', title: 'phân quyền: quản lý không xem báo cáo lãi -> PERMISSION_DENIED',
      verified_by: 'hand',
      given: {},
      when: { op: 'authorize', args: { userId: U('manager'), permission: 'report.profit' } },
      then: { ok: false, code: 'PERMISSION_DENIED' },
    },
    {
      id: 'rs-016', title: 'phân quyền: chủ được report.profit không cần duyệt -> approvedBy null',
      verified_by: 'hand',
      given: {},
      when: { op: 'authorize', args: { userId: U('owner'), permission: 'report.profit' } },
      then: { ok: true, result: { approvedBy: null } },
    },
    {
      id: 'rs-017', title: 'phân quyền: không tự duyệt cho mình -> PERMISSION_DENIED',
      verified_by: 'hand',
      given: {},
      when: { op: 'authorize', args: { userId: U('cashier'), permission: 'order.void', approver: { userId: U('cashier'), pin: PIN('cashier') } } },
      then: { ok: false, code: 'PERMISSION_DENIED' },
    },
    {
      id: 'rs-018', title: 'phân quyền: người duyệt không có quyền Y -> PERMISSION_DENIED',
      verified_by: 'hand',
      given: {},
      when: { op: 'authorize', args: { userId: U('stockkeeper'), permission: 'receipt.post', approver: { userId: U('cashier'), pin: PIN('cashier') } } },
      then: { ok: false, code: 'PERMISSION_DENIED' },
    },
    {
      id: 'rs-019', title: 'phân quyền: thủ kho nhập hàng có quản lý duyệt -> approvedBy = quản lý',
      verified_by: 'hand',
      given: {},
      when: { op: 'authorize', args: { userId: U('stockkeeper'), permission: 'receipt.post', approver: MGR } },
      then: { ok: true, result: { approvedBy: U('manager') } },
    },
  ],
};

// ================================================================ SYNC-CLOUD
// sinh kịch bản 60 đơn ngẫu nhiên đúng thuật toán LCG của test (seed=7)
function fuzzSetup() {
  const items = ['milk', 'bread', 'rice', 'bag'];
  const prices = { milk: 32_000, bread: 18_500, rice: 36_000, bag: 1_000 };
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 48271) % 2147483647) % n);
  const steps = [
    { op: 'openShift', on: 'a', args: { cashierId: U('cashier'), openingCash: 0 } },
    { op: 'openShift', on: 'b', args: { cashierId: U('cashier2'), openingCash: 0 } },
  ];
  for (let i = 0; i < 60; i++) {
    const pos = i % 2 ? 'a' : 'b';
    const cashier = i % 2 ? 'cashier' : 'cashier2';
    const lines = Array.from({ length: 1 + rnd(3) }, () => {
      const p = items[rnd(items.length)];
      return { productId: P(p), qtyMilli: p === 'rice' ? 250 + rnd(2_000) : 1_000 * (1 + rnd(3)) };
    });
    const total = lines.reduce((s, l) => {
      const key = Object.keys(P).length; // placeholder, tính lại bên dưới
      void key;
      return s;
    }, 0);
    void total;
    // tính lại total theo giá — productId là "$products.x" nên tra giá qua tên
    const lineTotal = (l) => {
      const name = l.productId.slice('$products.'.length);
      return Math.floor((prices[name] * l.qtyMilli * 2 + 1000) / 2000);
    };
    const sum = lines.reduce((s, l) => s + lineTotal(l), 0);
    const disc = rnd(4) === 0 ? Math.min(1_000, sum) : 0;
    const payments = sum - disc > 0 ? [{ method: 'cash', amount: sum - disc, tendered: sum - disc }] : [];
    steps.push(commit(`txn-fuzz-${i}`, cashier, lines, payments, {
      on: pos, as: 'r',
      cmd: {
        ...(disc ? { orderDiscount: disc, approver: MGR } : {}),
      },
    }));
    // commit helper đặt `as` cho cả step — nhưng `as:'r'` ghi đè mỗi vòng: captures.r = đơn mới nhất.
    // Trả/hủy/đồng bộ tham chiếu "$r.orderId" nên phải ĐỔI thành tham chiếu theo chỉ số.
    steps[steps.length - 1] = rewriteLastTxn(steps[steps.length - 1], i);
    if (rnd(5) === 0) {
      steps.push(line1Indexed(i));
      steps.push({
        op: 'createReturn',
        args: {
          clientTxnId: `txn-fuzz-ret-${i}`, orderId: `$r${i}.orderId`, userId: U('manager'),
          lines: [{ orderLineId: '$ol.id', qtyMilli: '$ol.qty_milli', restock: FILL }, ],
          reason: 'test',
        },
      });
      // restock quyết định bằng rnd(2) — phải gọi đúng vị trí
    } else if (rnd(7) === 0) {
      steps.push({ op: 'voidOrder', args: { orderId: `$r${i}.orderId`, userId: U('manager'), reason: 'test' } });
    }
    if (rnd(6) === 0) steps.push(sync(pos));
  }
  return steps;
}
void fuzzSetup;

// ================================================================ SYNC-CLOUD

// Sinh kịch bản 60 đơn — sao chép ĐÚNG thứ tự rnd() của
// reference-impl/test/sync-cloud.test.ts (LCG seed 7) để fixture giữ nguyên
// kịch bản test gốc. Mỗi đơn bắt bằng as:"r<i>" để bước sau tham chiếu được.
function fuzzSteps() {
  const items = ['milk', 'bread', 'rice', 'bag'];
  const prices = { milk: 32_000, bread: 18_500, rice: 36_000, bag: 1_000 };
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 48271) % 2147483647) % n);
  const steps = [
    { op: 'openShift', on: 'a', args: { cashierId: U('cashier'), openingCash: 0 } },
    { op: 'openShift', on: 'b', args: { cashierId: U('cashier2'), openingCash: 0 } },
  ];
  for (let i = 0; i < 60; i++) {
    const pos = i % 2 ? 'a' : 'b';
    const cashier = i % 2 ? 'cashier' : 'cashier2';
    const lines = Array.from({ length: 1 + rnd(3) }, () => {
      const name = items[rnd(items.length)];
      return { productId: P(name), qtyMilli: name === 'rice' ? 250 + rnd(2_000) : 1_000 * (1 + rnd(3)) };
    });
    const sum = lines.reduce((s, l) => {
      const name = l.productId.slice('$products.'.length);
      return s + Math.floor((prices[name] * l.qtyMilli * 2 + 1000) / 2000);
    }, 0);
    const disc = rnd(4) === 0 ? Math.min(1_000, sum) : 0;
    steps.push(commit(`txn-fuzz-${i}`, cashier, lines,
      sum - disc > 0 ? [{ method: 'cash', amount: sum - disc, tendered: sum - disc }] : [],
      { on: pos, as: `r${i}`, cmd: { orderDiscount: disc, ...(disc ? { approver: MGR } : {}) } }));
    if (rnd(5) === 0) {
      const restock = rnd(2) === 0;
      steps.push({
        op: 'sql', as: `ol${i}`,
        args: {
          db: pos, first: true,
          sql: 'SELECT id, qty_milli FROM order_lines WHERE order_id = ? AND line_no = 1',
          params: [`$r${i}.orderId`],
        },
      });
      steps.push({
        op: 'createReturn', on: pos,
        args: {
          clientTxnId: `txn-fuzz-ret-${i}`, orderId: `$r${i}.orderId`, userId: U('manager'),
          lines: [{ orderLineId: `$ol${i}.id`, qtyMilli: `$ol${i}.qty_milli`, restock }],
          reason: 'test',
        },
      });
    } else if (rnd(7) === 0) {
      steps.push({ op: 'voidOrder', on: pos, args: { orderId: `$r${i}.orderId`, userId: U('manager'), reason: 'test' } });
    }
    if (rnd(6) === 0) steps.push(sync(pos));
  }
  return steps;
}

// args cho op payosWebhook: dữ liệu payOS với orderCode/reference lấy từ intent đã bắt ("$it.*")
const webhookArgs = (opts = {}) => ({
  data: {
    orderCode: '$it.orderCode', amount: opts.amount ?? 64_000,
    description: 'TT $it.orderCode', accountNumber: '0123456789',
    reference: opts.reference ?? 'FT$it.orderCode',
    transactionDateTime: '2026-11-10 09:15:00', currency: 'VND',
    paymentLinkId: 'pl_1', code: '00', desc: 'Thành công',
    counterAccountBankId: '', counterAccountBankName: '', counterAccountName: '',
    counterAccountNumber: '', virtualAccountName: '', virtualAccountNumber: '',
  },
  ...(opts.signKey !== undefined ? { signKey: opts.signKey } : {}),
});
const payosStep = (opts = {}) => ({ op: 'payosWebhook', args: webhookArgs(opts) });

const FIVE_SALES = () => [
  openShift('cashier', 0),
  ...[1, 2, 3, 4, 5].map((i) => commit(`txn-push-${i}`, 'cashier', [L('milk', 1000)], cash(32_000))),
];
const APPLIED_X6 = Array.from({ length: 6 }, () => ({ status: 'applied' }));
const DUP_X6 = Array.from({ length: 6 }, () => ({ status: 'duplicate' }));

GROUPS['sync-cloud'] = {
  source: 'reference-impl/test/sync-cloud.test.ts',
  cases: [
    {
      id: 'sc-001', title: 'hai quầy cùng bán hộp cuối khi mất mạng: tồn âm, cờ negative_stock, giá vốn theo giá nhập gần nhất',
      verified_by: 'hand',
      given: {
        cloud: [
          { op: 'createProduct', args: { sku: 'SUA-HOP', name: 'Sữa hộp (còn 1)', sellPrice: 9_000, barcodes: [{ code: '8930000000099' }] }, as: 'last' },
          { op: 'setOpeningStock', args: { productId: '$last', qtyMilli: 1_000, unitCost: 7_000 } },
        ],
        pos: [{ name: 'a', deviceId: 'dev-A', prefix: 'Q1' }, { name: 'b', deviceId: 'dev-B', prefix: 'Q2' }],
        setup: [
          openShift('cashier', 0, { on: 'a' }),
          openShift('cashier2', 0, { on: 'b' }),
          commit('txn-sc-1', 'cashier', [LO('$last', 1_000)], cash(9_000), { on: 'a' }),
          commit('txn-sc-2', 'cashier2', [LO('$last', 1_000)], cash(9_000), { on: 'b' }),
        ],
      },
      when: sync('b'),
      then: {
        ok: true,
        after: [sync('a'), sync('b')],
        checks: [
          { op: 'cloudStock', product: '$last', expect: { qtyMilli: -1_000, value: 0 } },
          { op: 'posStock', pos: 'a', product: '$last', expect: -1_000 },
          { op: 'posStock', pos: 'b', product: '$last', expect: -1_000 },
          { op: 'count', db: 'cloud', table: 'orders', expect: 2 },
          { op: 'anomalies', kind: 'negative_stock', expect: 1 },
          { op: 'summary', expect: { cogs: 14_000 } },
        ],
      },
    },
    {
      id: 'sc-002', title: 'push lần đầu: 6 sự kiện (mở ca + 5 đơn) áp dụng tuần tự, seq kế tiếp = 7',
      verified_by: 'hand',
      given: { setup: FIVE_SALES() },
      when: { op: 'pushPending' },
      then: {
        ok: true,
        result: { appliedThroughSeq: 6, expectedNextSeq: 7, results: APPLIED_X6 },
        checks: [
          { op: 'cloudStock', product: P('milk'), expect: { qtyMilli: 15_000 } },
          { op: 'count', db: 'cloud', table: 'orders', expect: 5 },
          { op: 'count', db: 'cloud', table: 'events_inbox', expect: 6 },
        ],
      },
    },
    {
      id: 'sc-003', title: 'gửi lại đúng các sự kiện cũ: toàn bộ duplicate, không ghi thêm gì',
      verified_by: 'hand',
      given: { setup: [...FIVE_SALES(), { op: 'pushPending' }] },
      when: { op: 'pushPending' },
      then: {
        ok: true,
        result: { appliedThroughSeq: 6, expectedNextSeq: 7, results: DUP_X6 },
        checks: [
          { op: 'count', db: 'cloud', table: 'events_inbox', expect: 6 },
          { op: 'count', db: 'cloud', table: 'orders', expect: 5 },
        ],
      },
    },
    {
      id: 'sc-004', title: 'seq nhảy cóc (chỉ gửi seq 2 khi chưa có seq 1): bị giữ lại, không áp dụng gì',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0), commit('txn-seq', 'cashier', [L('milk', 1000)], cash(32_000))] },
      when: { op: 'pushSeq', args: { seqs: [2] } },
      then: {
        ok: true,
        result: { appliedThroughSeq: 0, expectedNextSeq: 1, results: [] },
        checks: [
          { op: 'count', db: 'cloud', table: 'events_inbox', expect: 0 },
          { op: 'count', db: 'cloud', table: 'orders', expect: 0 },
        ],
      },
    },
    {
      id: 'sc-005', title: 'seq trùng với event_id khác (máy khôi phục bản sao cũ): SEQ_REUSED + anomaly error',
      verified_by: 'hand',
      given: { setup: [...FIVE_SALES().slice(0, 2), { op: 'pushPending' }] },
      when: { op: 'pushForged', args: { index: 1, eventId: 'evt-forged-1' } },
      then: {
        ok: true,
        result: { appliedThroughSeq: 2, expectedNextSeq: 3, results: [{ eventId: 'evt-forged-1', status: 'rejected', reason: 'SEQ_REUSED' }] },
        checks: [{ op: 'anomalies', kind: 'device_seq_reused', severity: 'error', expect: 1 }],
      },
    },
    {
      id: 'sc-006', title: 'thiết bị bị thu hồi: đồng bộ tiếp theo -> DEVICE_NOT_AUTHORIZED',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-rev', 'cashier', [L('milk', 1000)], cash(32_000)),
        { op: 'revokeDevice', args: { deviceId: 'dev-1' } },
      ] },
      when: sync(),
      then: { ok: false, code: 'DEVICE_NOT_AUTHORIZED' },
    },
    {
      id: 'sc-007', title: 'đổi giá trên web khi quầy đang mất mạng: sau đồng bộ quầy nhận giá mới, đơn cũ giữ giá cũ',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'updateSellPrice', args: { productId: '$products.milk', sellPrice: 33_000 } },
        commit('txn-price', 'cashier', [L('milk', 1000)], cash(32_000)),
      ] },
      when: sync(),
      then: {
        ok: true,
        checks: [
          { op: 'sql', db: 'pos', sql: 'SELECT sell_price FROM products WHERE id = ?', params: ['$products.milk'], first: true, expect: { sell_price: 33_000 } },
          { op: 'summary', expect: { revenue: 32_000 } },
        ],
      },
    },
    {
      id: 'sc-008', title: 'giá vốn bình quân gia quyền: hai lần nhập 10.000@10k + 10.000@13k, bán hết -> cogs 230.000, lãi 70.000',
      verified_by: 'hand',
      given: {
        cloud: [{ op: 'createProduct', args: { sku: 'DAU-1L', name: 'Dầu ăn 1L', sellPrice: 15_000 }, as: 'oil' }],
        setup: [
          { op: 'postReceipt', args: { userId: U('stockkeeper'), lines: [{ productId: '$oil', qtyMilli: 10_000, unitCost: 10_000 }] }, expectError: 'PERMISSION_REQUIRED' },
          { op: 'postReceipt', args: { userId: U('stockkeeper'), approver: MGR, lines: [{ productId: '$oil', qtyMilli: 10_000, unitCost: 10_000 }] }, as: 'r1' },
          { op: 'postReceipt', args: { userId: U('manager'), lines: [{ productId: '$oil', qtyMilli: 10_000, unitCost: 13_000 }] } },
          sync(),
          openShift('cashier', 0),
          commit('txn-oil-1', 'cashier', [LO('$oil', 5_000)], cash(75_000)),
          sync(),
          commit('txn-oil-2', 'cashier', [LO('$oil', 15_000)], cash(225_000)),
        ],
      },
      when: sync(),
      then: {
        ok: true,
        checks: [
          { op: 'value', ref: '$r1.total', expect: 100_000 },
          { op: 'value', ref: '$r1.docNo', expect: 'PN-Q1-261110-0001' },
          { op: 'cloudStock', product: '$oil', expect: { qtyMilli: 0, value: 0, avgUnitCost: 13_000 } },
          { op: 'summary', expect: { revenue: 300_000, cogs: 230_000, grossProfit: 70_000 } },
          { op: 'posStock', product: '$oil', expect: 0 },
        ],
      },
    },
    {
      id: 'sc-009', title: '60 đơn ngẫu nhiên qua 2 quầy (LCG seed 7): đám mây và hai quầy khớp từng đồng, sổ cái liên tục',
      verified_by: 'hand',
      given: {
        pos: [{ name: 'a', deviceId: 'dev-A', prefix: 'Q1' }, { name: 'b', deviceId: 'dev-B', prefix: 'Q2' }],
        setup: fuzzSteps(),
      },
      when: sync('a'),
      then: {
        ok: true,
        after: [sync('b'), sync('a')],
        checks: [
          { op: 'reportConsistent', posA: 'a', posB: 'b', expect: true },
          { op: 'stocksEqual', pos: 'a', expect: true },
          { op: 'stocksEqual', pos: 'b', expect: true },
          { op: 'auditChain', pos: 'a', expect: { ok: true } },
          { op: 'auditChain', pos: 'b', expect: { ok: true } },
          { op: 'count', db: 'cloud', table: 'orders', expect: 60 },
          { op: 'ledgerSum', expect: true },
        ],
      },
    },
    {
      id: 'sc-010', title: 'kiểm kê trong lúc vẫn bán: delta theo tồn lúc đếm, đám mây khớp quầy, không cờ recomputed',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        advance(60_000),
        { op: 'startStocktake', args: { userId: U('stockkeeper') }, as: 'st' },
        advance(60_000),
        { op: 'countStocktakeLine', args: { stocktakeId: '$st', productId: '$products.milk', countedQtyMilli: 15_000, userId: U('stockkeeper') } },
        advance(60_000),
        commit('txn-st-1', 'cashier', [L('milk', 2000)], cash(64_000), { as: 's1' }),
        advance(60_000),
      ] },
      when: { op: 'postStocktake', args: { stocktakeId: '$st', userId: U('manager') } },
      then: {
        ok: true,
        result: [{ productId: '$products.milk', deltaMilli: -5_000 }],
        after: [sync()],
        checks: [
          { op: 'posStock', product: P('milk'), expect: 13_000 },
          { op: 'cloudStock', product: P('milk'), expect: { qtyMilli: 13_000 } },
          { op: 'anomalies', kind: 'stocktake_recomputed', expect: 0 },
        ],
      },
    },
    {
      id: 'sc-011', title: 'chốt kiểm kê bởi thủ kho (không quyền) -> PERMISSION_DENIED',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        advance(60_000),
        { op: 'startStocktake', args: { userId: U('stockkeeper') }, as: 'st' },
        advance(60_000),
        { op: 'countStocktakeLine', args: { stocktakeId: '$st', productId: '$products.milk', countedQtyMilli: 15_000, userId: U('stockkeeper') } },
        advance(60_000),
      ] },
      when: { op: 'postStocktake', args: { stocktakeId: '$st', userId: U('stockkeeper') } },
      then: { ok: false, code: 'PERMISSION_DENIED' },
    },
    {
      id: 'sc-012', title: 'P1-4: đơn bán trên quầy B đến cloud SAU kiểm kê của quầy A -> bù stocktake_correction +1000, cờ late_event',
      verified_by: 'hand',
      given: {
        pos: [{ name: 'a', deviceId: 'dev-A', prefix: 'Q1' }, { name: 'b', deviceId: 'dev-B', prefix: 'Q2' }],
        setup: [
          openShift('cashier', 0, { on: 'a' }),
          openShift('cashier2', 0, { on: 'b' }),
          advance(60_000),
          commit('txn-late', 'cashier2', [L('milk', 1000)], cash(32_000), { on: 'b' }),
          advance(60_000),
          { op: 'startStocktake', on: 'a', args: { userId: U('stockkeeper') }, as: 'st' },
          { op: 'countStocktakeLine', on: 'a', args: { stocktakeId: '$st', productId: '$products.milk', countedQtyMilli: 19_000, userId: U('stockkeeper') } },
          advance(60_000),
        ],
      },
      when: { op: 'postStocktake', on: 'a', args: { stocktakeId: '$st', userId: U('manager') } },
      then: {
        ok: true,
        result: [{ productId: '$products.milk', deltaMilli: -1_000 }],
        after: [sync('a'), sync('b'), sync('a')],
        checks: [
          { op: 'cloudStock', product: P('milk'), expect: { qtyMilli: 19_000 } },
          { op: 'posStock', pos: 'a', product: P('milk'), expect: 19_000 },
          { op: 'sql', db: 'cloud', sql: "SELECT qty_delta_milli, ref_id FROM ledger WHERE kind = 'stocktake_correction'", expect: [{ qty_delta_milli: 1_000, ref_id: '$st' }] },
          { op: 'anomalies', kind: 'late_event_after_stocktake', severity: 'warn', expect: 1 },
        ],
      },
    },
    {
      id: 'sc-013', title: 'hai lần kiểm kê liên tiếp: lần hai tính trên tồn đã chỉnh, đơn đến muộn của B được bù đúng lần hai',
      verified_by: 'hand',
      given: {
        pos: [{ name: 'a', deviceId: 'dev-A', prefix: 'Q1' }, { name: 'b', deviceId: 'dev-B', prefix: 'Q2' }],
        setup: [
          openShift('cashier', 0, { on: 'a' }),
          openShift('cashier2', 0, { on: 'b' }),
          advance(60_000),
          { op: 'startStocktake', on: 'a', args: { userId: U('stockkeeper') }, as: 'st1' },
          { op: 'countStocktakeLine', on: 'a', args: { stocktakeId: '$st1', productId: '$products.milk', countedQtyMilli: 19_500, userId: U('stockkeeper') } },
          advance(60_000),
          { op: 'postStocktake', on: 'a', args: { stocktakeId: '$st1', userId: U('manager') } },
          sync('a'),
          advance(60_000),
          commit('txn-milk', 'cashier2', [L('milk', 1000)], cash(32_000), { on: 'b' }),
          advance(60_000),
          { op: 'startStocktake', on: 'a', args: { userId: U('stockkeeper') }, as: 'st2' },
          { op: 'countStocktakeLine', on: 'a', args: { stocktakeId: '$st2', productId: '$products.milk', countedQtyMilli: 18_500, userId: U('stockkeeper') } },
          advance(60_000),
        ],
      },
      when: { op: 'postStocktake', on: 'a', args: { stocktakeId: '$st2', userId: U('manager') } },
      then: {
        ok: true,
        result: [{ productId: '$products.milk', deltaMilli: -1_000 }],
        after: [sync('a'), sync('b')],
        checks: [
          { op: 'cloudStock', product: P('milk'), expect: { qtyMilli: 18_500 } },
          { op: 'posStock', pos: 'a', product: P('milk'), expect: 18_500 },
          { op: 'sql', db: 'cloud', sql: "SELECT qty_delta_milli, ref_id FROM ledger WHERE kind = 'stocktake_correction' ORDER BY id", expect: [{ qty_delta_milli: 1_000, ref_id: '$st2' }] },
        ],
      },
    },
    {
      id: 'sc-014', title: 'bán SAU khi đếm: không có dòng bù, tồn cloud = 19000 - 1000',
      verified_by: 'hand',
      given: {
        pos: [{ name: 'a', deviceId: 'dev-A', prefix: 'Q1' }, { name: 'b', deviceId: 'dev-B', prefix: 'Q2' }],
        setup: [
          openShift('cashier', 0, { on: 'a' }),
          openShift('cashier2', 0, { on: 'b' }),
          advance(60_000),
          { op: 'startStocktake', on: 'a', args: { userId: U('stockkeeper') }, as: 'st' },
          { op: 'countStocktakeLine', on: 'a', args: { stocktakeId: '$st', productId: '$products.milk', countedQtyMilli: 19_000, userId: U('stockkeeper') } },
          advance(60_000),
          { op: 'postStocktake', on: 'a', args: { stocktakeId: '$st', userId: U('manager') } },
          sync('a'),
          advance(60_000),
          commit('txn-after', 'cashier2', [L('milk', 1000)], cash(32_000), { on: 'b' }),
        ],
      },
      when: sync('b'),
      then: {
        ok: true,
        checks: [
          { op: 'cloudStock', product: P('milk'), expect: { qtyMilli: 18_000 } },
          { op: 'count', db: 'cloud', table: 'ledger', where: { kind: 'stocktake_correction' }, expect: 0 },
          { op: 'anomalies', kind: 'late_event_after_stocktake', expect: 0 },
        ],
      },
    },
    {
      id: 'sc-015', title: 'đếm khi quầy B đã bán nhưng chưa sync: delta cloud khác pos -> stocktake_recomputed warn, tồn vẫn về 18000',
      verified_by: 'hand',
      given: {
        pos: [{ name: 'a', deviceId: 'dev-A', prefix: 'Q1' }, { name: 'b', deviceId: 'dev-B', prefix: 'Q2' }],
        setup: [
          openShift('cashier', 0, { on: 'a' }),
          openShift('cashier2', 0, { on: 'b' }),
          advance(60_000),
          commit('txn-recomp', 'cashier2', [L('milk', 1000)], cash(32_000), { on: 'b' }),
          sync('b'),
          advance(60_000),
          { op: 'startStocktake', on: 'a', args: { userId: U('stockkeeper') }, as: 'st' },
          { op: 'countStocktakeLine', on: 'a', args: { stocktakeId: '$st', productId: '$products.milk', countedQtyMilli: 18_000, userId: U('stockkeeper') } },
          advance(60_000),
        ],
      },
      when: { op: 'postStocktake', on: 'a', args: { stocktakeId: '$st', userId: U('manager') } },
      then: {
        ok: true,
        result: [{ productId: '$products.milk', deltaMilli: -2_000 }],
        after: [sync('a')],
        checks: [
          { op: 'cloudStock', product: P('milk'), expect: { qtyMilli: 18_000 } },
          { op: 'anomalies', kind: 'stocktake_recomputed', severity: 'warn', expect: 1 },
        ],
      },
    },
    {
      id: 'sc-016', title: 'QR chưa xác minh: bán với intent mới tạo -> PAYMENT_NOT_VERIFIED',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'createPaymentIntent', args: { clientTxnId: 'txn-qr-1', amount: 64_000 }, as: 'it' },
        { op: 'recordIntent', args: '$it' },
      ] },
      when: commit('txn-qr-1', 'cashier', [L('milk', 2000)], [{ method: 'transfer_qr', amount: 64_000, intentId: '$it.id' }]),
      then: { ok: false, code: 'PAYMENT_NOT_VERIFIED' },
    },
    {
      id: 'sc-017', title: 'webhook sai khóa ký -> BAD_SIGNATURE, intent vẫn created',
      verified_by: 'hand',
      given: { setup: [
        { op: 'createPaymentIntent', args: { clientTxnId: 'txn-qr-2', amount: 64_000 }, as: 'it' },
      ] },
      when: { op: 'payosWebhook', args: webhookArgs({ signKey: 'sai-khoa' }) },
      then: {
        ok: true,
        result: { ok: false, result: 'BAD_SIGNATURE' },
        checks: [{ op: 'sql', db: 'cloud', sql: 'SELECT status FROM payment_intents WHERE id = ?', params: ['$it.id'], scalar: true, expect: 'created' }],
      },
    },
    {
      id: 'sc-018', title: 'webhook số tiền sai (chữ ký hợp lệ) -> AMOUNT_MISMATCH, intent vẫn created',
      verified_by: 'hand',
      given: { setup: [
        { op: 'createPaymentIntent', args: { clientTxnId: 'txn-qr-3', amount: 64_000 }, as: 'it' },
      ] },
      when: { op: 'payosWebhook', args: webhookArgs({ amount: 6_400 }) },
      then: {
        ok: true,
        result: { ok: true, result: 'AMOUNT_MISMATCH' },
        checks: [{ op: 'sql', db: 'cloud', sql: 'SELECT status FROM payment_intents WHERE id = ?', params: ['$it.id'], scalar: true, expect: 'created' }],
      },
    },
    {
      id: 'sc-019', title: 'webhook đúng: VERIFIED rồi gọi lại -> DUPLICATE, intent paid_verified kèm provider_ref',
      verified_by: 'hand',
      given: { setup: [
        { op: 'createPaymentIntent', args: { clientTxnId: 'txn-qr-4', amount: 64_000 }, as: 'it' },
        payosStep(),
      ] },
      when: payosStep(),
      then: {
        ok: true,
        result: { ok: true, result: 'DUPLICATE' },
        checks: [{ op: 'sql', db: 'cloud', sql: 'SELECT status, provider_ref FROM payment_intents WHERE id = ?', params: ['$it.id'], first: true, expect: { status: 'paid_verified', provider_ref: 'FT$it.orderCode' } }],
      },
    },
    {
      id: 'sc-020', title: 'bán bằng QR đã verified: payment ghi provider_verified + provider_ref, tổng đơn đúng',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'createPaymentIntent', args: { clientTxnId: 'txn-qr-5', amount: 64_000 }, as: 'it' },
        payosStep(),
        { op: 'getIntent', args: { id: '$it.id' }, as: 'itv' },
        { op: 'recordIntent', args: '$itv' },
      ] },
      when: commit('txn-qr-5', 'cashier', [L('milk', 2000)], [{ method: 'transfer_qr', amount: 64_000, intentId: '$it.id' }], { as: 'sale' }),
      then: {
        ok: true,
        result: { total: 64_000, docNo: 'HD-Q1-261110-0001' },
        checks: [{ op: 'sql', db: 'pos', sql: 'SELECT verification, provider_ref FROM payments WHERE order_id = ?', params: ['$sale.orderId'], first: true, expect: { verification: 'provider_verified', provider_ref: 'FT$it.orderCode' } }],
      },
    },
    {
      id: 'sc-021', title: 'tầng CSDL: provider_verified sai giỏ -> PAYMENT_NOT_VERIFIED; manager_attested bởi thu ngân -> PERMISSION_REQUIRED',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        { op: 'verifiedIntent', args: { clientTxnId: 'txn-qr-a', amount: 32_000 }, as: 'itA' },
        commit('txn-qr-a', 'cashier', [L('milk', 1000)], [{ method: 'transfer_qr', amount: 32_000, intentId: '$itA.id' }], { as: 'sA' }),
        { op: 'verifiedIntent', args: { clientTxnId: 'txn-qr-b', amount: 18_500 }, as: 'itB' },
        commit('txn-qr-c', 'cashier', [L('bread', 1000)], cash(18_500), { as: 'sC' }),
      ] },
      when: {
        op: 'execSqlBatch',
        args: {
          db: 'pos',
          sqls: [
            { sql: "INSERT INTO payments (id, order_id, method, amount, verification, intent_id, created_at) VALUES ('pay-x', ?, 'transfer_qr', 32000, 'provider_verified', ?, 'now')", params: ['$sA.orderId', '$itB.id'], expectError: 'PAYMENT_NOT_VERIFIED' },
            { sql: "INSERT INTO payments (id, order_id, method, amount, verification, attested_by, created_at) VALUES ('pay-y', ?, 'transfer_manual', 18500, 'manager_attested', ?, 'now')", params: ['$sC.orderId', U('cashier')], expectError: 'PERMISSION_REQUIRED' },
          ],
        },
      },
      then: { ok: true, result: { total: 2, passed: 2 } },
    },
    {
      id: 'sc-022', title: 'CK tay không người duyệt -> PERMISSION_DENIED',
      verified_by: 'hand',
      given: { setup: [openShift('cashier', 0)] },
      when: commit('txn-man-1', 'cashier', [L('bread', 1000)], [{ method: 'transfer_manual', amount: 18_500, attestedBy: { userId: U('cashier2'), pin: PIN('cashier2') } }]),
      then: { ok: false, code: 'PERMISSION_DENIED' },
    },
    {
      id: 'sc-023', title: 'CK tay có quản lý xác nhận -> payment_status paid_manual; sau sync cloud gắn cờ manual_transfer_unverified',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-man-2', 'cashier', [L('bread', 1000)], [{ method: 'transfer_manual', amount: 18_500, attestedBy: MGR }]),
      ] },
      when: sync(),
      then: {
        ok: true,
        checks: [
          { op: 'sql', db: 'pos', sql: "SELECT payment_status FROM orders LIMIT 1", scalar: true, expect: 'paid_manual' },
          { op: 'anomalies', kind: 'manual_transfer_unverified', severity: 'warn', expect: 1 },
        ],
      },
    },
    {
      id: 'sc-024', title: 'đối soát: intent đã verified nhưng không gắn đơn nào -> trả về orphan + cờ payment_without_order',
      verified_by: 'hand',
      given: { setup: [
        { op: 'createPaymentIntent', args: { clientTxnId: 'txn-orphan', amount: 18_500 }, as: 'it' },
        payosStep({ amount: 18_500 }),
      ] },
      when: { op: 'reconcilePayments' },
      then: {
        ok: true,
        result: [{ amount: 18_500 }],
        checks: [{ op: 'anomalies', kind: 'payment_without_order', severity: 'warn', expect: 1 }],
      },
    },
    {
      id: 'sc-025', title: 'sửa lén nhật ký kiểm toán: verifyAuditChain báo brokenAtSeq=2',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-at-1', 'cashier', [L('milk', 1000)], cash(32_000)),
        commit('txn-at-2', 'cashier', [L('milk', 1000)], cash(32_000)),
      ] },
      when: { op: 'tamperAudit', args: { seq: 2, details: '{"total":1}' } },
      then: {
        ok: true,
        result: { ok: false, brokenAtSeq: 2 },
        checks: [{ op: 'count', db: 'pos', table: 'audit_log', expect: 3 }],
      },
    },
    {
      id: 'sc-026', title: 'phiếu nhập hàng bất biến: UPDATE purchase_receipt_lines -> IMMUTABLE',
      verified_by: 'hand',
      given: {
        cloud: [{ op: 'createProduct', args: { sku: 'GAO-X15', name: 'Gạo X15', sellPrice: 32_000 }, as: 'oil2' }],
        setup: [
          { op: 'postReceipt', args: { userId: U('manager'), lines: [{ productId: '$oil2', qtyMilli: 5_000, unitCost: 28_000 }] } },
        ],
      },
      when: {
        op: 'execSqlBatch',
        args: { db: 'pos', sqls: [{ sql: 'UPDATE purchase_receipt_lines SET qty_milli = 1', expectError: 'IMMUTABLE' }] },
      },
      then: { ok: true, result: { total: 1, passed: 1 } },
    },
  ],
};

// ==================================================================== CRASH
// crash.test.ts gốc là test tiến trình ngẫu nhiên; fixture giữ lại các KỊCH BẢN
// tất định tương đương: mất điện giữa commit, mở lại ứng dụng, nhiều đơn.

GROUPS.crash = {
  source: 'reference-impl/test/crash.test.ts',
  cases: [
    {
      id: 'crash-001', title: 'mở lại sau khi bán: chứng từ còn nguyên, hàng chờ đồng bộ đầy đủ, chuỗi audit liền mạch',
      verified_by: 'impl',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-cr-1', 'cashier', [L('milk', 1000)], cash(32_000), { as: 's' }),
      ] },
      when: { op: 'reopen' },
      checks: [
        { op: 'integrity', db: 'pos' },
        { op: 'sql', db: 'pos', sql: 'SELECT doc_no FROM orders WHERE id = ?', params: ['$s.orderId'], first: true },
        { op: 'count', db: 'pos', table: 'orders' },
        { op: 'count', db: 'pos', table: 'outbox' },
        { op: 'posStock', product: P('milk') },
        { op: 'pendingEvents' },
        { op: 'outboxSeq' },
        { op: 'auditChain' },
        { op: 'ledgerSum' },
      ],
    },
    {
      id: 'crash-002', title: 'mất điện giữa commit rồi mở lại + thử lại cùng mã: đơn thành công đúng 1 lần, số chứng từ không nhảy',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-cr-2', 'cashier', [L('milk', 1000)], cash(32_000), { failAt: 'after_movements', expectError: 'INJECTED_FAILURE' }),
        { op: 'reopen' },
      ] },
      when: commit('txn-cr-2', 'cashier', [L('milk', 1000)], cash(32_000)),
      then: {
        ok: true,
        result: { docNo: 'HD-Q1-261110-0001', total: 32_000, duplicate: false },
        checks: [
          { op: 'count', db: 'pos', table: 'orders', expect: 1 },
          { op: 'posStock', product: P('milk'), expect: 19_000 },
        ],
      },
    },
    {
      id: 'crash-003', title: 'ba đơn rồi mở lại: đủ 3 đơn, hàng chờ đồng bộ đủ, tồn trừ đúng',
      verified_by: 'impl',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-cr-3', 'cashier', [L('milk', 1000)], cash(32_000)),
        commit('txn-cr-4', 'cashier', [L('milk', 1000)], cash(32_000)),
        commit('txn-cr-5', 'cashier', [L('milk', 1000)], cash(32_000)),
      ] },
      when: { op: 'reopen' },
      checks: [
        { op: 'integrity', db: 'pos' },
        { op: 'count', db: 'pos', table: 'orders' },
        { op: 'count', db: 'pos', table: 'outbox' },
        { op: 'posStock', product: P('milk') },
        { op: 'pendingEvents' },
        { op: 'outboxSeq' },
        { op: 'auditChain' },
      ],
    },
    {
      id: 'crash-004', title: 'số chứng từ tiếp tục tăng sau khi mở lại (không cấp lại số cũ)',
      verified_by: 'hand',
      given: { setup: [
        openShift('cashier', 0),
        commit('txn-cr-6', 'cashier', [L('milk', 1000)], cash(32_000), { as: 's1' }),
        { op: 'reopen' },
      ] },
      when: commit('txn-cr-7', 'cashier', [L('milk', 1000)], cash(32_000)),
      then: {
        ok: true,
        result: { docNo: 'HD-Q1-261110-0002', total: 32_000, duplicate: false },
        checks: [
          { op: 'count', db: 'pos', table: 'orders', expect: 2 },
          { op: 'posStock', product: P('milk'), expect: 18_000 },
        ],
      },
    },
  ],
};

// ------------------------------------------------------------------ main

function buildDoc(group, def) {
  const doc = { group, source: def.source, generated_by: 'tools/export-fixtures.mjs', cases: [] };
  for (const c of def.cases) {
    const ctx = createContext(c.given ?? {}, { when: c.when, then: c.then, checks: c.checks, after: c.after });
    const whenRes = runStep(ctx, c.when);
    if (c.after) for (const s of c.after) runStep(ctx, s);
    assertStockLedgerSum(ctx.cloud);
    let then;
    if (c.verified_by === 'hand') {
      then = c.then;
    } else {
      then = captureThen(ctx, whenRes, c.checks ?? []);
      if (c.after) then.after = c.after;
    }
    doc.cases.push({
      id: c.id, title: c.title, verified_by: c.verified_by,
      given: c.given ?? {}, when: c.when, then,
    });
  }
  return doc;
}

function main() {
  const checkOnly = process.argv.includes('--check');
  mkdirSync(OUT_DIR, { recursive: true });
  let total = 0;
  for (const [group, def] of Object.entries(GROUPS)) {
    const doc = buildDoc(group, def);
    if (!checkOnly) {
      writeFileSync(join(OUT_DIR, `${group}.json`), `${JSON.stringify(doc, null, 2)}\n`);
    }
    total += doc.cases.length;
    console.log(`${group}: ${doc.cases.length} ca`);
  }
  console.log(`Tổng: ${total} ca -> ${checkOnly ? '(không ghi file)' : OUT_DIR}`);
}

main();
