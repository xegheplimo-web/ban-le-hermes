import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, cashSale, txn, PINS, syncOnce, checkWorldsLedgerSum } from './helpers.ts';
import { one, all } from '../src/db.ts';
import { payosSign } from '../src/payos.ts';
import { verifyAuditChain } from '../src/audit.ts';

afterEach(checkWorldsLedgerSum);

test('hai quầy mất mạng cùng bán "hộp sữa cuối cùng": không trùng đơn, tồn = tổng biến động, có cờ tồn âm', () => {
  const w = makeWorld();
  const last = w.cloud.createProduct({ sku: 'SUA-HOP', name: 'Sữa hộp (còn 1)', sellPrice: 9_000, barcodes: [{ code: '8930000000099' }] });
  w.cloud.setOpeningStock(last, 1_000, 7_000);
  const a = w.newPos('dev-A', 'Q1');
  const b = w.newPos('dev-B', 'Q2');
  a.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  b.openShift({ cashierId: w.users.cashier2, openingCash: 0 });
  assert.equal(a.stockOf(last), 1_000);
  assert.equal(b.stockOf(last), 1_000);

  // Mất mạng: hai quầy không thấy nhau, cùng bán
  a.commitSale(cashSale(w.users.cashier, [{ productId: last, qtyMilli: 1_000 }], 9_000));
  b.commitSale(cashSale(w.users.cashier2, [{ productId: last, qtyMilli: 1_000 }], 9_000));
  assert.equal(a.stockOf(last), 0);
  assert.equal(b.stockOf(last), 0);

  // Có mạng lại, đồng bộ theo thứ tự bất kỳ
  syncOnce(b, w.cloud);
  syncOnce(a, w.cloud);
  syncOnce(b, w.cloud);
  assert.equal(w.cloud.stockOf(last).qtyMilli, -1_000);
  assert.equal(a.stockOf(last), -1_000);
  assert.equal(b.stockOf(last), -1_000);
  assert.equal(one(w.cloud.db, `SELECT COUNT(*) AS n FROM orders`)!.n, 2);
  // Tồn âm nghĩa là sổ đã sai TRƯỚC đó (thực tế trên kệ có 2 hộp) => gắn cờ để kiểm kê, không chặn bán
  assert.equal(w.cloud.anomalies('negative_stock').length, 1);
  // Giá vốn hộp thứ hai ước theo giá nhập gần nhất
  assert.equal(w.cloud.salesSummary().cogs, 14_000);
});

test('mất phản hồi khi đẩy, gửi lại nhiều lần: đám mây áp dụng đúng một lần, tồn hiển thị không cộng trùng', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  for (let i = 0; i < 5; i++) pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));

  const events = pos.pendingEvents();
  w.cloud.push('dev-1', events); // đám mây áp dụng nhưng quầy không nhận được phản hồi
  const again = w.cloud.push('dev-1', events);
  assert.ok(again.results.every((r) => r.status === 'duplicate'));
  syncOnce(pos, w.cloud, { dropAck: true });
  syncOnce(pos, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 15_000);
  assert.equal(pos.stockOf(w.products.milk), 15_000);
  assert.equal(pos.pendingEvents().length, 0);
  assert.equal(one(w.cloud.db, 'SELECT COUNT(*) AS n FROM orders')!.n, 5);
});

test('thiếu sự kiện thì dừng và yêu cầu gửi lại từ đúng seq; seq bị dùng lại thì báo lỗi nghiêm trọng', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));
  const evs = pos.pendingEvents();
  assert.equal(evs.length, 2); // shift.opened + order.completed
  const r = w.cloud.push('dev-1', [evs[1]]);
  assert.equal(r.appliedThroughSeq, 0);
  assert.equal(r.expectedNextSeq, 1);
  w.cloud.push('dev-1', evs);
  const forged = { ...evs[1], eventId: txn() };
  const r2 = w.cloud.push('dev-1', [forged]);
  assert.equal(r2.results[0].reason, 'SEQ_REUSED');
  assert.equal(w.cloud.anomalies('device_seq_reused').length, 1);
  w.cloud.revokeDevice('dev-1');
  assert.throws(() => syncOnce(pos, w.cloud), /DEVICE_NOT_AUTHORIZED/);
});

