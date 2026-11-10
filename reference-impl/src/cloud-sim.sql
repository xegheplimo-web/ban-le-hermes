-- Mô phỏng phía đám mây cho test (SQLite). Bản thật dùng PostgreSQL: specs/db/cloud-postgres.sql
CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  last_applied_seq INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events_inbox (
  event_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  device_seq INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE (device_id, device_seq)
);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT, role TEXT, pin_hash TEXT, active INTEGER, version INTEGER);
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, sku TEXT, name TEXT, unit TEXT, sell_price INTEGER, is_weighed INTEGER, track_stock INTEGER,
  active INTEGER, version INTEGER
);
CREATE TABLE IF NOT EXISTS barcodes (code TEXT PRIMARY KEY, product_id TEXT, qty_milli INTEGER);
CREATE TABLE IF NOT EXISTS stock (
  product_id TEXT PRIMARY KEY,
  qty_milli INTEGER NOT NULL DEFAULT 0,
  inventory_value INTEGER NOT NULL DEFAULT 0,     -- giá trị tồn (đồng) cho bình quân gia quyền
  last_unit_cost INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id TEXT NOT NULL,
  qty_delta_milli INTEGER NOT NULL,
  value_delta INTEGER NOT NULL,
  kind TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  ref_line_id TEXT,
  occurred_at TEXT NOT NULL,
  device_id TEXT,
  event_id TEXT
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, doc_no TEXT, device_id TEXT, shift_id TEXT, status TEXT, subtotal INTEGER, discount_total INTEGER,
  total INTEGER, payment_status TEXT, created_at TEXT, voided_at TEXT
);
CREATE TABLE IF NOT EXISTS sale_lines (
  id TEXT PRIMARY KEY, order_id TEXT, product_id TEXT, qty_milli INTEGER, list_price INTEGER, unit_price INTEGER,
  net_amount INTEGER, cogs INTEGER NOT NULL DEFAULT 0,
  returned_qty_milli INTEGER NOT NULL DEFAULT 0,
  returned_cogs_basis INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, order_id TEXT, method TEXT, amount INTEGER, verification TEXT, intent_id TEXT);
CREATE TABLE IF NOT EXISTS returns (id TEXT PRIMARY KEY, doc_no TEXT, order_id TEXT, refund_total INTEGER, refund_method TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS return_lines (
  id TEXT PRIMARY KEY, return_id TEXT, order_line_id TEXT, product_id TEXT, qty_milli INTEGER, refund_amount INTEGER,
  restock INTEGER, cogs_portion INTEGER, cogs_reversed INTEGER
);
CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY, device_id TEXT, cashier_id TEXT, status TEXT, opening_cash INTEGER, expected_cash INTEGER,
  counted_cash INTEGER, difference INTEGER, opened_at TEXT, closed_at TEXT
);
CREATE TABLE IF NOT EXISTS anomalies (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, severity TEXT NOT NULL, ref_type TEXT, ref_id TEXT,
  details TEXT, created_at TEXT, resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, entity_id TEXT NOT NULL, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payment_intents (
  id TEXT PRIMARY KEY, client_txn_id TEXT, amount INTEGER, order_code INTEGER UNIQUE, qr_payload TEXT, status TEXT,
  provider_ref TEXT, verified_at TEXT, created_at TEXT
);
