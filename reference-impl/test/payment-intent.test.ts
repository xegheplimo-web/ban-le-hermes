import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeWorld, txn, type World, checkWorldsLedgerSum } from './helpers.ts';
import { PosStore } from '../src/pos.ts';
import { payosSign } from '../src/payos.ts';
import { one } from '../src/db.ts';

afterEach(checkWorldsLedgerSum);

const KEY = 'checksum-key-test';

function payosData(orderCode: number, amount: number) {
  return {
    orderCode, amount, description: 'TT ' + orderCode, accountNumber: '0123456789',
    reference: 'FT' + orderCode, transactionDateTime: '2026-11-10 09:15:00', currency: 'VND',
    paymentLinkId: 'pl_1', code: '00', desc: 'Thành công',
    counterAccountBankId: '', counterAccountBankName: '', counterAccountName: '',
    counterAccountNumber: '', virtualAccountName: '', virtualAccountNumber: '',
  };
}

/** Tạo intent trên đám mây, xác minh bằng webhook có chữ ký hợp lệ, ghi về quầy. */
function verifiedIntent(w: World, pos: PosStore, clientTxnId: string, amount: number) {
  const intent = w.cloud.createPaymentIntent({ clientTxnId, amount });
  const data = payosData(intent.orderCode, amount);
  const res = w.cloud.handlePayosWebhook(
    { code: '00', desc: 'success', success: true, data, signature: payosSign(data, KEY) }, KEY);
  assert.equal(res.result, 'VERIFIED');
  pos.recordIntent(w.cloud.getIntent(intent.id));
  return intent;
}

test('P0-1: một intent chỉ thanh toán được MỘT đơn — đơn thứ hai dùng lại intent phải bị chặn', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });

  // Intent 32.000đ đã xác minh, gắn với giỏ clientTxnId-A
  const txnA = txn();
  const intent = verifiedIntent(w, pos, txnA, 32_000);

  // Đơn A: giỏ txnA trả bằng QR — hợp lệ
  pos.commitSale({
    clientTxnId: txnA, cashierId: w.users.cashier,
    lines: [{ productId: w.products.milk, qtyMilli: 1_000 }],
    payments: [{ method: 'transfer_qr', amount: 32_000, intentId: intent.id }],
  });

  // Đơn B: giỏ KHÁC, vẫn dùng intent đó — phải bị chặn
  assert.throws(() => pos.commitSale({
    clientTxnId: txn(), cashierId: w.users.cashier,
    lines: [{ productId: w.products.milk, qtyMilli: 1_000 }],
    payments: [{ method: 'transfer_qr', amount: 32_000, intentId: intent.id }],
  }), /PAYMENT_INTENT_USED/);

  assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM orders')!.n, 1);
  assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM payments WHERE intent_id = ?', intent.id)!.n, 1);
});

test('P0-1: intent của giỏ khác (client_txn_id không khớp) bị chặn', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });

  // Intent đã xác minh nhưng thuộc một giỏ khác (client_txn_id ngẫu nhiên ≠ giỏ đang bán)
  const intent = verifiedIntent(w, pos, txn(), 32_000);
  assert.throws(() => pos.commitSale({
    clientTxnId: txn(), cashierId: w.users.cashier,
    lines: [{ productId: w.products.milk, qtyMilli: 1_000 }],
    payments: [{ method: 'transfer_qr', amount: 32_000, intentId: intent.id }],
  }), /PAYMENT_INTENT_MISMATCH/);
  assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM orders')!.n, 0);
  assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM payments')!.n, 0);
});

