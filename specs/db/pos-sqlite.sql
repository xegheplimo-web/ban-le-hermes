-- =====================================================================
-- CSDL CỤC BỘ TẠI QUẦY (SQLite, chế độ WAL)
-- Nguồn sự thật cho mọi giao dịch phát sinh tại quầy cho tới khi đám mây xác nhận.
-- Bản cài đặt mẫu (reference-impl) nạp trực tiếp file này, nên spec và code không lệch nhau.
--
-- Quy ước bắt buộc:
--   * Tiền: INTEGER, đơn vị đồng. Không dùng số thực cho tiền.
--   * Số lượng: INTEGER phần nghìn (qty_milli). 1 cái = 1000; 0,25 kg = 250.
--   * Khóa chính: UUIDv7 dạng TEXT, sinh tại máy (không cần mạng, có thứ tự thời gian).
--   * Thời gian: TEXT ISO-8601 UTC ('2026-11-10T15:20:00.000Z'). Giao diện hiển thị theo Asia/Ho_Chi_Minh.
--   * Chứng từ đã chốt KHÔNG sửa, KHÔNG xóa. Sai thì lập chứng từ đảo (hủy đơn, trả hàng, điều chỉnh).
--   * PRAGMA bắt buộc khi mở: journal_mode=WAL, synchronous=FULL, foreign_keys=ON, busy_timeout=5000.
-- =====================================================================

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------
-- Cấu hình máy và trạng thái đồng bộ
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,          -- store_id, device_id, device_prefix, schema_version, tax_mode...
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_state (
  key   TEXT PRIMARY KEY,          -- pull_cursor, server_applied_seq, last_push_at, last_pull_at
  value TEXT NOT NULL
);

-- Số chứng từ tăng dần theo tiền tố + ngày (Q1-261110-0042)
CREATE TABLE IF NOT EXISTS doc_sequences (
  prefix TEXT PRIMARY KEY,         -- 'HD-Q1-261110', 'TH-Q1-261110', 'PN-Q1-261110'
  last   INTEGER NOT NULL
);

