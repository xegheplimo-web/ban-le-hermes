import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeWorld, cashSale, txn, PINS, checkWorldsLedgerSum } from './helpers.ts';
import { PosStore } from '../src/pos.ts';
import { one, all } from '../src/db.ts';
import { verifyAuditChain } from '../src/audit.ts';

afterEach(checkWorldsLedgerSum);

test('bán hàng: đơn, dòng, thanh toán, sổ kho, outbox, nhật ký ghi cùng lúc; tồn hiển thị giảm', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 500_000 });
  assert.equal(pos.stockOf(w.products.milk), 20_000);

  const r = pos.commitSale(cashSale(w.users.cashier, [
    { productId: w.products.milk, qtyMilli: 2_000 },
    { productId: w.products.rice, qtyMilli: 1_250 }, // 1,25 kg gạo
    { productId: w.products.bag, qtyMilli: 1_000 },
  ], 64_000 + 45_000 + 1_000, 200_000));

  assert.match(r.docNo, /^HD-Q1-261110-0001$/);
  assert.equal(r.total, 110_000);
  assert.equal(r.changeDue, 90_000);
  assert.equal(pos.stockOf(w.products.milk), 18_000);
  assert.equal(pos.stockOf(w.products.rice), 48_750);
  // Túi nilon không quản lý tồn => không có biến động kho
  assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM stock_movements WHERE product_id = ?', w.products.bag)!.n, 0);
  assert.equal(one(pos.db, `SELECT COUNT(*) AS n FROM outbox WHERE event_type = 'order.completed'`)!.n, 1);
  assert.equal(one(pos.db, `SELECT COUNT(*) AS n FROM print_jobs WHERE ref_id = ?`, r.orderId)!.n, 1);
  assert.ok(verifyAuditChain(pos.db).ok);
});

test('chống trùng: gửi lại cùng lệnh không tạo đơn thứ hai; cùng mã khác nội dung bị từ chối', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const cmd = cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000);
  const a = pos.commitSale(cmd);
  const b = pos.commitSale(cmd); // bấm lặp / gửi lại sau khi treo
  assert.equal(b.duplicate, true);
  assert.equal(b.orderId, a.orderId);
  assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM orders')!.n, 1);
  assert.equal(pos.stockOf(w.products.milk), 19_000);

  const tampered = { ...cmd, lines: [{ productId: w.products.milk, qtyMilli: 2_000 }], payments: [{ method: 'cash' as const, amount: 64_000, tendered: 64_000 }] };
  assert.throws(() => pos.commitSale(tampered), /IDEMPOTENCY_CONFLICT/);
});

for (const failAt of ['after_outbox', 'after_order', 'after_lines', 'after_payments', 'after_movements'] as const) {
  test(`nguyên tử: lỗi giữa chừng (${failAt}) không để lại dấu vết nào`, () => {
    const w = makeWorld();
    const pos = w.newPos('dev-1', 'Q1');
    pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
    const before = {
      orders: one(pos.db, 'SELECT COUNT(*) AS n FROM orders')!.n,
      outbox: one(pos.db, 'SELECT COUNT(*) AS n FROM outbox')!.n,
      audit: one(pos.db, 'SELECT COUNT(*) AS n FROM audit_log')!.n,
    };
    const cmd = cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000);
    assert.throws(() => pos.commitSale(cmd, failAt), /INJECTED_FAILURE/);
    assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM orders')!.n, before.orders);
    assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM order_lines')!.n, 0);
    assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM payments')!.n, 0);
    assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM stock_movements')!.n, 0);
    assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM outbox')!.n, before.outbox);
    assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM audit_log')!.n, before.audit);
    assert.equal(pos.stockOf(w.products.milk), 20_000);
    // Thử lại cùng mã giao dịch sau khi lỗi: thành công bình thường, số chứng từ không bị nhảy
    const ok = pos.commitSale(cmd);
    assert.equal(ok.docNo, 'HD-Q1-261110-0001');
  });
}

test('bền vững: đóng ứng dụng rồi mở lại, đơn đã báo thành công vẫn còn và vẫn chờ đồng bộ', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const r = pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.bread, qtyMilli: 3_000 }], 55_500));
  pos.close();
  const again = new PosStore({ path: join(w.dir, 'dev-1.db'), storeId: 'store-1', deviceId: 'dev-1', devicePrefix: 'Q1', clock: w.clock.now });
  assert.equal(one(again.db, 'SELECT doc_no FROM orders WHERE id = ?', r.orderId)!.doc_no, r.docNo);
  assert.equal(again.pendingEvents().filter((e) => e.type === 'order.completed').length, 1);
  assert.throws(() => new PosStore({ path: join(w.dir, 'dev-1.db'), storeId: 'store-1', deviceId: 'dev-X', devicePrefix: 'Q9' }), /DEVICE_MISMATCH/);
});

test('bất biến: không sửa/xóa được đơn, dòng, thanh toán, sổ kho, nhật ký', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const r = pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));
  assert.throws(() => pos.db.exec(`UPDATE orders SET total = 1 WHERE id = '${r.orderId}'`), /IMMUTABLE/);
  assert.throws(() => pos.db.exec(`DELETE FROM orders WHERE id = '${r.orderId}'`), /IMMUTABLE/);
  assert.throws(() => pos.db.exec(`UPDATE order_lines SET qty_milli = 1`), /IMMUTABLE/);
  assert.throws(() => pos.db.exec(`DELETE FROM payments`), /IMMUTABLE/);
  assert.throws(() => pos.db.exec(`UPDATE stock_movements SET qty_delta_milli = 5`), /IMMUTABLE/);
  assert.throws(() => pos.db.exec(`DELETE FROM audit_log`), /IMMUTABLE/);
  assert.throws(() => pos.db.exec(`UPDATE outbox SET payload = '{}'`), /IMMUTABLE/);
});