test('đổi giá trên web khi quầy mất mạng: quầy bán giá cũ (sự thật được ghi nhận), có mạng thì nhận giá mới', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  w.cloud.updateSellPrice(w.products.milk, 33_000);
  pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));
  syncOnce(pos, w.cloud);
  assert.equal(one(pos.db, 'SELECT sell_price FROM products WHERE id = ?', w.products.milk)!.sell_price, 33_000);
  assert.equal(w.cloud.salesSummary().revenue, 32_000);
});

test('giá vốn bình quân gia quyền: nhập 2 đợt khác giá, bán một phần rồi bán hết => giá trị tồn về đúng 0', () => {
  const w = makeWorld();
  const oil = w.cloud.createProduct({ sku: 'DAU-1L', name: 'Dầu ăn 1L', sellPrice: 15_000 });
  const pos = w.newPos('dev-1', 'Q1');
  assert.throws(() => pos.postReceipt({ userId: w.users.stockkeeper, lines: [{ productId: oil, qtyMilli: 10_000, unitCost: 10_000 }] }), /PERMISSION_REQUIRED/);
  const r1 = pos.postReceipt({ userId: w.users.stockkeeper, approver: { userId: w.users.manager, pin: PINS.manager }, lines: [{ productId: oil, qtyMilli: 10_000, unitCost: 10_000 }] });
  pos.postReceipt({ userId: w.users.manager, lines: [{ productId: oil, qtyMilli: 10_000, unitCost: 13_000 }] });
  assert.equal(r1.total, 100_000);
  assert.match(r1.docNo, /^PN-Q1-/);
  assert.throws(() => pos.db.exec(`UPDATE purchase_receipt_lines SET unit_cost = 1`), /IMMUTABLE/);
  syncOnce(pos, w.cloud);
  assert.deepEqual(w.cloud.stockOf(oil), { qtyMilli: 20_000, value: 230_000, avgUnitCost: 11_500 });

  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  pos.commitSale(cashSale(w.users.cashier, [{ productId: oil, qtyMilli: 5_000 }], 75_000));
  syncOnce(pos, w.cloud);
  assert.equal(w.cloud.salesSummary().cogs, 57_500);
  pos.commitSale(cashSale(w.users.cashier, [{ productId: oil, qtyMilli: 15_000 }], 225_000));
  syncOnce(pos, w.cloud);
  assert.deepEqual(w.cloud.stockOf(oil), { qtyMilli: 0, value: 0, avgUnitCost: 13_000 });
  const s = w.cloud.salesSummary();
  assert.equal(s.cogs, 230_000);
  assert.equal(s.grossProfit, 300_000 - 230_000);
});