-- ---------------------------------------------------------------------
-- Danh mục (đám mây là nơi ghi chính; quầy nhận về qua pull)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  role      TEXT NOT NULL CHECK (role IN ('owner','manager','cashier','stockkeeper','accountant')),
  pin_hash  TEXT,                  -- 'scrypt$<saltHex>$<hashHex>'; NULL = không đăng nhập quầy
  failed_pin_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  active    INTEGER NOT NULL DEFAULT 1,
  version   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS products (
  id          TEXT PRIMARY KEY,
  sku         TEXT,
  name        TEXT NOT NULL,
  unit        TEXT NOT NULL DEFAULT 'cái',
  sell_price  INTEGER NOT NULL CHECK (sell_price >= 0),
  cost_hint   INTEGER,             -- giá vốn bình quân gần nhất do đám mây gửi về, chỉ để tham khảo
  is_weighed  INTEGER NOT NULL DEFAULT 0,
  track_stock INTEGER NOT NULL DEFAULT 1,
  active      INTEGER NOT NULL DEFAULT 1,
  origin      TEXT NOT NULL DEFAULT 'cloud' CHECK (origin IN ('cloud','quick_add')),
  version     INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_products_sku ON products(sku) WHERE sku IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_products_name ON products(name);

-- Một sản phẩm có nhiều mã vạch; mã thùng/lốc quy đổi ra số lượng
CREATE TABLE IF NOT EXISTS barcodes (
  code       TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  qty_milli  INTEGER NOT NULL DEFAULT 1000 CHECK (qty_milli > 0)   -- mã thùng 24 lon = 24000
);
CREATE INDEX IF NOT EXISTS ix_barcodes_product ON barcodes(product_id);

-- Số dư tồn theo đám mây ở lần kéo gần nhất.
-- Tồn hiển thị = stock_server.qty_milli + tổng biến động cục bộ có device_seq > sync_state.server_applied_seq
CREATE TABLE IF NOT EXISTS stock_server (
  product_id TEXT PRIMARY KEY REFERENCES products(id),
  qty_milli  INTEGER NOT NULL,
  pulled_at  TEXT NOT NULL
);

-- Danh mục mã chỉ tiêu cho Hermes (bản sao catalog.fact_labels trên đám mây, nhận về qua pull).
-- Cổng điền số tra mã/nhãn tại đây — không quét số tự do bằng JS. Xuất bản qua publishFactCatalog:
-- thiếu mã hợp đồng thì không ghi (miss = không xuất bản).
CREATE TABLE IF NOT EXISTS fact_catalog (
  code    TEXT PRIMARY KEY,
  label   TEXT NOT NULL UNIQUE,
  unit    TEXT NOT NULL DEFAULT 'đ',
  version INTEGER NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------------
-- Ca thu ngân và quỹ tiền mặt
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shifts (
  id            TEXT PRIMARY KEY,
  cashier_id    TEXT NOT NULL REFERENCES users(id),
  status        TEXT NOT NULL CHECK (status IN ('open','closed')),
  opening_cash  INTEGER NOT NULL CHECK (opening_cash >= 0),
  opened_at     TEXT NOT NULL,
  expected_cash INTEGER,           -- tính khi chốt ca
  counted_cash  INTEGER,           -- thu ngân đếm thực tế
  difference    INTEGER,           -- counted - expected (âm = thiếu quỹ)
  closed_at     TEXT,
  closed_by     TEXT REFERENCES users(id),
  close_note    TEXT,
  device_seq_open  INTEGER,
  device_seq_close INTEGER
);
-- Mỗi máy chỉ có tối đa một ca đang mở
CREATE UNIQUE INDEX IF NOT EXISTS ux_one_open_shift ON shifts(status) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS cash_movements (
  id         TEXT PRIMARY KEY,
  shift_id   TEXT NOT NULL REFERENCES shifts(id),
  kind       TEXT NOT NULL CHECK (kind IN ('in','out')),   -- nộp thêm quỹ / chi từ quỹ
  amount     INTEGER NOT NULL CHECK (amount > 0),
  reason     TEXT NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id),
  approved_by TEXT REFERENCES users(id),
  device_seq INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- Giỏ hàng: chưa phải đơn, không ảnh hưởng tồn
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cart_draft (           -- tự lưu giỏ đang bán để khôi phục khi mất điện
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  client_txn_id TEXT NOT NULL,
  data       TEXT NOT NULL,                        -- JSON giỏ hàng
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS held_carts (           -- "giữ đơn"
  id         TEXT PRIMARY KEY,
  label      TEXT,
  data       TEXT NOT NULL,
  held_by    TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- Thanh toán chuyển khoản QR: ý định thanh toán tạo qua đám mây (payOS)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payment_intents (
  id            TEXT PRIMARY KEY,
  client_txn_id TEXT NOT NULL,                     -- gắn với giỏ đang thanh toán
  amount        INTEGER NOT NULL CHECK (amount > 0),
  provider      TEXT NOT NULL DEFAULT 'payos',
  provider_order_code INTEGER,                     -- payOS yêu cầu orderCode dạng số
  qr_payload    TEXT,
  status        TEXT NOT NULL CHECK (status IN ('created','paid_verified','expired','cancelled')),
  provider_ref  TEXT,                              -- mã giao dịch ngân hàng (reference)
  verified_at   TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_intents_txn ON payment_intents(client_txn_id);

-- ---------------------------------------------------------------------
-- Đơn bán: chỉ tạo khi thanh toán xong. Không có "đơn nháp" trong bảng này.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS orders (
  id             TEXT PRIMARY KEY,
  client_txn_id  TEXT NOT NULL UNIQUE,            -- khóa chống trùng: bấm lặp/gửi lại không tạo đơn mới
  payload_hash   TEXT NOT NULL,                   -- cùng khóa nhưng khác nội dung => lỗi xung đột
  doc_no         TEXT NOT NULL UNIQUE,            -- HD-Q1-261110-0042
  shift_id       TEXT NOT NULL REFERENCES shifts(id),
  cashier_id     TEXT NOT NULL REFERENCES users(id),
  status         TEXT NOT NULL CHECK (status IN ('completed','voided')),
  subtotal       INTEGER NOT NULL CHECK (subtotal >= 0),        -- tổng tiền hàng trước giảm
  discount_total INTEGER NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  total          INTEGER NOT NULL CHECK (total >= 0),           -- khách phải trả
  cash_tendered  INTEGER,                                       -- khách đưa
  change_due     INTEGER,                                       -- tiền thối
  payment_status TEXT NOT NULL CHECK (payment_status IN ('paid','paid_manual')),
  invoice_status TEXT NOT NULL DEFAULT 'not_requested'
                 CHECK (invoice_status IN ('not_requested','queued','issued','failed','cancelled','replaced')),
  device_seq     INTEGER NOT NULL,
  created_at     TEXT NOT NULL,
  voided_at      TEXT,
  voided_by      TEXT REFERENCES users(id),
  void_reason    TEXT,
  CHECK (total = subtotal - discount_total)
);
CREATE INDEX IF NOT EXISTS ix_orders_shift ON orders(shift_id);
CREATE INDEX IF NOT EXISTS ix_orders_created ON orders(created_at);

-- Chỉ được đổi trạng thái hủy và trạng thái hóa đơn; mọi cột tiền/hàng là bất biến
CREATE TRIGGER IF NOT EXISTS trg_orders_immutable
BEFORE UPDATE OF id, client_txn_id, payload_hash, doc_no, shift_id, cashier_id, subtotal,
                 discount_total, total, cash_tendered, change_due, payment_status, device_seq, created_at
ON orders
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: không sửa nội dung đơn đã chốt');
END;
CREATE TRIGGER IF NOT EXISTS trg_orders_void_once
BEFORE UPDATE OF status ON orders
WHEN NOT (OLD.status = 'completed' AND NEW.status = 'voided')
BEGIN
  SELECT RAISE(ABORT, 'INVALID_TRANSITION: chỉ được hủy đơn đang hoàn tất');
END;
CREATE TRIGGER IF NOT EXISTS trg_orders_no_delete BEFORE DELETE ON orders
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: không xóa đơn');
END;

CREATE TABLE IF NOT EXISTS order_lines (
  id                  TEXT PRIMARY KEY,
  order_id            TEXT NOT NULL REFERENCES orders(id),
  line_no             INTEGER NOT NULL,
  product_id          TEXT NOT NULL REFERENCES products(id),
  name_snapshot       TEXT NOT NULL,
  barcode             TEXT,
  qty_milli           INTEGER NOT NULL CHECK (qty_milli > 0),
  list_price          INTEGER NOT NULL CHECK (list_price >= 0),  -- giá niêm yết lúc bán
  unit_price          INTEGER NOT NULL CHECK (unit_price >= 0),  -- giá thực bán (khác list_price = sửa giá, cần quyền)
  gross_amount        INTEGER NOT NULL,                          -- round(unit_price * qty_milli / 1000)
  line_discount       INTEGER NOT NULL DEFAULT 0 CHECK (line_discount >= 0),
  order_discount_alloc INTEGER NOT NULL DEFAULT 0 CHECK (order_discount_alloc >= 0),
  net_amount          INTEGER NOT NULL CHECK (net_amount >= 0), -- gross - line_discount - order_discount_alloc
  UNIQUE (order_id, line_no),
  CHECK (net_amount = gross_amount - line_discount - order_discount_alloc)
);
CREATE INDEX IF NOT EXISTS ix_order_lines_order ON order_lines(order_id);
CREATE TRIGGER IF NOT EXISTS trg_order_lines_no_update BEFORE UPDATE ON order_lines
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: không sửa dòng đơn'); END;
CREATE TRIGGER IF NOT EXISTS trg_order_lines_no_delete BEFORE DELETE ON order_lines
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: không xóa dòng đơn'); END;

CREATE TABLE IF NOT EXISTS payments (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders(id),
  method       TEXT NOT NULL CHECK (method IN ('cash','transfer_qr','transfer_manual','card_manual','voucher')),
  amount       INTEGER NOT NULL CHECK (amount > 0),   -- phần tiền áp vào đơn (tiền mặt đã trừ tiền thối)
  verification TEXT NOT NULL CHECK (verification IN ('cash','provider_verified','manager_attested','card_slip')),
  intent_id    TEXT REFERENCES payment_intents(id),
  provider_ref TEXT,
  attested_by  TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_payments_order ON payments(order_id);
-- Một intent thanh toán chỉ gắn vào MỘT payment (chặn dùng lại ở lớp CSDL)
CREATE UNIQUE INDEX IF NOT EXISTS ux_payments_intent ON payments(intent_id) WHERE intent_id IS NOT NULL;

-- Bất biến thanh toán ở mức CSDL (phòng thủ nhiều lớp):
-- 1) "đã xác minh" chỉ khi có ý định thanh toán đã được nhà cung cấp xác nhận đúng số tiền,
--    đúng giỏ hàng (client_txn_id của intent khớp đơn) và chưa bị payment nào dùng
CREATE TRIGGER IF NOT EXISTS trg_payment_verified_requires_intent
BEFORE INSERT ON payments
WHEN NEW.verification = 'provider_verified'
 AND NOT EXISTS (SELECT 1 FROM payment_intents i
                 JOIN orders o ON o.id = NEW.order_id AND o.client_txn_id = i.client_txn_id
                 WHERE i.id = NEW.intent_id AND i.status = 'paid_verified' AND i.amount = NEW.amount)
 AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.intent_id = NEW.intent_id)
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_NOT_VERIFIED: intent thanh toán không hợp lệ, sai giỏ hàng hoặc đã được dùng');
END;
-- 2) xác nhận thủ công chỉ do quản lý/chủ, và không bao giờ được gắn nhãn "đã xác minh"
CREATE TRIGGER IF NOT EXISTS trg_payment_attest_requires_manager
BEFORE INSERT ON payments
WHEN NEW.verification = 'manager_attested'
 AND NOT EXISTS (SELECT 1 FROM users u
                 WHERE u.id = NEW.attested_by AND u.role IN ('owner','manager') AND u.active = 1)
BEGIN
  SELECT RAISE(ABORT, 'PERMISSION_REQUIRED: xác nhận chuyển khoản thủ công cần quản lý');
END;
CREATE TRIGGER IF NOT EXISTS trg_payments_no_update BEFORE UPDATE ON payments
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: không sửa dòng thanh toán'); END;
CREATE TRIGGER IF NOT EXISTS trg_payments_no_delete BEFORE DELETE ON payments
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: không xóa dòng thanh toán'); END;

-- ---------------------------------------------------------------------
-- Trả hàng
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS returns (
  id                TEXT PRIMARY KEY,
  client_txn_id     TEXT NOT NULL UNIQUE,
  payload_hash      TEXT NOT NULL,
  doc_no            TEXT NOT NULL UNIQUE,          -- TH-Q1-261110-0003
  original_order_id TEXT NOT NULL REFERENCES orders(id),
  shift_id          TEXT NOT NULL REFERENCES shifts(id),
  refund_total      INTEGER NOT NULL CHECK (refund_total >= 0),
  refund_method     TEXT NOT NULL CHECK (refund_method IN ('cash','transfer_manual')),
  reason            TEXT NOT NULL,
  created_by        TEXT NOT NULL REFERENCES users(id),
  approved_by       TEXT REFERENCES users(id),
  device_seq        INTEGER NOT NULL,
  created_at        TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS trg_returns_no_update BEFORE UPDATE ON returns
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: không sửa phiếu trả'); END;
CREATE TRIGGER IF NOT EXISTS trg_returns_no_delete BEFORE DELETE ON returns
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: không xóa phiếu trả'); END;

CREATE TABLE IF NOT EXISTS return_lines (
  id            TEXT PRIMARY KEY,
  return_id     TEXT NOT NULL REFERENCES returns(id),
  order_line_id TEXT NOT NULL REFERENCES order_lines(id),
  product_id    TEXT NOT NULL REFERENCES products(id),
  qty_milli     INTEGER NOT NULL CHECK (qty_milli > 0),
  refund_amount INTEGER NOT NULL CHECK (refund_amount >= 0),
  restock       INTEGER NOT NULL CHECK (restock IN (0,1))  -- 0 = hàng hỏng, không nhập lại kho
);
CREATE INDEX IF NOT EXISTS ix_return_lines_line ON return_lines(order_line_id);
CREATE TRIGGER IF NOT EXISTS trg_return_lines_no_update BEFORE UPDATE ON return_lines
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: không sửa dòng trả'); END;
CREATE TRIGGER IF NOT EXISTS trg_return_lines_no_delete BEFORE DELETE ON return_lines
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: không xóa dòng trả'); END;

-- ---------------------------------------------------------------------
-- Nhập hàng, điều chỉnh, kiểm kê
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS suppliers (
  id    TEXT PRIMARY KEY,
  name  TEXT NOT NULL,
  phone TEXT,
  version INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS purchase_receipts (
  id          TEXT PRIMARY KEY,
  doc_no      TEXT NOT NULL UNIQUE,               -- PN-Q1-261110-0001
  supplier_id TEXT REFERENCES suppliers(id),
  status      TEXT NOT NULL CHECK (status IN ('draft','posted','cancelled')),
  total       INTEGER NOT NULL DEFAULT 0,
  note        TEXT,
  created_by  TEXT NOT NULL REFERENCES users(id),
  posted_by   TEXT REFERENCES users(id),
  posted_at   TEXT,
  device_seq  INTEGER,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_receipt_lines (
  id          TEXT PRIMARY KEY,
  receipt_id  TEXT NOT NULL REFERENCES purchase_receipts(id),
  product_id  TEXT NOT NULL REFERENCES products(id),
  qty_milli   INTEGER NOT NULL CHECK (qty_milli > 0),
  unit_cost   INTEGER NOT NULL CHECK (unit_cost >= 0),
  amount      INTEGER NOT NULL
);
-- Phiếu đã ghi sổ thì khóa
CREATE TRIGGER IF NOT EXISTS trg_receipt_lines_locked
BEFORE UPDATE ON purchase_receipt_lines
WHEN (SELECT status FROM purchase_receipts WHERE id = OLD.receipt_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: phiếu nhập đã ghi sổ'); END;
CREATE TRIGGER IF NOT EXISTS trg_receipt_lines_locked_del
BEFORE DELETE ON purchase_receipt_lines
WHEN (SELECT status FROM purchase_receipts WHERE id = OLD.receipt_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: phiếu nhập đã ghi sổ'); END;

CREATE TABLE IF NOT EXISTS stocktakes (
  id          TEXT PRIMARY KEY,
  doc_no      TEXT NOT NULL UNIQUE,               -- KK-Q1-261110-0001
  status      TEXT NOT NULL CHECK (status IN ('counting','posted','cancelled')),
  scope_note  TEXT,
  created_by  TEXT NOT NULL REFERENCES users(id),
  posted_by   TEXT REFERENCES users(id),
  posted_at   TEXT,
  created_at  TEXT NOT NULL
);
-- Mỗi dòng ghi thời điểm đếm và tồn hệ thống TẠI THỜI ĐIỂM ĐẾM, nên vẫn bán hàng được trong lúc kiểm kê
CREATE TABLE IF NOT EXISTS stocktake_lines (
  id               TEXT PRIMARY KEY,
  stocktake_id     TEXT NOT NULL REFERENCES stocktakes(id),
  product_id       TEXT NOT NULL REFERENCES products(id),
  counted_qty_milli INTEGER NOT NULL CHECK (counted_qty_milli >= 0),
  system_qty_at_count INTEGER NOT NULL,
  counted_at       TEXT NOT NULL,
  counted_by       TEXT NOT NULL REFERENCES users(id),
  UNIQUE (stocktake_id, product_id)
);

-- ---------------------------------------------------------------------
-- SỔ KHO: chỉ ghi thêm. Tồn = tổng qty_delta_milli.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_movements (
  id              TEXT PRIMARY KEY,
  product_id      TEXT NOT NULL REFERENCES products(id),
  qty_delta_milli INTEGER NOT NULL CHECK (qty_delta_milli <> 0),
  kind            TEXT NOT NULL CHECK (kind IN ('sale','void','return','receipt','adjustment','stocktake','opening')),
  ref_type        TEXT NOT NULL CHECK (ref_type IN ('order','return','receipt','adjustment','stocktake','opening')),
  ref_id          TEXT NOT NULL,
  ref_line_id     TEXT,
  unit_cost       INTEGER,            -- chỉ có ở receipt/opening
  reason          TEXT,               -- bắt buộc với adjustment
  user_id         TEXT NOT NULL REFERENCES users(id),
  device_seq      INTEGER NOT NULL,   -- seq của sự kiện outbox mang biến động này
  created_at      TEXT NOT NULL,
  CHECK (kind <> 'adjustment' OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_movements_product ON stock_movements(product_id, created_at);
CREATE INDEX IF NOT EXISTS ix_movements_seq ON stock_movements(device_seq);
CREATE INDEX IF NOT EXISTS ix_movements_ref ON stock_movements(ref_type, ref_id);
CREATE TRIGGER IF NOT EXISTS trg_movements_no_update BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: sổ kho chỉ ghi thêm'); END;
CREATE TRIGGER IF NOT EXISTS trg_movements_no_delete BEFORE DELETE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: sổ kho chỉ ghi thêm'); END;

-- Tồn hiển thị tại quầy
CREATE VIEW IF NOT EXISTS v_stock_display AS
SELECT p.id AS product_id,
       COALESCE(s.qty_milli, 0)
     + COALESCE((SELECT SUM(m.qty_delta_milli) FROM stock_movements m
                 WHERE m.product_id = p.id
                   AND m.device_seq > COALESCE((SELECT CAST(value AS INTEGER) FROM sync_state
                                                WHERE key = 'server_applied_seq'), 0)), 0) AS qty_milli
FROM products p
LEFT JOIN stock_server s ON s.product_id = p.id;

-- ---------------------------------------------------------------------
-- Hàng đợi đồng bộ (transactional outbox)
-- Sự kiện được ghi TRONG CÙNG giao dịch với chứng từ. device_seq tăng liên tục, không nhảy cóc.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS outbox (
  device_seq   INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id     TEXT NOT NULL UNIQUE,
  event_type   TEXT NOT NULL,     -- order.completed, order.voided, return.completed, shift.opened, ...
  aggregate_id TEXT NOT NULL,
  payload      TEXT NOT NULL,     -- JSON, xem specs/api/openapi.yaml#/components/schemas/SyncEvent
  created_at   TEXT NOT NULL,
  acked_at     TEXT               -- đám mây đã áp dụng
);
CREATE INDEX IF NOT EXISTS ix_outbox_pending ON outbox(acked_at) WHERE acked_at IS NULL;
CREATE TRIGGER IF NOT EXISTS trg_outbox_payload_immutable
BEFORE UPDATE OF event_id, event_type, aggregate_id, payload, created_at ON outbox
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: không sửa sự kiện đồng bộ'); END;

-- ---------------------------------------------------------------------
-- In bill: lỗi in không ảnh hưởng đơn
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS print_jobs (
  id         TEXT PRIMARY KEY,
  ref_type   TEXT NOT NULL,
  ref_id     TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('queued','printed','failed')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- Hóa đơn điện tử (giai đoạn 2). Tách hẳn khỏi trạng thái thanh toán.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoice_requests (
  id            TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL REFERENCES orders(id),
  status        TEXT NOT NULL CHECK (status IN ('queued','issuing','issued','failed','cancelled','replaced')),
  provider      TEXT NOT NULL DEFAULT 'meinvoice',
  buyer_json    TEXT,              -- thông tin người mua nếu khách yêu cầu
  invoice_no    TEXT,
  invoice_code  TEXT,              -- mã hóa đơn máy tính tiền
  lookup_code   TEXT,              -- mã tra cứu in trên bill
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- NHẬT KÝ KIỂM TOÁN: chỉ ghi thêm, có chuỗi băm để phát hiện sửa lén
-- hash = sha256(prev_hash || '|' || at || '|' || user_id || '|' || action || '|' || entity || '|' || entity_id || '|' || details)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_log (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  user_id    TEXT,
  action     TEXT NOT NULL,       -- sale.commit, order.void, price.override, drawer.open, pin.failed ...
  entity     TEXT NOT NULL,
  entity_id  TEXT,
  details    TEXT NOT NULL DEFAULT '{}',
  prev_hash  TEXT NOT NULL,
  hash       TEXT NOT NULL UNIQUE
);
CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: nhật ký chỉ ghi thêm'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE: nhật ký chỉ ghi thêm'); END;
