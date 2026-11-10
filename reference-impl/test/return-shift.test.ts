import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, cashSale, txn, PINS, syncOnce, checkWorldsLedgerSum } from './helpers.ts';
import { one, all } from '../src/db.ts';
import { refundForReturn, allocateProportional } from '../src/money.ts';

afterEach(checkWorldsLedgerSum);

const mgr = (w: ReturnType<typeof makeWorld>) => ({ userId: w.users.manager, pin: PINS.manager });

test('trả hàng: trả từng phần, không vượt số đã bán, tổng hoàn đúng bằng tiền khách đã trả', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 100_000 });
  // 3 hộp sữa, giảm đơn 1.000 => mỗi hộp không chia hết: net = 95.000
  const sale = pos.commitSale({ clientTxnId: txn(), cashierId: w.users.cashier, lines: [{ productId: w.products.milk, qtyMilli: 3_000 }], orderDiscount: 1_000, payments: [{ method: 'cash', amount: 95_000, tendered: 95_000 }] });
  const line = one(pos.db, 'SELECT * FROM order_lines WHERE order_id = ?', sale.orderId)!;

  const r1 = pos.createReturn({ clientTxnId: txn(), orderId: sale.orderId, userId: w.users.cashier, approver: mgr(w), lines: [{ orderLineId: line.id, qtyMilli: 1_000, restock: true }], reason: 'khách đổi ý' });
  const r2 = pos.createReturn({ clientTxnId: txn(), orderId: sale.orderId, userId: w.users.cashier, approver: mgr(w), lines: [{ orderLineId: line.id, qtyMilli: 1_000, restock: true }], reason: 'khách đổi ý' });
  assert.throws(() => pos.createReturn({ clientTxnId: txn(), orderId: sale.orderId, userId: w.users.cashier, approver: mgr(w), lines: [{ orderLineId: line.id, qtyMilli: 2_000, restock: true }], reason: 'x' }), /RETURN_EXCEEDS_SOLD/);
  const r3 = pos.createReturn({ clientTxnId: txn(), orderId: sale.orderId, userId: w.users.cashier, approver: mgr(w), lines: [{ orderLineId: line.id, qtyMilli: 1_000, restock: false }], reason: 'hộp móp' });
  assert.equal(r1.refundTotal + r2.refundTotal + r3.refundTotal, 95_000);
  assert.deepEqual([r1.refundTotal, r2.refundTotal, r3.refundTotal], [31_666, 31_666, 31_668]);
  // Hộp móp không nhập lại kho
  assert.equal(pos.stockOf(w.products.milk), 20_000 - 3_000 + 2_000);
});

test('trả hàng chống trùng và cần quyền đúng', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const sale = pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.bread, qtyMilli: 2_000 }], 37_000));
  const line = one(pos.db, 'SELECT id FROM order_lines WHERE order_id = ?', sale.orderId)!;
  const cmd = { clientTxnId: txn(), orderId: sale.orderId, userId: w.users.cashier, lines: [{ orderLineId: line.id as string, qtyMilli: 1_000, restock: true }], reason: 'hết hạn' };
  assert.throws(() => pos.createReturn(cmd), /PERMISSION_REQUIRED/);
  const a = pos.createReturn({ ...cmd, approver: mgr(w) });
  const b = pos.createReturn({ ...cmd, approver: mgr(w) });
  assert.equal(b.duplicate, true);
  assert.equal(a.returnId, b.returnId);
  assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM returns')!.n, 1);
  assert.throws(() => pos.createReturn({ ...cmd, lines: [{ orderLineId: line.id as string, qtyMilli: 1_000, restock: false }], approver: mgr(w) }), /IDEMPOTENCY_CONFLICT/);
});

test('hủy đơn trong ca: trả lại tồn, loại khỏi quỹ; không hủy được khi đã có phiếu trả hoặc ngoài ca', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  const shift = pos.openShift({ cashierId: w.users.cashier, openingCash: 200_000 });
  const s1 = pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 2_000 }], 64_000));
  const s2 = pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.bread, qtyMilli: 1_000 }], 18_500));
  assert.throws(() => pos.voidOrder({ orderId: s1.orderId, userId: w.users.cashier, reason: 'quét nhầm' }), /PERMISSION_REQUIRED/);
  pos.voidOrder({ orderId: s1.orderId, userId: w.users.cashier, reason: 'quét nhầm', approver: mgr(w) });
  assert.equal(pos.voidOrder({ orderId: s1.orderId, userId: w.users.cashier, reason: 'quét nhầm', approver: mgr(w) }).duplicate, true);
  assert.equal(pos.stockOf(w.products.milk), 20_000);
  assert.equal(pos.expectedCash(shift), 200_000 + 18_500);

  const line = one(pos.db, 'SELECT id FROM order_lines WHERE order_id = ?', s2.orderId)!;
  pos.createReturn({ clientTxnId: txn(), orderId: s2.orderId, userId: w.users.manager, lines: [{ orderLineId: line.id as string, qtyMilli: 1_000, restock: true }], reason: 'lỗi' });
  assert.throws(() => pos.voidOrder({ orderId: s2.orderId, userId: w.users.manager, reason: 'x' }), /ORDER_HAS_RETURNS/);
  assert.throws(() => pos.createReturn({ clientTxnId: txn(), orderId: s1.orderId, userId: w.users.manager, lines: [], reason: 'x' }), /ORDER_NOT_RETURNABLE/);

  pos.closeShift({ userId: w.users.cashier, countedCash: 200_000 });
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const s3 = pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));
  pos.closeShift({ userId: w.users.cashier, countedCash: 32_000 });
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  assert.throws(() => pos.voidOrder({ orderId: s3.orderId, userId: w.users.manager, reason: 'x' }), /VOID_OUTSIDE_SHIFT/);
});