test('báo cáo khớp sổ gốc: doanh thu thuần đám mây = tổng đơn hoàn tất − tiền hoàn trên các quầy (lệch 0 đồng)', () => {
  const w = makeWorld();
  const a = w.newPos('dev-A', 'Q1');
  const b = w.newPos('dev-B', 'Q2');
  a.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  b.openShift({ cashierId: w.users.cashier2, openingCash: 0 });
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647) % n);
  const items = [w.products.milk, w.products.bread, w.products.rice, w.products.bag];
  const prices: Record<string, number> = { [w.products.milk]: 32_000, [w.products.bread]: 18_500, [w.products.rice]: 36_000, [w.products.bag]: 1_000 };
  for (let i = 0; i < 60; i++) {
    const pos = i % 2 ? a : b;
    const cashier = i % 2 ? w.users.cashier : w.users.cashier2;
    const lines = Array.from({ length: 1 + rnd(3) }, () => {
      const p = items[rnd(items.length)];
      return { productId: p, qtyMilli: p === w.products.rice ? 250 + rnd(2_000) : 1_000 * (1 + rnd(3)) };
    });
    const total = lines.reduce((s, l) => s + Math.floor((prices[l.productId] * l.qtyMilli * 2 + 1000) / 2000), 0);
    const disc = rnd(4) === 0 ? Math.min(1_000, total) : 0;
    const r = pos.commitSale({
      clientTxnId: txn(), cashierId: cashier, lines, orderDiscount: disc,
      payments: total - disc > 0 ? [{ method: 'cash', amount: total - disc, tendered: total - disc }] : [],
      approver: disc ? { userId: w.users.manager, pin: PINS.manager } : undefined,
    });
    if (rnd(5) === 0) {
      const ol = one(pos.db, 'SELECT id, qty_milli FROM order_lines WHERE order_id = ? AND line_no = 1', r.orderId)!;
      pos.createReturn({ clientTxnId: txn(), orderId: r.orderId, userId: w.users.manager, lines: [{ orderLineId: ol.id as string, qtyMilli: ol.qty_milli as number, restock: rnd(2) === 0 }], reason: 'test' });
    } else if (rnd(7) === 0) {
      pos.voidOrder({ orderId: r.orderId, userId: w.users.manager, reason: 'test' });
    }
    if (rnd(6) === 0) syncOnce(pos, w.cloud);
  }
  syncOnce(a, w.cloud);
  syncOnce(b, w.cloud);
  syncOnce(a, w.cloud); // quầy A chỉ thấy đơn của quầy B sau lần kéo kế tiếp (nhất quán sau)
  const local = (pos: typeof a) => {
    const sales = one(pos.db, `SELECT COALESCE(SUM(total), 0) AS v FROM orders WHERE status = 'completed'`)!.v as number;
    const refunds = one(pos.db, `SELECT COALESCE(SUM(refund_total), 0) AS v FROM returns`)!.v as number;
    return sales - refunds;
  };
  const s = w.cloud.salesSummary();
  assert.equal(s.netRevenue, local(a) + local(b));
  // Tồn mỗi mặt hàng trên đám mây = tồn đầu + tổng biến động mọi quầy
  for (const p of [w.products.milk, w.products.bread, w.products.rice]) {
    const ledger = one(w.cloud.db, 'SELECT SUM(qty_delta_milli) AS q FROM ledger WHERE product_id = ?', p)!.q as number;
    assert.equal(w.cloud.stockOf(p).qtyMilli, ledger);
    assert.equal(a.stockOf(p), ledger);
    assert.equal(b.stockOf(p), ledger);
  }
  assert.ok(verifyAuditChain(a.db).ok && verifyAuditChain(b.db).ok);
});

test('kiểm kê trong lúc vẫn bán: chênh lệch tính theo tồn TẠI LÚC ĐẾM, quầy và đám mây ra cùng một số', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  w.clock.advance(60_000);
  const st = pos.startStocktake({ userId: w.users.stockkeeper });
  pos.countStocktakeLine({ stocktakeId: st, productId: w.products.milk, countedQtyMilli: 15_000, userId: w.users.stockkeeper });
  w.clock.advance(60_000);
  pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 2_000 }], 64_000)); // bán sau khi đã đếm
  w.clock.advance(60_000);
  assert.throws(() => pos.postStocktake({ stocktakeId: st, userId: w.users.stockkeeper }), /PERMISSION_DENIED/);
  const deltas = pos.postStocktake({ stocktakeId: st, userId: w.users.manager });
  assert.deepEqual(deltas, [{ productId: w.products.milk, deltaMilli: -5_000 }]);
  assert.equal(pos.stockOf(w.products.milk), 13_000);
  syncOnce(pos, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 13_000);
  assert.equal(pos.stockOf(w.products.milk), 13_000);
  assert.equal(w.cloud.anomalies('stocktake_recomputed').length, 0);
});