test('P0-1: hai yêu cầu đồng thời cùng một intent — chỉ một được chấp nhận', () => {
  const w = makeWorld();
  const posA = w.newPos('dev-1', 'Q1');
  posA.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const txnA = txn();
  const intent = verifiedIntent(w, posA, txnA, 32_000);

  // Kết nối CSDL thứ hai tới CÙNG file — mô phỏng request song song từ tiến trình khác
  const posB = new PosStore({
    path: join(w.dir, 'dev-1.db'), storeId: 'store-1', deviceId: 'dev-1', devicePrefix: 'Q1', clock: w.clock.now,
  });
  try {
    posA.commitSale({
      clientTxnId: txnA, cashierId: w.users.cashier,
      lines: [{ productId: w.products.milk, qtyMilli: 1_000 }],
      payments: [{ method: 'transfer_qr', amount: 32_000, intentId: intent.id }],
    });
    assert.throws(() => posB.commitSale({
      clientTxnId: txn(), cashierId: w.users.cashier,
      lines: [{ productId: w.products.milk, qtyMilli: 1_000 }],
      payments: [{ method: 'transfer_qr', amount: 32_000, intentId: intent.id }],
    }), /PAYMENT_INTENT_USED/);
    assert.equal(one(posA.db, 'SELECT COUNT(*) AS n FROM orders')!.n, 1);
    assert.equal(one(posA.db, 'SELECT COUNT(*) AS n FROM payments WHERE intent_id = ?', intent.id)!.n, 1);
  } finally {
    posB.close();
  }
});

test('P0-1: intent đã gắn với đơn khác bị chặn ở cả tầng ứng dụng lẫn tầng CSDL', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const txnA = txn();
  const intent = verifiedIntent(w, pos, txnA, 32_000);
  const r = pos.commitSale({
    clientTxnId: txnA, cashierId: w.users.cashier,
    lines: [{ productId: w.products.milk, qtyMilli: 1_000 }],
    payments: [{ method: 'transfer_qr', amount: 32_000, intentId: intent.id }],
  });

  // Tầng CSDL: chèn tay payment thứ hai dùng cùng intent (code lỗi / race liên tiến trình)
  // — UNIQUE index ux_payments_intent phải chặn dù trigger im lặng
  assert.throws(() => pos.db.exec(
    `INSERT INTO payments (id, order_id, method, amount, verification, intent_id, created_at)
     VALUES ('pay-x', '${r.orderId}', 'transfer_qr', 32000, 'provider_verified', '${intent.id}', 'now')`,
  ), /UNIQUE|PAYMENT_NOT_VERIFIED/);

  // Và trên một đơn KHÁC cũng vậy: đơn tiền mặt rồi chèn payment QR trỏ intent đã dùng
  const r2 = pos.commitSale({
    clientTxnId: txn(), cashierId: w.users.cashier,
    lines: [{ productId: w.products.bread, qtyMilli: 1_000 }],
    payments: [{ method: 'cash', amount: 18_500, tendered: 18_500 }],
  });
  assert.throws(() => pos.db.exec(
    `INSERT INTO payments (id, order_id, method, amount, verification, intent_id, created_at)
     VALUES ('pay-y', '${r2.orderId}', 'transfer_qr', 32000, 'provider_verified', '${intent.id}', 'now')`,
  ), /UNIQUE|PAYMENT_NOT_VERIFIED/);

  // Trigger cũng chặn intent CHƯA dùng nhưng thuộc giỏ khác: intent2 verified cho txnC,
  // gắn vào đơn r2 (client_txn_id = txnB) => client_txn_id không khớp => PAYMENT_NOT_VERIFIED
  const intent2 = verifiedIntent(w, pos, txn(), 18_500);
  assert.throws(() => pos.db.exec(
    `INSERT INTO payments (id, order_id, method, amount, verification, intent_id, created_at)
     VALUES ('pay-z', '${r2.orderId}', 'transfer_qr', 18500, 'provider_verified', '${intent2.id}', 'now')`,
  ), /PAYMENT_NOT_VERIFIED/);
});

test('P0-1: cùng một intent xuất hiện hai lần trong một đơn cũng bị chặn', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const txnA = txn();
  const intent = verifiedIntent(w, pos, txnA, 32_000);

  // Đơn 64.000đ (2 sữa) định trả bằng HAI dòng QR cùng một intent 32.000đ
  assert.throws(() => pos.commitSale({
    clientTxnId: txnA, cashierId: w.users.cashier,
    lines: [{ productId: w.products.milk, qtyMilli: 2_000 }],
    payments: [
      { method: 'transfer_qr', amount: 32_000, intentId: intent.id },
      { method: 'transfer_qr', amount: 32_000, intentId: intent.id },
    ],
  }), /PAYMENT_INTENT_USED/);
  assert.equal(one(pos.db, 'SELECT COUNT(*) AS n FROM orders')!.n, 0);
});