test('chốt ca: quỹ dự kiến = đầu ca + tiền mặt bán + nộp − chi − hoàn; chênh lệch được gắn cờ trên đám mây', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  const shift = pos.openShift({ cashierId: w.users.cashier, openingCash: 500_000 });
  assert.throws(() => pos.openShift({ cashierId: w.users.cashier2, openingCash: 0 }), /SHIFT_ALREADY_OPEN/);
  const sale = pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 3_000 }], 96_000, 100_000));
  const sale2 = pos.commitSale({ clientTxnId: txn(), cashierId: w.users.cashier, lines: [{ productId: w.products.bread, qtyMilli: 2_000 }], payments: [{ method: 'card_manual', amount: 37_000, slipRef: 'POS-778812' }] });
  assert.throws(() => pos.cashMove({ userId: w.users.cashier, kind: 'out', amount: 50_000, reason: 'trả tiền đá' }), /PERMISSION_REQUIRED/);
  pos.cashMove({ userId: w.users.cashier, kind: 'out', amount: 50_000, reason: 'trả tiền đá', approver: mgr(w) });
  pos.cashMove({ userId: w.users.manager, kind: 'in', amount: 200_000, reason: 'đổi tiền lẻ' });
  const line = one(pos.db, 'SELECT id FROM order_lines WHERE order_id = ?', sale.orderId)!;
  pos.createReturn({ clientTxnId: txn(), orderId: sale.orderId, userId: w.users.manager, lines: [{ orderLineId: line.id as string, qtyMilli: 1_000, restock: true }], reason: 'lỗi' });

  const expected = 500_000 + 96_000 - 50_000 + 200_000 - 32_000;
  assert.equal(pos.expectedCash(shift), expected);
  const res = pos.closeShift({ userId: w.users.cashier, countedCash: expected - 10_000, note: 'thiếu 10k' });
  assert.equal(res.difference, -10_000);
  assert.ok(sale2.orderId);
  syncOnce(pos, w.cloud);
  const a = w.cloud.anomalies('cash_discrepancy');
  assert.equal(a.length, 1);
  assert.equal(JSON.parse(a[0].details).difference, -10_000);
});

test('tiền: phân bổ giảm giá và hoàn tiền không lệch đồng nào (kiểm ngẫu nhiên 2.000 trường hợp)', () => {
  let seed = 42;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let k = 0; k < 2_000; k++) {
    const weights = Array.from({ length: 1 + rnd(8) }, () => 1 + rnd(500_000));
    const sum = weights.reduce((a, b) => a + b, 0);
    const amount = rnd(sum + 1);
    const parts = allocateProportional(amount, weights);
    assert.equal(parts.reduce((a, b) => a + b, 0), amount);
    parts.forEach((p, i) => assert.ok(p >= 0 && p <= weights[i]));

    const sold = (1 + rnd(20)) * 1000;
    const net = rnd(2_000_000);
    let returned = 0, refunded = 0;
    while (returned < sold) {
      const q = Math.min(sold - returned, (1 + rnd(5)) * 250);
      refunded += refundForReturn({ netAmount: net, soldQtyMilli: sold, alreadyReturnedQtyMilli: returned, alreadyRefunded: refunded, qtyMilli: q });
      returned += q;
      assert.ok(refunded <= net);
    }
    assert.equal(refunded, net);
  }
});

test('phân quyền theo ma trận: thủ kho không bán được, thu ngân không xem được giá vốn qua quyền', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  assert.throws(() => pos.openShift({ cashierId: w.users.stockkeeper, openingCash: 0 }), /PERMISSION_DENIED/);
  assert.throws(() => pos.authorize(w.users.cashier, 'product.view_cost'), /PERMISSION_DENIED/);
  assert.throws(() => pos.authorize(w.users.manager, 'report.profit'), /PERMISSION_DENIED/);
  assert.equal(pos.authorize(w.users.owner, 'report.profit').approvedBy, null);
  // Không tự duyệt cho mình; người duyệt phải có quyền Y với đúng thao tác đó
  assert.throws(() => pos.authorize(w.users.cashier, 'order.void', { userId: w.users.cashier, pin: PINS.cashier }), /không tự duyệt/);
  assert.throws(() => pos.authorize(w.users.stockkeeper, 'receipt.post', { userId: w.users.cashier, pin: PINS.cashier }), /PERMISSION_DENIED/);
  assert.equal(pos.authorize(w.users.stockkeeper, 'receipt.post', { userId: w.users.manager, pin: PINS.manager }).approvedBy, w.users.manager);
  assert.equal(all(pos.db, 'SELECT role FROM users').length, 5);
});