test('kiểm kê: đơn xảy ra TRƯỚC mốc đếm nhưng đồng bộ SAU — vẫn ghi sổ, tự bù stocktake_correction, tồn giữ đúng số đếm', () => {
  const w = makeWorld();
  const posA = w.newPos('dev-A', 'Q1');
  const posB = w.newPos('dev-B', 'Q2');
  posA.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  posB.openShift({ cashierId: w.users.cashier2, openingCash: 0 });

  // Quầy B bán 1 sữa lúc T1 nhưng mất mạng — sự kiện chưa tới đám mây
  w.clock.advance(60_000);
  posB.commitSale(cashSale(w.users.cashier2, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));

  // Quầy A kiểm kê lúc T2 > T1: thực tế trên kệ còn 19 (hộp B vừa bán đã mất);
  // màn hình quầy A chưa biết đơn của B nên vẫn hiện 20
  w.clock.advance(60_000);
  const st = posA.startStocktake({ userId: w.users.stockkeeper });
  posA.countStocktakeLine({ stocktakeId: st, productId: w.products.milk, countedQtyMilli: 19_000, userId: w.users.stockkeeper });
  w.clock.advance(60_000);
  const deltas = posA.postStocktake({ stocktakeId: st, userId: w.users.manager });
  assert.deepEqual(deltas, [{ productId: w.products.milk, deltaMilli: -1_000 }]);
  syncOnce(posA, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 19_000);

  // Đơn của B tới đám mây SAU phiếu kiểm kê (occurred_at <= counted_at):
  // số đếm đã phản ánh hộp mất => tồn phải giữ 19, không tụt còn 18
  syncOnce(posB, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 19_000);
  const corr = all(w.cloud.db, `SELECT * FROM ledger WHERE kind = 'stocktake_correction' AND product_id = ?`, w.products.milk);
  assert.equal(corr.length, 1);
  assert.equal(corr[0].qty_delta_milli, 1_000);
  assert.equal(corr[0].ref_id, st);
  const late = w.cloud.anomalies('late_event_after_stocktake');
  assert.equal(late.length, 1);
  assert.equal(late[0].severity, 'warn');
  // Quầy A kéo về tồn đúng sau lần đồng bộ kế tiếp
  syncOnce(posA, w.cloud);
  assert.equal(posA.stockOf(w.products.milk), 19_000);
});

test('kiểm kê: nhiều mốc liên tiếp — biến động đến muộn bù theo mốc GẦN NHẤT, tồn hội tụ về lần đếm mới nhất', () => {
  const w = makeWorld();
  const posA = w.newPos('dev-A', 'Q1');
  const posB = w.newPos('dev-B', 'Q2');
  posA.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  posB.openShift({ cashierId: w.users.cashier2, openingCash: 0 });

  // Kiểm kê 1 lúc T1: đếm 19.5 (thiếu 0.5 so với sổ 20)
  w.clock.advance(60_000);
  const st1 = posA.startStocktake({ userId: w.users.stockkeeper });
  posA.countStocktakeLine({ stocktakeId: st1, productId: w.products.milk, countedQtyMilli: 19_500, userId: w.users.stockkeeper });
  w.clock.advance(60_000);
  posA.postStocktake({ stocktakeId: st1, userId: w.users.manager });
  syncOnce(posA, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 19_500);

  // Bán 1 sữa lúc T2 (T1 < T2 < T3), chưa đồng bộ
  w.clock.advance(60_000);
  posB.commitSale(cashSale(w.users.cashier2, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));

  // Kiểm kê 2 lúc T3: thực tế 18.5 (19.5 đã đếm − 1 đã bán); quầy A thấy 19.5 theo sổ đám mây
  w.clock.advance(60_000);
  const st2 = posA.startStocktake({ userId: w.users.stockkeeper });
  posA.countStocktakeLine({ stocktakeId: st2, productId: w.products.milk, countedQtyMilli: 18_500, userId: w.users.stockkeeper });
  w.clock.advance(60_000);
  posA.postStocktake({ stocktakeId: st2, userId: w.users.manager });
  syncOnce(posA, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 18_500);

  // Đơn của B (occurred_at = T2 <= T3) đến muộn: bù theo mốc gần nhất là st2
  syncOnce(posB, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 18_500);
  const corr = all(w.cloud.db, `SELECT * FROM ledger WHERE kind = 'stocktake_correction' AND product_id = ?`, w.products.milk);
  assert.equal(corr.length, 1);
  assert.equal(corr[0].qty_delta_milli, 1_000);
  assert.equal(corr[0].ref_id, st2);
});