test('giảm giá: trong hạn mức thu ngân tự làm; vượt hạn mức cần quản lý; tiền phân bổ khớp từng đồng', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const lines = [
    { productId: w.products.milk, qtyMilli: 1_000 },
    { productId: w.products.bread, qtyMilli: 1_000 },
    { productId: w.products.rice, qtyMilli: 333 },
  ];
  // tiền hàng = 32.000 + 18.500 + round(36.000*0,333)=11.988 => 62.488; giảm 3.000 (4,8%) trong hạn mức 5%
  const ok = pos.commitSale({ clientTxnId: txn(), cashierId: w.users.cashier, lines, orderDiscount: 3_000, payments: [{ method: 'cash', amount: 59_488, tendered: 60_000 }] });
  const ls = all(pos.db, 'SELECT * FROM order_lines WHERE order_id = ? ORDER BY line_no', ok.orderId);
  assert.equal(ls.reduce((s, l) => s + l.order_discount_alloc, 0), 3_000);
  assert.equal(ls.reduce((s, l) => s + l.net_amount, 0), 59_488);

  const big = { clientTxnId: txn(), cashierId: w.users.cashier, lines, orderDiscount: 10_000, payments: [{ method: 'cash' as const, amount: 52_488, tendered: 52_488 }] };
  assert.throws(() => pos.commitSale(big), /PERMISSION_REQUIRED/);
  assert.throws(() => pos.commitSale({ ...big, approver: { userId: w.users.cashier2, pin: PINS.cashier2 } }), /PERMISSION_DENIED/);
  assert.throws(() => pos.commitSale({ ...big, approver: { userId: w.users.manager, pin: '0000' } }), /PIN_INVALID/);
  const r = pos.commitSale({ ...big, approver: { userId: w.users.manager, pin: PINS.manager } });
  assert.equal(r.total, 52_488);
  const audit = one(pos.db, `SELECT details FROM audit_log WHERE action = 'sale.commit' AND entity_id = ?`, r.orderId)!;
  assert.equal(JSON.parse(audit.details as string).approved_by, w.users.manager);
});

test('sửa giá tại quầy cần quản lý duyệt và bị gắn cờ trên đám mây', async () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const cmd = cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000, unitPrice: 30_000 }], 30_000);
  assert.throws(() => pos.commitSale(cmd), /PERMISSION_REQUIRED/);
  pos.commitSale({ ...cmd, approver: { userId: w.users.manager, pin: PINS.manager } });
  const { syncOnce } = await import('../src/sync.ts');
  syncOnce(pos, w.cloud);
  assert.equal(w.cloud.anomalies('price_override').length, 1);
});

test('thanh toán phải khớp đúng từng đồng; khách đưa thiếu bị chặn; không có ca thì không bán', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  const cmd = cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000);
  assert.throws(() => pos.commitSale(cmd), /NO_OPEN_SHIFT/);
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  assert.throws(() => pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 31_000)), /PAYMENT_MISMATCH/);
  assert.throws(() => pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000, 20_000)), /INSUFFICIENT_CASH/);
  assert.throws(() => pos.commitSale({ ...cmd, cashierId: w.users.cashier2 }), /SHIFT_OWNER_MISMATCH/);
  assert.throws(() => pos.commitSale({ ...cmd, lines: [] , payments: [] }), /EMPTY_CART/);
});

test('mã vạch thùng quy đổi đúng số lượng; giỏ hàng tự lưu và xóa sau khi bán', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const hit = pos.lookupBarcode('8930000000028')!;
  assert.equal(hit.product.id, w.products.milk);
  assert.equal(hit.qtyMilli, 12_000);
  assert.equal(pos.lookupBarcode('0000'), null);
  const id = txn();
  pos.saveCartDraft(id, { lines: [{ productId: w.products.milk, qtyMilli: 12_000 }] });
  assert.equal(pos.loadCartDraft()!.clientTxnId, id);
  pos.commitSale({ clientTxnId: id, cashierId: w.users.cashier, lines: [{ productId: w.products.milk, qtyMilli: 12_000, barcode: '8930000000028' }], payments: [{ method: 'cash', amount: 384_000, tendered: 400_000 }] });
  assert.equal(pos.loadCartDraft(), null);
  assert.equal(pos.stockOf(w.products.milk), 8_000);
});

test('PIN sai 5 lần thì khóa tạm, số lần sai không bị mất khi thao tác thất bại', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  for (let i = 0; i < 5; i++) assert.throws(() => pos.checkPin(w.users.manager, '9999'), /PIN_INVALID/);
  assert.throws(() => pos.checkPin(w.users.manager, PINS.manager), /PIN_LOCKED/);
  w.clock.advance(5 * 60 * 1000 + 1);
  assert.equal(pos.checkPin(w.users.manager, PINS.manager).id, w.users.manager);
  assert.equal(one(pos.db, `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'pin.failed'`)!.n, 5);
});
