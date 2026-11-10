import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, cashSale, PINS, syncOnce, checkWorldsLedgerSum } from './helpers.ts';
import { one } from '../src/db.ts';

afterEach(checkWorldsLedgerSum);

// Mã GTIN-13 hợp lệ (số kiểm tra mod-10): 8930000007773, 8930000005557, 8930000008886, 8930000006660.
// 8930000007774 sai số kiểm tra (đúng phải là 3). '2000123' là mã nội bộ tự in tem (tiền tố 2).

test('thêm nhanh: thu ngân không có quản lý duyệt → PERMISSION_REQUIRED; có PIN quản lý → origin=quick_add, quét được ngay, outbox có product.quick_added', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  const args = { userId: w.users.cashier, barcode: '8930000007773', name: 'Nước mắm Phú Quốc 650ml', sellPrice: 45_000 };

  assert.throws(() => pos.quickAddProduct(args), /PERMISSION_REQUIRED/);
  // Người duyệt không có quyền Y (thu ngân khác) → PERMISSION_DENIED
  assert.throws(() => pos.quickAddProduct({ ...args, approver: { userId: w.users.cashier2, pin: PINS.cashier2 } }), /PERMISSION_DENIED/);

  const r = pos.quickAddProduct({ ...args, approver: { userId: w.users.manager, pin: PINS.manager } });
  const p = one(pos.db, 'SELECT * FROM products WHERE id = ?', r.productId)!;
  assert.equal(p.origin, 'quick_add');
  assert.equal(p.name, 'Nước mắm Phú Quốc 650ml');
  assert.equal(p.sell_price, 45_000);
  const hit = pos.lookupBarcode('8930000007773')!;
  assert.equal(hit.product.id, r.productId);
  assert.equal(hit.qtyMilli, 1000);
  assert.equal(
    one(pos.db, `SELECT COUNT(*) AS n FROM outbox WHERE event_type = 'product.quick_added' AND aggregate_id = ?`, r.productId)!.n,
    1,
  );
});

test('mã vạch: 13 số sai số kiểm tra → INVALID_BARCODE; mã nội bộ bắt đầu bằng 2 (hàng cân, tự in tem) được chấp nhận', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  const base = { userId: w.users.cashier, name: 'Hàng thêm nhanh', sellPrice: 10_000, approver: { userId: w.users.manager, pin: PINS.manager } };

  assert.throws(() => pos.quickAddProduct({ ...base, barcode: '8930000007774' }), /INVALID_BARCODE/);
  assert.throws(() => pos.quickAddProduct({ ...base, barcode: '893000000777' }), /INVALID_BARCODE/);
  assert.throws(() => pos.quickAddProduct({ ...base, barcode: '893000000777A' }), /INVALID_BARCODE/);

  const r = pos.quickAddProduct({ ...base, barcode: '2000123' });
  assert.equal(pos.lookupBarcode('2000123')!.product.id, r.productId);
});

test('đám mây áp dụng product.quick_added: mã chưa có → tạo hàng needs_review và gắn mã; mã đã thuộc hàng khác → vẫn tạo hàng, không gắn mã, bất thường barcode_conflict warn', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  const mgr = { userId: w.users.manager, pin: PINS.manager };

  // Mã vạch chưa có trên đám mây → tạo hàng chờ duyệt và gắn mã
  const ok = pos.quickAddProduct({ userId: w.users.cashier, approver: mgr, barcode: '8930000005557', name: 'Mì gói Hảo Hảo', sellPrice: 4_500 });
  syncOnce(pos, w.cloud);
  const cp = one(w.cloud.db, 'SELECT * FROM products WHERE id = ?', ok.productId)!;
  assert.equal(cp.needs_review, 1);
  assert.equal(one(w.cloud.db, 'SELECT product_id FROM barcodes WHERE code = ?', '8930000005557')!.product_id, ok.productId);

  // Mã vạch đã thuộc hàng tạo trên web trong lúc quầy mất mạng (quầy chưa kéo về nên vẫn thêm nhanh được)
  const web = w.cloud.createProduct({ sku: 'WEB-1', name: 'Hàng tạo trên web', sellPrice: 20_000, barcodes: [{ code: '8930000008886' }] });
  const conflict = pos.quickAddProduct({ userId: w.users.cashier, approver: mgr, barcode: '8930000008886', name: 'Hàng thêm nhanh trùng mã', sellPrice: 21_000 });
  syncOnce(pos, w.cloud);

  // Vẫn tạo hàng (để các đơn bán món đó có chỗ ghi), needs_review, nhưng KHÔNG gắn mã
  const cp2 = one(w.cloud.db, 'SELECT * FROM products WHERE id = ?', conflict.productId)!;
  assert.equal(cp2.needs_review, 1);
  assert.equal(one(w.cloud.db, 'SELECT product_id FROM barcodes WHERE code = ?', '8930000008886')!.product_id, web);
  const an = w.cloud.anomalies('barcode_conflict');
  assert.equal(an.length, 1);
  assert.equal(an[0].severity, 'warn');
  assert.equal(an[0].ref_id, conflict.productId);
  // Quầy kéo về: mã vạch giờ trỏ về hàng trên web, khớp sự thật đám mây
  assert.equal(pos.lookupBarcode('8930000008886')!.product.id, web);
});

test('bán món thêm nhanh khi mất mạng rồi đồng bộ: đơn ghi nhận đúng trên đám mây', () => {
  const w = makeWorld();
  const pos = w.newPos('dev-1', 'Q1');
  pos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  const qa = pos.quickAddProduct({
    userId: w.users.cashier,
    approver: { userId: w.users.manager, pin: PINS.manager },
    barcode: '8930000006660',
    name: 'Trứng gà ta',
    sellPrice: 30_000,
  });
  // Mất mạng: bán luôn, sự kiện nằm trong outbox chờ đồng bộ
  const sale = pos.commitSale(cashSale(w.users.cashier, [{ productId: qa.productId, qtyMilli: 2_000, barcode: '8930000006660' }], 60_000));
  syncOnce(pos, w.cloud);

  const order = one(w.cloud.db, 'SELECT * FROM orders WHERE id = ?', sale.orderId)!;
  assert.equal(order.total, 60_000);
  const sl = one(w.cloud.db, 'SELECT sl.*, p.name AS product_name FROM sale_lines sl JOIN products p ON p.id = sl.product_id WHERE sl.order_id = ?', sale.orderId)!;
  assert.equal(sl.product_id, qa.productId);
  assert.equal(sl.product_name, 'Trứng gà ta');
  assert.equal(sl.qty_milli, 2_000);
  const pay = one(w.cloud.db, 'SELECT method, amount, verification FROM payments WHERE order_id = ?', sale.orderId)!;
  assert.equal(pay.method, 'cash');
  assert.equal(pay.amount, 60_000);
  // Hàng thêm nhanh được áp dụng trước đơn (theo device_seq) nên sổ kho ghi nhận được
  assert.equal(w.cloud.stockOf(qa.productId).qtyMilli, -2_000);
  assert.equal(w.cloud.salesSummary().revenue, 60_000);
});