test('kiểm kê: biến động xảy ra SAU mốc đếm (đến đúng lúc, không muộn) không bị bù', () => {
  const w = makeWorld();
  const posA = w.newPos('dev-A', 'Q1');
  const posB = w.newPos('dev-B', 'Q2');
  posA.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  posB.openShift({ cashierId: w.users.cashier2, openingCash: 0 });

  w.clock.advance(60_000);
  const st = posA.startStocktake({ userId: w.users.stockkeeper });
  posA.countStocktakeLine({ stocktakeId: st, productId: w.products.milk, countedQtyMilli: 19_000, userId: w.users.stockkeeper });
  w.clock.advance(60_000);
  posA.postStocktake({ stocktakeId: st, userId: w.users.manager });
  syncOnce(posA, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 19_000);

  // Bán SAU lúc đếm (occurred_at > counted_at): trừ kho bình thường, không dòng bù, không cờ
  w.clock.advance(60_000);
  posB.commitSale(cashSale(w.users.cashier2, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));
  syncOnce(posB, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 18_000);
  assert.equal(one(w.cloud.db, `SELECT COUNT(*) AS n FROM ledger WHERE kind = 'stocktake_correction'`)!.n, 0);
  assert.equal(w.cloud.anomalies('late_event_after_stocktake').length, 0);
});

test('kiểm kê: đám mây biết đơn mà quầy chưa kéo — stocktake_recomputed mức warn, chênh theo sổ đám mây', () => {
  const w = makeWorld();
  const posA = w.newPos('dev-A', 'Q1');
  const posB = w.newPos('dev-B', 'Q2');
  posA.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  posB.openShift({ cashierId: w.users.cashier2, openingCash: 0 });

  // Bán 1 sữa ở quầy B và đồng bộ — đám mây còn 19, quầy A chưa biết (chưa kéo)
  w.clock.advance(60_000);
  posB.commitSale(cashSale(w.users.cashier2, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));
  syncOnce(posB, w.cloud);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 19_000);

  // Quầy A đếm thực tế 18 (thiếu thêm 1 so với 19) lúc T2; màn hình quầy vẫn hiện 20
  w.clock.advance(60_000);
  const st = posA.startStocktake({ userId: w.users.stockkeeper });
  posA.countStocktakeLine({ stocktakeId: st, productId: w.products.milk, countedQtyMilli: 18_000, userId: w.users.stockkeeper });
  w.clock.advance(60_000);
  posA.postStocktake({ stocktakeId: st, userId: w.users.manager });
  syncOnce(posA, w.cloud);

  // Đám mây tính lại: asOf(T2) = 19 (đã trừ đơn B) => delta = -1, khác posDelta = -2 => warn
  const rec = w.cloud.anomalies('stocktake_recomputed');
  assert.equal(rec.length, 1);
  assert.equal(rec[0].severity, 'warn');
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, 18_000);
});

test('chuyển khoản QR: chỉ ghi "đã nhận" khi webhook có chữ ký hợp lệ, đúng số tiền; thiếu xác nhận thì bị chặn ở cả code lẫn CSDL', () => {
  const w = makeWorld();
  const KEY = 'checksum-key-test';
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const clientTxnId = txn();
  const intent = w.cloud.createPaymentIntent({ clientTxnId, amount: 64_000 });
  pos.recordIntent(intent);
  const cmd = { clientTxnId, cashierId: w.users.cashier, lines: [{ productId: w.products.milk, qtyMilli: 2_000 }], payments: [{ method: 'transfer_qr' as const, amount: 64_000, intentId: intent.id }] };
  assert.throws(() => pos.commitSale(cmd), /PAYMENT_NOT_VERIFIED/);

  // Webhook giả mạo (sai chữ ký) không làm thay đổi gì
  const data = { orderCode: intent.orderCode, amount: 64_000, description: 'TT ' + intent.orderCode, accountNumber: '0123456789', reference: 'FT2631400001', transactionDateTime: '2026-11-10 09:15:00', currency: 'VND', paymentLinkId: 'pl_1', code: '00', desc: 'Thành công', counterAccountBankId: '', counterAccountBankName: '', counterAccountName: '', counterAccountNumber: '', virtualAccountName: '', virtualAccountNumber: '' };
  assert.equal(w.cloud.handlePayosWebhook({ code: '00', desc: 'success', success: true, data, signature: payosSign(data, 'wrong-key') }, KEY).result, 'BAD_SIGNATURE');
  assert.equal(w.cloud.getIntent(intent.id).status, 'created');
  // Sai số tiền
  const wrong = { ...data, amount: 6_400 };
  assert.equal(w.cloud.handlePayosWebhook({ code: '00', desc: 'success', success: true, data: wrong, signature: payosSign(wrong, KEY) }, KEY).result, 'AMOUNT_MISMATCH');
  // Hợp lệ
  const ok = { code: '00', desc: 'success', success: true, data, signature: payosSign(data, KEY) };
  assert.equal(w.cloud.handlePayosWebhook(ok, KEY).result, 'VERIFIED');
  assert.equal(w.cloud.handlePayosWebhook(ok, KEY).result, 'DUPLICATE');
  pos.recordIntent(w.cloud.getIntent(intent.id));
  const r = pos.commitSale(cmd);
  const pay = one(pos.db, 'SELECT * FROM payments WHERE order_id = ?', r.orderId)!;
  assert.equal(pay.verification, 'provider_verified');
  assert.equal(pay.provider_ref, 'FT2631400001');

  // Lớp CSDL: kể cả code bị lỗi cũng không chèn được "đã xác minh" khi chưa có xác nhận
  assert.throws(() => pos.db.exec(`INSERT INTO payments (id, order_id, method, amount, verification, created_at)
    VALUES ('x', '${r.orderId}', 'transfer_qr', 1000, 'provider_verified', 'now')`), /PAYMENT_NOT_VERIFIED/);
  assert.throws(() => pos.db.exec(`INSERT INTO payments (id, order_id, method, amount, verification, attested_by, created_at)
    VALUES ('y', '${r.orderId}', 'transfer_manual', 1000, 'manager_attested', '${w.users.cashier}', 'now')`), /PERMISSION_REQUIRED/);
});

test('chuyển khoản xác nhận thủ công: cần quản lý, đơn mang trạng thái riêng, đám mây đưa vào danh sách chờ đối soát', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const base = { cashierId: w.users.cashier, lines: [{ productId: w.products.bread, qtyMilli: 1_000 }] };
  assert.throws(() => pos.commitSale({ ...base, clientTxnId: txn(), payments: [{ method: 'transfer_manual', amount: 18_500, attestedBy: { userId: w.users.cashier2, pin: PINS.cashier2 } }] }), /PERMISSION_DENIED/);
  const r = pos.commitSale({ ...base, clientTxnId: txn(), payments: [{ method: 'transfer_manual', amount: 18_500, attestedBy: { userId: w.users.manager, pin: PINS.manager } }] });
  assert.equal(one(pos.db, 'SELECT payment_status FROM orders WHERE id = ?', r.orderId)!.payment_status, 'paid_manual');
  syncOnce(pos, w.cloud);
  assert.equal(w.cloud.anomalies('manual_transfer_unverified').length, 1);

  // Khách đã chuyển khoản nhưng thu ngân lại thu tiền mặt => tiền về không gắn đơn, đối soát phát hiện
  const KEY = 'k';
  const it = w.cloud.createPaymentIntent({ clientTxnId: txn(), amount: 18_500 });
  const d = { orderCode: it.orderCode, amount: 18_500, reference: 'FT1', code: '00', desc: 'Thành công' };
  w.cloud.handlePayosWebhook({ code: '00', desc: 'success', success: true, data: d, signature: payosSign(d, KEY) }, KEY);
  assert.deepEqual(w.cloud.reconcilePayments().map((o) => o.amount), [18_500]);
});

test('nhật ký kiểm toán: sửa lén bằng cách vô hiệu trigger vẫn bị phát hiện qua chuỗi băm', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));
  pos.commitSale(cashSale(w.users.cashier, [{ productId: w.products.milk, qtyMilli: 1_000 }], 32_000));
  assert.ok(verifyAuditChain(pos.db).ok);
  pos.db.exec('DROP TRIGGER trg_audit_no_update');
  pos.db.exec(`UPDATE audit_log SET details = '{"total":1}' WHERE seq = 2`);
  assert.deepEqual(verifyAuditChain(pos.db), { ok: false, brokenAtSeq: 2 });
  assert.ok(all(pos.db, 'SELECT * FROM audit_log').length >= 3);
});
