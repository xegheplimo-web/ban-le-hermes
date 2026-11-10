-- =====================================================================
-- CSDL ĐÁM MÂY (PostgreSQL 16+)
-- Nhiều khách thuê (tenant = một chủ kinh doanh), mỗi tenant có một hoặc nhiều cửa hàng (store).
-- Cách ly bằng Row Level Security: mọi truy vấn của API đặt app.tenant_id và app.store_ids trước.
--
-- Quy ước giống CSDL quầy: tiền INTEGER/BIGINT đồng, số lượng BIGINT phần nghìn, id UUID (v7 do quầy sinh),
-- thời gian timestamptz. Bảng giao dịch lớn chia partition theo tháng.
-- Ràng buộc khóa ngoại giữa các bảng partition được bỏ có chủ đích: tính toàn vẹn do bộ áp dụng sự kiện
-- (một giao dịch/sự kiện) bảo đảm và được kiểm bằng job đối soát hằng đêm.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS app;
SET search_path = app, public;

-- ---------------------------------------------------------------------
-- Khách thuê, cửa hàng, thiết bị, người dùng
-- ---------------------------------------------------------------------
CREATE TABLE tenants (
  id            uuid PRIMARY KEY,
  name          text NOT NULL,
  tax_code      text,
  plan          text NOT NULL DEFAULT 'pilot' CHECK (plan IN ('pilot','standard','plus')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stores (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  name          text NOT NULL,
  address       text,
  tax_mode      text NOT NULL DEFAULT 'household' CHECK (tax_mode IN ('household','vat_deduction')),
  timezone      text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,   -- discount_limit_pct, cash_rounding, return_window_days...
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON stores(tenant_id);

-- Mỗi lần khôi phục CSDL quầy từ bản sao lưu => tăng epoch, seq đếm lại từ 1
CREATE TABLE devices (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  store_id         uuid NOT NULL REFERENCES stores(id),
  label            text NOT NULL,                 -- 'Quầy 1'
  doc_prefix       text NOT NULL,                 -- 'Q1' (duy nhất trong cửa hàng)
  epoch            int  NOT NULL DEFAULT 1,
  last_applied_seq bigint NOT NULL DEFAULT 0,
  token_hash       text NOT NULL,                 -- băm token thiết bị; token gốc chỉ nằm trên máy (DPAPI)
  app_version      text,
  last_seen_at     timestamptz,
  revoked_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, doc_prefix)
);

CREATE TABLE device_pairing_codes (
  code          text PRIMARY KEY,                 -- 8 ký tự, hết hạn 15 phút, dùng một lần
  store_id      uuid NOT NULL REFERENCES stores(id),
  created_by    uuid NOT NULL,
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz
);

CREATE TABLE users (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  name          text NOT NULL,
  phone         text,                             -- đăng nhập web bằng OTP/mật khẩu (chủ, quản lý, kế toán)
  password_hash text,
  pin_hash      text,                             -- đăng nhập quầy; đồng bộ xuống quầy để dùng khi mất mạng
  active        boolean NOT NULL DEFAULT true,
  version       bigint NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ON users(tenant_id, phone) WHERE phone IS NOT NULL;

CREATE TABLE user_store_roles (
  user_id       uuid NOT NULL REFERENCES users(id),
  store_id      uuid NOT NULL REFERENCES stores(id),
  role          text NOT NULL CHECK (role IN ('owner','manager','cashier','stockkeeper','accountant')),
  PRIMARY KEY (user_id, store_id)
);

-- ---------------------------------------------------------------------
-- Danh mục hàng hóa (theo tenant; giá riêng từng cửa hàng ở giai đoạn 4)
-- ---------------------------------------------------------------------
CREATE TABLE products (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  sku           text,
  name          text NOT NULL,
  unit          text NOT NULL DEFAULT 'cái',
  category      text,
  sell_price    bigint NOT NULL CHECK (sell_price >= 0),
  is_weighed    boolean NOT NULL DEFAULT false,
  track_stock   boolean NOT NULL DEFAULT true,
  active        boolean NOT NULL DEFAULT true,
  origin        text NOT NULL DEFAULT 'web' CHECK (origin IN ('web','import','quick_add')),
  version       bigint NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ON products(tenant_id, sku) WHERE sku IS NOT NULL;
CREATE INDEX products_name_trgm ON products USING gin (name gin_trgm_ops);  -- tìm tên hàng gần đúng

CREATE TABLE barcodes (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  code          text NOT NULL,
  product_id    uuid NOT NULL REFERENCES products(id),
  qty_milli     bigint NOT NULL DEFAULT 1000 CHECK (qty_milli > 0),
  PRIMARY KEY (tenant_id, code)
);

CREATE TABLE store_product_prices (               -- giai đoạn 4: nhiều chi nhánh, giá khác nhau
  store_id      uuid NOT NULL REFERENCES stores(id),
  product_id    uuid NOT NULL REFERENCES products(id),
  sell_price    bigint NOT NULL CHECK (sell_price >= 0),
  PRIMARY KEY (store_id, product_id)
);

CREATE TABLE suppliers (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  name          text NOT NULL,
  phone         text,
  tax_code      text,
  version       bigint NOT NULL DEFAULT 1
);

-- ---------------------------------------------------------------------
-- Đồng bộ
-- ---------------------------------------------------------------------
CREATE TABLE events_inbox (
  event_id      uuid NOT NULL,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  device_id     uuid NOT NULL,
  device_epoch  int  NOT NULL,
  device_seq    bigint NOT NULL,
  event_type    text NOT NULL,
  occurred_at   timestamptz NOT NULL,
  payload       jsonb NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id),
  UNIQUE (device_id, device_epoch, device_seq)
);
CREATE INDEX ON events_inbox(store_id, received_at);

-- Dòng thay đổi để quầy kéo về (danh mục, người dùng, số dư tồn, cài đặt)
CREATE TABLE change_log (
  seq           bigserial PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid,                              -- NULL = áp dụng mọi cửa hàng của tenant
  entity        text NOT NULL CHECK (entity IN ('product','barcode','user','stock','setting','supplier')),
  entity_id     text NOT NULL,
  data          jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON change_log(tenant_id, seq);

-- ---------------------------------------------------------------------
-- Giao dịch bán (partition theo tháng)
-- ---------------------------------------------------------------------
CREATE TABLE orders (
  id             uuid NOT NULL,
  tenant_id      uuid NOT NULL,
  store_id       uuid NOT NULL,
  device_id      uuid NOT NULL,
  shift_id       uuid NOT NULL,
  doc_no         text NOT NULL,
  cashier_id     uuid NOT NULL,
  status         text NOT NULL CHECK (status IN ('completed','voided')),
  subtotal       bigint NOT NULL,
  discount_total bigint NOT NULL,
  total          bigint NOT NULL,
  payment_status text NOT NULL CHECK (payment_status IN ('paid','paid_manual')),
  invoice_status text NOT NULL DEFAULT 'not_requested',
  approved_by    uuid,
  created_at     timestamptz NOT NULL,
  voided_at      timestamptz,
  voided_by      uuid,
  void_reason    text,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE INDEX ON orders(store_id, created_at);
CREATE INDEX ON orders(store_id, doc_no);

CREATE TABLE order_lines (
  id                   uuid NOT NULL,
  order_id             uuid NOT NULL,
  tenant_id            uuid NOT NULL,
  store_id             uuid NOT NULL,
  line_no              int NOT NULL,
  product_id           uuid NOT NULL,
  name_snapshot        text NOT NULL,
  qty_milli            bigint NOT NULL,
  list_price           bigint NOT NULL,
  unit_price           bigint NOT NULL,
  gross_amount         bigint NOT NULL,
  line_discount        bigint NOT NULL,
  order_discount_alloc bigint NOT NULL,
  net_amount           bigint NOT NULL,
  cogs                 bigint NOT NULL DEFAULT 0,          -- giá vốn tính tại đám mây khi áp dụng sự kiện
  returned_qty_milli   bigint NOT NULL DEFAULT 0,
  returned_cogs_basis  bigint NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE INDEX ON order_lines(order_id);
CREATE INDEX ON order_lines(store_id, product_id, created_at);

CREATE TABLE payments (
  id            uuid NOT NULL,
  order_id      uuid NOT NULL,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  method        text NOT NULL CHECK (method IN ('cash','transfer_qr','transfer_manual','card_manual','voucher')),
  amount        bigint NOT NULL CHECK (amount > 0),
  verification  text NOT NULL CHECK (verification IN ('cash','provider_verified','manager_attested','card_slip')),
  intent_id     uuid,
  provider_ref  text,
  attested_by   uuid,
  reconciled_at timestamptz,                       -- đối soát với sao kê / cổng thanh toán
  created_at    timestamptz NOT NULL,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE INDEX ON payments(order_id);
CREATE INDEX ON payments(store_id, verification, reconciled_at);
-- Tra cứu "intent này đã gắn payment nào chưa". Không đặt UNIQUE(intent_id):
-- unique index trên bảng partition phải chứa khóa partition (created_at),
-- không tương đương "một intent – một payment". Lớp bảo đảm thật nằm ở
-- payment_intents.consumed_at + trigger trg_payment_verified_requires_intent.
CREATE INDEX ON payments(intent_id) WHERE intent_id IS NOT NULL;

CREATE TABLE returns (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL,
  store_id          uuid NOT NULL,
  device_id         uuid NOT NULL,
  doc_no            text NOT NULL,
  original_order_id uuid NOT NULL,
  shift_id          uuid NOT NULL,
  refund_total      bigint NOT NULL,
  refund_method     text NOT NULL,
  reason            text NOT NULL,
  created_by        uuid NOT NULL,
  approved_by       uuid,
  created_at        timestamptz NOT NULL
);
CREATE INDEX ON returns(store_id, created_at);
CREATE INDEX ON returns(original_order_id);

CREATE TABLE return_lines (
  id            uuid PRIMARY KEY,
  return_id     uuid NOT NULL REFERENCES returns(id),
  order_line_id uuid NOT NULL,
  product_id    uuid NOT NULL,
  qty_milli     bigint NOT NULL,
  refund_amount bigint NOT NULL,
  restock       boolean NOT NULL,
  cogs_portion  bigint NOT NULL,
  cogs_reversed bigint NOT NULL
);

-- ---------------------------------------------------------------------
-- Ca và quỹ
-- ---------------------------------------------------------------------
CREATE TABLE shifts (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  device_id     uuid NOT NULL,
  cashier_id    uuid NOT NULL,
  status        text NOT NULL CHECK (status IN ('open','closed')),
  opening_cash  bigint NOT NULL,
  expected_cash bigint,
  counted_cash  bigint,
  difference    bigint,
  opened_at     timestamptz NOT NULL,
  closed_at     timestamptz,
  close_note    text
);
CREATE INDEX ON shifts(store_id, opened_at);

CREATE TABLE cash_movements (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  shift_id      uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('in','out')),
  amount        bigint NOT NULL CHECK (amount > 0),
  reason        text NOT NULL,
  user_id       uuid NOT NULL,
  approved_by   uuid,
  created_at    timestamptz NOT NULL
);

-- ---------------------------------------------------------------------
-- Kho: sổ biến động (partition), số dư, phiếu nhập, kiểm kê
-- ---------------------------------------------------------------------
CREATE TABLE stock_ledger (
  id              bigserial,
  tenant_id       uuid NOT NULL,
  store_id        uuid NOT NULL,
  product_id      uuid NOT NULL,
  qty_delta_milli bigint NOT NULL,
  value_delta     bigint NOT NULL,                 -- thay đổi GIÁ TRỊ TỒN (đồng), không phải giá vốn dòng bán
  kind            text NOT NULL CHECK (kind IN ('opening','sale','void','return','receipt','adjustment','stocktake','stocktake_correction','transfer_in','transfer_out')),
  ref_type        text NOT NULL,
  ref_id          uuid NOT NULL,
  ref_line_id     uuid,
  occurred_at     timestamptz NOT NULL,            -- thời điểm xảy ra tại quầy (dùng để tính tồn "tại lúc đếm")
  device_id       uuid,
  event_id        uuid,
  unit_cost       bigint,                          -- giá nhập của biến động dương (receipt/opening/điều chỉnh/kiểm kê thừa)
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE INDEX ON stock_ledger(store_id, product_id, occurred_at);

CREATE TABLE stock_balances (
  tenant_id       uuid NOT NULL,
  store_id        uuid NOT NULL,
  product_id      uuid NOT NULL,
  qty_milli       bigint NOT NULL DEFAULT 0,
  inventory_value bigint NOT NULL DEFAULT 0,       -- bình quân gia quyền di động: avg = value / qty
  last_unit_cost  bigint NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, product_id),
  CHECK (qty_milli > 0 OR inventory_value = 0)
);

-- Số dư tồn KHÔNG do ứng dụng ghi: trigger sau mỗi INSERT ledger cộng dồn.
-- role app_apply chỉ cần INSERT trên stock_ledger, không cần UPDATE stock_balances.
CREATE OR REPLACE FUNCTION app.apply_stock_ledger() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO app.stock_balances (tenant_id, store_id, product_id, qty_milli, inventory_value, last_unit_cost, updated_at)
  VALUES (NEW.tenant_id, NEW.store_id, NEW.product_id, NEW.qty_delta_milli, NEW.value_delta,
          COALESCE(NEW.unit_cost, 0), now())
  ON CONFLICT (store_id, product_id) DO UPDATE SET
    qty_milli       = stock_balances.qty_milli + NEW.qty_delta_milli,
    inventory_value = stock_balances.inventory_value + NEW.value_delta,
    last_unit_cost  = COALESCE(NEW.unit_cost, stock_balances.last_unit_cost),
    updated_at      = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_stock_ledger_apply_balance
AFTER INSERT ON stock_ledger
FOR EACH ROW EXECUTE FUNCTION app.apply_stock_ledger();

CREATE TABLE purchase_receipts (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  doc_no        text NOT NULL,
  supplier_id   uuid,
  status        text NOT NULL CHECK (status IN ('draft','posted','cancelled')),
  source        text NOT NULL DEFAULT 'pos' CHECK (source IN ('pos','web','hermes_draft','import')),
  total         bigint NOT NULL DEFAULT 0,
  note          text,
  created_by    uuid NOT NULL,
  posted_by     uuid,
  posted_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE purchase_receipt_lines (
  id            uuid PRIMARY KEY,
  receipt_id    uuid NOT NULL REFERENCES purchase_receipts(id),
  product_id    uuid NOT NULL,
  qty_milli     bigint NOT NULL CHECK (qty_milli > 0),
  unit_cost     bigint NOT NULL CHECK (unit_cost >= 0),
  amount        bigint NOT NULL
);

CREATE TABLE stocktakes (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  doc_no        text NOT NULL,
  status        text NOT NULL CHECK (status IN ('counting','posted','cancelled')),
  posted_by     uuid,
  posted_at     timestamptz,
  created_at    timestamptz NOT NULL
);
CREATE TABLE stocktake_lines (
  stocktake_id        uuid NOT NULL REFERENCES stocktakes(id),
  product_id          uuid NOT NULL,
  counted_qty_milli   bigint NOT NULL,
  system_qty_at_count bigint NOT NULL,             -- theo quầy
  cloud_qty_at_count  bigint,                      -- theo sổ đám mây (quyết định)
  counted_at          timestamptz NOT NULL,
  counted_by          uuid NOT NULL,
  PRIMARY KEY (stocktake_id, product_id)
);

-- Mốc kiểm kê đã chốt: số đếm theo thời điểm đếm. Biến động có occurred_at <= counted_at
-- đến sau khi mốc tồn tại nghĩa là "đến muộn" (đơn hàng đồng bộ trễ, máy lệch đồng hồ) —
-- số đếm đã phản ánh sự kiện đó, nên bộ áp dụng sự kiện ghi biến động gốc rồi tự bù một
-- dòng stock_ledger kind='stocktake_correction' ngược dấu tham chiếu stocktake_id.
CREATE TABLE stock_counts (
  tenant_id         uuid NOT NULL,
  store_id          uuid NOT NULL,
  stocktake_id      uuid NOT NULL REFERENCES stocktakes(id),
  product_id        uuid NOT NULL,
  counted_at        timestamptz NOT NULL,
  counted_qty_milli bigint NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stocktake_id, product_id)
);
CREATE INDEX ON stock_counts(store_id, product_id, counted_at);

-- ---------------------------------------------------------------------
-- Thanh toán chuyển khoản và hóa đơn điện tử
-- ---------------------------------------------------------------------
CREATE TABLE payment_intents (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  device_id     uuid NOT NULL,
  client_txn_id uuid NOT NULL,
  provider      text NOT NULL DEFAULT 'payos',
  order_code    bigint NOT NULL UNIQUE,            -- payOS yêu cầu số; cấp từ sequence
  amount        bigint NOT NULL CHECK (amount > 0),
  qr_payload    text,
  checkout_url  text,
  status        text NOT NULL CHECK (status IN ('created','paid_verified','expired','cancelled')),
  provider_ref  text,
  verified_at   timestamptz,
  -- Applier đóng dấu khi gắn intent vào payment: UPDATE ... SET consumed_at = now()
  -- WHERE id = ? AND consumed_at IS NULL trong CÙNG transaction INSERT payments.
  -- 0 dòng bị ảnh hưởng => intent đã dùng => rollback. Đây là khóa "một intent –
  -- một payment" chịu được partition và chạy song song (khóa dòng intents).
  consumed_at   timestamptz,
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE payment_order_code_seq START 100001;

CREATE TABLE payment_webhooks (                  -- lưu nguyên văn mọi webhook để đối soát/kiểm toán
  id            bigserial PRIMARY KEY,
  provider      text NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  signature_ok  boolean NOT NULL,
  order_code    bigint,
  body          jsonb NOT NULL,
  result        text NOT NULL                      -- VERIFIED, DUPLICATE, BAD_SIGNATURE, AMOUNT_MISMATCH, UNMATCHED...
);

CREATE TABLE invoices (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  order_id      uuid NOT NULL,
  provider      text NOT NULL DEFAULT 'meinvoice',
  kind          text NOT NULL DEFAULT 'cash_register' CHECK (kind IN ('cash_register','standard')),
  status        text NOT NULL CHECK (status IN ('queued','issuing','issued','failed','cancelled','replaced','adjusted')),
  buyer         jsonb,
  invoice_no    text,
  invoice_code  text,
  lookup_code   text,
  provider_tx   text,                              -- mã giao dịch phía nhà cung cấp (chống phát hành trùng)
  attempts      int NOT NULL DEFAULT 0,
  last_error    text,
  issued_at     timestamptz,
  replaces_id   uuid REFERENCES invoices(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- Mỗi đơn chỉ có tối đa MỘT hóa đơn đang hiệu lực/đang phát hành (chống phát hành trùng)
CREATE UNIQUE INDEX invoices_one_active ON invoices(order_id) WHERE status IN ('queued','issuing','issued');

-- Một payment intent chỉ thanh toán được MỘT payment: bắt buộc provider_verified,
-- intent tồn tại cùng tenant/cửa hàng, đã paid_verified, đúng số tiền, và chưa
-- bị payment nào dùng. Tương đương trg_payment_verified_requires_intent ở quầy
-- (specs/db/pos-sqlite.sql). Lưu ý: trigger chạy trên bảng partition payments,
-- PG nhân bản nó xuống từng partition.
CREATE OR REPLACE FUNCTION app.guard_payment_intent() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.verification = 'provider_verified' THEN
    IF NOT EXISTS (
      SELECT 1 FROM app.payment_intents i
      WHERE i.id = NEW.intent_id
        AND i.tenant_id = NEW.tenant_id
        AND i.store_id  = NEW.store_id
        AND i.status = 'paid_verified'
        AND i.amount = NEW.amount
        AND NOT EXISTS (SELECT 1 FROM app.payments p WHERE p.intent_id = NEW.intent_id)
    ) THEN
      RAISE EXCEPTION 'PAYMENT_NOT_VERIFIED: intent thanh toán không hợp lệ hoặc đã được dùng';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_payment_verified_requires_intent
BEFORE INSERT ON payments
FOR EACH ROW EXECUTE FUNCTION app.guard_payment_intent();

-- ---------------------------------------------------------------------
-- Bất thường, nhật ký, phiếu nháp chờ duyệt
-- ---------------------------------------------------------------------
CREATE TABLE anomalies (
  id            bigserial PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  kind          text NOT NULL,   -- negative_stock, cash_discrepancy, price_override, over_return, manual_transfer_unverified,
                                 -- payment_without_order, paid_after_cancel, device_seq_reused, stocktake_recomputed (warn),
                                 -- late_event_after_stocktake, cost_variance ...
  severity      text NOT NULL CHECK (severity IN ('info','warn','error')),
  ref_type      text,
  ref_id        text,
  details       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  resolved_by   uuid,
  resolution    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz
);
CREATE INDEX ON anomalies(store_id, status, created_at);

CREATE TABLE audit_log (
  seq           bigserial PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid,
  source        text NOT NULL CHECK (source IN ('pos','web','api','hermes','system')),
  device_id     uuid,
  device_audit_seq bigint,                         -- seq gốc trên quầy (để đối chiếu chuỗi băm của quầy)
  at            timestamptz NOT NULL,
  user_id       uuid,
  action        text NOT NULL,
  entity        text NOT NULL,
  entity_id     text,
  details       jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash     text NOT NULL,
  hash          text NOT NULL UNIQUE
);
CREATE INDEX ON audit_log(store_id, at);

CREATE TABLE drafts (                            -- phiếu nháp (Hermes hoặc người soạn), chỉ ghi sổ sau khi duyệt
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('purchase_receipt','stock_adjustment','price_change','purchase_order')),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  created_by    text NOT NULL,                     -- 'hermes:<conversation_id>' hoặc user id
  rationale     text,                              -- lý do + nguồn số liệu Hermes đã dùng
  payload       jsonb NOT NULL,
  decided_by    uuid,
  decided_at    timestamptz,
  result_ref    uuid,                              -- chứng từ thật được tạo sau khi duyệt
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);

-- ---------------------------------------------------------------------
-- Hermes: hội thoại, lệnh gọi công cụ, hạn mức
-- ---------------------------------------------------------------------
CREATE TABLE ai_conversations (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  user_id       uuid NOT NULL,
  channel       text NOT NULL DEFAULT 'web' CHECK (channel IN ('web','mobile','zalo')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_messages (
  id              bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES ai_conversations(id),
  role            text NOT NULL CHECK (role IN ('user','assistant','system_note')),
  content         text NOT NULL,
  model           text,
  input_tokens    int,
  output_tokens   int,
  grounding_ok    boolean,                         -- kết quả kiểm số
  ungrounded      jsonb,
  latency_ms      int,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_tool_calls (
  id              bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES ai_conversations(id),
  message_id      bigint REFERENCES ai_messages(id),
  tool            text NOT NULL,
  params          jsonb NOT NULL,
  result_digest   text NOT NULL,                   -- sha256 của kết quả (lưu nguyên kết quả 30 ngày ở object storage)
  rows_returned   int,
  status          text NOT NULL CHECK (status IN ('ok','denied','error','quota')),
  error           text,
  latency_ms      int,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_usage_monthly (
  tenant_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  month         date NOT NULL,
  questions     int NOT NULL DEFAULT 0,
  input_tokens  bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cost_vnd      bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, month)
);

-- ---------------------------------------------------------------------
-- Danh mục chỉ tiêu cho Hermes (dữ liệu tham chiếu toàn cục, không theo tenant, không RLS)
-- Mỗi con số model đưa vào câu trả lời phải truy về một mã; nhãn tiếng Việt là chuẩn duy nhất,
-- model không được tự đặt nhãn cho con số. Tập mã được phép trích khai báo ở
-- specs/mcp/hermes-tools.json -> grounding.contracts.
-- Bản sao cục bộ: fact_catalog trong pos-sqlite.sql (đồng bộ xuống quầy cùng danh mục).
-- ---------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE TABLE catalog.fact_labels (
  code        text PRIMARY KEY,                  -- 'revenue', 'inventory_cost', ...
  label       text NOT NULL UNIQUE,              -- nhãn tiếng Việt chuẩn: 'doanh thu', 'giá trị tồn kho', ...
  unit        text NOT NULL DEFAULT 'đ',
  description text
);

-- ---------------------------------------------------------------------
-- Bảng tổng hợp cho báo cáo và Hermes (cập nhật trong cùng giao dịch áp dụng sự kiện)
-- ---------------------------------------------------------------------
CREATE TABLE daily_product_sales (
  store_id        uuid NOT NULL,
  day             date NOT NULL,                   -- theo giờ Việt Nam
  product_id      uuid NOT NULL,
  qty_milli       bigint NOT NULL DEFAULT 0,
  net_amount      bigint NOT NULL DEFAULT 0,
  cogs            bigint NOT NULL DEFAULT 0,
  returned_qty_milli bigint NOT NULL DEFAULT 0,
  refund_amount   bigint NOT NULL DEFAULT 0,
  cogs_reversed   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, day, product_id)
);
CREATE TABLE daily_store_summary (
  store_id        uuid NOT NULL,
  day             date NOT NULL,
  orders          int NOT NULL DEFAULT 0,
  voided_orders   int NOT NULL DEFAULT 0,
  revenue         bigint NOT NULL DEFAULT 0,       -- tổng đơn hoàn tất
  refunds         bigint NOT NULL DEFAULT 0,
  cash_in         bigint NOT NULL DEFAULT 0,
  transfer_verified bigint NOT NULL DEFAULT 0,
  transfer_manual bigint NOT NULL DEFAULT 0,
  card            bigint NOT NULL DEFAULT 0,
  cogs            bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, day)
);

-- Khung nhìn chỉ đọc cho MCP server của Hermes (role app_ai_ro chỉ được SELECT các view này).
-- security_invoker = on: view chạy với quyền + RLS của người gọi trên các bảng nền,
-- không chạy với quyền chủ view — view không thể là đường vòng qua RLS.
CREATE VIEW v_ai_sales_daily WITH (security_invoker = on) AS
  SELECT s.store_id, s.day, s.orders, s.voided_orders, s.revenue, s.refunds, s.revenue - s.refunds AS net_revenue,
         s.cogs, (s.revenue - s.refunds) - s.cogs AS gross_profit, s.cash_in, s.transfer_verified, s.transfer_manual, s.card
  FROM daily_store_summary s;
CREATE VIEW v_ai_product_daily WITH (security_invoker = on) AS
  SELECT d.store_id, d.day, d.product_id, p.name, p.sku, p.unit, d.qty_milli, d.net_amount, d.cogs,
         d.returned_qty_milli, d.refund_amount, d.cogs_reversed
  FROM daily_product_sales d JOIN products p ON p.id = d.product_id;
CREATE VIEW v_ai_stock_current WITH (security_invoker = on) AS
  SELECT b.store_id, b.product_id, p.name, p.sku, p.unit, b.qty_milli, b.inventory_value,
         CASE WHEN b.qty_milli > 0 THEN (b.inventory_value * 1000 / b.qty_milli) ELSE b.last_unit_cost END AS avg_unit_cost,
         b.updated_at
  FROM stock_balances b JOIN products p ON p.id = b.product_id;
CREATE VIEW v_ai_data_freshness WITH (security_invoker = on) AS
  SELECT d.store_id, d.id AS device_id, d.label, d.last_seen_at, d.last_applied_seq
  FROM devices d WHERE d.revoked_at IS NULL;

-- ---------------------------------------------------------------------
-- Row Level Security — MỌI bảng dữ liệu tenant/cửa hàng
--
-- API đặt trước mỗi request (docs/07, docs/08):
--   SET app.tenant_id = '<uuid khách thuê>';   -- bắt buộc
--   SET app.store_ids = 'uuid1,uuid2';          -- các cửa hàng phiên được phép
--                                               (chấp nhận cả dạng '{uuid,uuid}')
-- Biến chưa đặt hoặc rỗng => NULL/'' => policy không khớp => 0 dòng (mặc định an toàn).
--
-- Phạm vi từng bảng:
--   * tenant_id + store_id : tenant khớp VÀ store thuộc app.store_ids.
--   * chỉ tenant_id        : tenant khớp (danh mục/cấu hình dùng chung mọi cửa hàng của tenant).
--   * chỉ store_id         : store thuộc app.store_ids VÀ store thuộc tenant hiện tại
--                            (tra bảng stores — bản thân stores đã có RLS cấp tenant).
--   * không có cột phạm vi : bảng con, kế thừa qua khóa ngoại tới bảng cha (cùng điều kiện).
--   * tenants              : id = tenant hiện tại.
--   * store_id NULL        : (change_log, audit_log) sự kiện cấp tenant => mọi cửa hàng của
--                            tenant đều thấy; dòng gắn cửa hàng cụ thể chỉ cửa hàng đó thấy.
--   * payment_webhooks     : không có tenant_id — đọc theo intent qua order_code; ghi nguyên
--                            văn không ràng tenant (lúc webhook đến chưa biết tenant — quyền
--                            INSERT do GRANT kiểm soát). Chi tiết trong báo cáo T-015.
--   * catalog.fact_labels  : danh mục tham chiếu TOÀN CỤC — cố ý không RLS.
--   * Partition            : policy chỉ đặt trên bảng CHA; truy vấn qua cha được lọc theo
--                            policy cha, truy vấn thẳng partition bị chặn ở tầng GRANT
--                            (migration không GRANT trên partition).
--
-- Mọi bảng: ENABLE + FORCE ROW LEVEL SECURITY — FORCE nghĩa là kể cả chủ bảng cũng bị lọc;
-- tác vụ vận hành (seed, migration, đối soát) phải dùng role superuser hoặc BYPASSRLS.
-- Mỗi policy có cả USING (dòng cũ khi đọc/sửa/xóa) và WITH CHECK (dòng mới khi ghi) —
-- không tồn tại đường ghi chéo tenant/cửa hàng.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.current_store_ok(s uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT s = ANY (
    string_to_array(
      regexp_replace(COALESCE(current_setting('app.store_ids', true), ''), '[{}"[[:space:]]]', '', 'g'),
      ',')::uuid[]
  )
$$;

-- Bảng chỉ có store_id: store phải nằm trong app.store_ids VÀ thuộc tenant hiện tại.
CREATE OR REPLACE FUNCTION app.store_visible(s uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.current_store_ok(s)
     AND EXISTS (SELECT 1 FROM app.stores st
                 WHERE st.id = s AND st.tenant_id = app.current_tenant_id())
$$;

-- ===== Cấp tenant =====
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_isolation ON tenants
  USING (id = app.current_tenant_id())
  WITH CHECK (id = app.current_tenant_id());

ALTER TABLE stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE stores FORCE ROW LEVEL SECURITY;
CREATE POLICY stores_isolation ON stores
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_isolation ON users
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
CREATE POLICY products_isolation ON products
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE barcodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE barcodes FORCE ROW LEVEL SECURITY;
CREATE POLICY barcodes_isolation ON barcodes
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE ROW LEVEL SECURITY;
CREATE POLICY suppliers_isolation ON suppliers
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

-- ===== Cấp cửa hàng (tenant_id + store_id) =====
ALTER TABLE devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE devices FORCE ROW LEVEL SECURITY;
CREATE POLICY devices_isolation ON devices
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE events_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE events_inbox FORCE ROW LEVEL SECURITY;
CREATE POLICY events_inbox_isolation ON events_inbox
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY orders_isolation ON orders
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY order_lines_isolation ON order_lines
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
CREATE POLICY payments_isolation ON payments
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE returns FORCE ROW LEVEL SECURITY;
CREATE POLICY returns_isolation ON returns
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE shifts FORCE ROW LEVEL SECURITY;
CREATE POLICY shifts_isolation ON shifts
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY cash_movements_isolation ON cash_movements
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE stock_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_ledger_isolation ON stock_ledger
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_balances FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_balances_isolation ON stock_balances
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE purchase_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_receipts_isolation ON purchase_receipts
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE stocktakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE stocktakes FORCE ROW LEVEL SECURITY;
CREATE POLICY stocktakes_isolation ON stocktakes
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE stock_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_counts FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_counts_isolation ON stock_counts
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE payment_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_intents FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_intents_isolation ON payment_intents
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY invoices_isolation ON invoices
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE anomalies ENABLE ROW LEVEL SECURITY;
ALTER TABLE anomalies FORCE ROW LEVEL SECURITY;
CREATE POLICY anomalies_isolation ON anomalies
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY drafts_isolation ON drafts
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE ai_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_conversations_isolation ON ai_conversations
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

ALTER TABLE ai_usage_monthly ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage_monthly FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_usage_monthly_isolation ON ai_usage_monthly
  USING (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id))
  WITH CHECK (tenant_id = app.current_tenant_id() AND app.current_store_ok(store_id));

-- ===== tenant_id + store_id NULL được (sự kiện cấp tenant) =====
ALTER TABLE change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE change_log FORCE ROW LEVEL SECURITY;
CREATE POLICY change_log_isolation ON change_log
  USING (tenant_id = app.current_tenant_id()
         AND (store_id IS NULL OR app.current_store_ok(store_id)))
  WITH CHECK (tenant_id = app.current_tenant_id()
              AND (store_id IS NULL OR app.current_store_ok(store_id)));

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_log_isolation ON audit_log
  USING (tenant_id = app.current_tenant_id()
         AND (store_id IS NULL OR app.current_store_ok(store_id)))
  WITH CHECK (tenant_id = app.current_tenant_id()
              AND (store_id IS NULL OR app.current_store_ok(store_id)));

-- ===== Chỉ có store_id (tenant suy ra qua bảng stores) =====
ALTER TABLE device_pairing_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_pairing_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY device_pairing_codes_isolation ON device_pairing_codes
  USING (app.store_visible(store_id))
  WITH CHECK (app.store_visible(store_id));

ALTER TABLE user_store_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_store_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY user_store_roles_isolation ON user_store_roles
  USING (app.store_visible(store_id))
  WITH CHECK (app.store_visible(store_id));

ALTER TABLE store_product_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_product_prices FORCE ROW LEVEL SECURITY;
CREATE POLICY store_product_prices_isolation ON store_product_prices
  USING (app.store_visible(store_id))
  WITH CHECK (app.store_visible(store_id));

ALTER TABLE daily_product_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_product_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY daily_product_sales_isolation ON daily_product_sales
  USING (app.store_visible(store_id))
  WITH CHECK (app.store_visible(store_id));

ALTER TABLE daily_store_summary ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_store_summary FORCE ROW LEVEL SECURITY;
CREATE POLICY daily_store_summary_isolation ON daily_store_summary
  USING (app.store_visible(store_id))
  WITH CHECK (app.store_visible(store_id));

-- ===== Bảng con: phạm vi kế thừa qua khóa ngoại tới bảng cha =====
ALTER TABLE return_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE return_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY return_lines_isolation ON return_lines
  USING (EXISTS (SELECT 1 FROM returns r
                 WHERE r.id = return_lines.return_id
                   AND r.tenant_id = app.current_tenant_id()
                   AND app.current_store_ok(r.store_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM returns r
                      WHERE r.id = return_lines.return_id
                        AND r.tenant_id = app.current_tenant_id()
                        AND app.current_store_ok(r.store_id)));

ALTER TABLE purchase_receipt_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_receipt_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_receipt_lines_isolation ON purchase_receipt_lines
  USING (EXISTS (SELECT 1 FROM purchase_receipts pr
                 WHERE pr.id = purchase_receipt_lines.receipt_id
                   AND pr.tenant_id = app.current_tenant_id()
                   AND app.current_store_ok(pr.store_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM purchase_receipts pr
                      WHERE pr.id = purchase_receipt_lines.receipt_id
                        AND pr.tenant_id = app.current_tenant_id()
                        AND app.current_store_ok(pr.store_id)));

ALTER TABLE stocktake_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE stocktake_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY stocktake_lines_isolation ON stocktake_lines
  USING (EXISTS (SELECT 1 FROM stocktakes st
                 WHERE st.id = stocktake_lines.stocktake_id
                   AND st.tenant_id = app.current_tenant_id()
                   AND app.current_store_ok(st.store_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM stocktakes st
                      WHERE st.id = stocktake_lines.stocktake_id
                        AND st.tenant_id = app.current_tenant_id()
                        AND app.current_store_ok(st.store_id)));

ALTER TABLE ai_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_messages_isolation ON ai_messages
  USING (EXISTS (SELECT 1 FROM ai_conversations c
                 WHERE c.id = ai_messages.conversation_id
                   AND c.tenant_id = app.current_tenant_id()
                   AND app.current_store_ok(c.store_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM ai_conversations c
                      WHERE c.id = ai_messages.conversation_id
                        AND c.tenant_id = app.current_tenant_id()
                        AND app.current_store_ok(c.store_id)));

ALTER TABLE ai_tool_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_tool_calls FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_tool_calls_isolation ON ai_tool_calls
  USING (EXISTS (SELECT 1 FROM ai_conversations c
                 WHERE c.id = ai_tool_calls.conversation_id
                   AND c.tenant_id = app.current_tenant_id()
                   AND app.current_store_ok(c.store_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM ai_conversations c
                      WHERE c.id = ai_tool_calls.conversation_id
                        AND c.tenant_id = app.current_tenant_id()
                        AND app.current_store_ok(c.store_id)));

-- ===== payment_webhooks: không có tenant_id/store_id =====
-- Đọc: chỉ thấy webhook khớp một payment_intent của tenant/cửa hàng hiện tại
-- (webhook không khớp intent — UNMATCHED, chữ ký sai — chỉ role vận hành/BYPASSRLS thấy).
-- Ghi: CHECK (true) — lúc webhook đến chưa resolve được tenant; endpoint webhook dùng
-- role riêng có quyền INSERT, RLS không chặn lưu nguyên văn để đối soát/kiểm toán.
-- UPDATE/DELETE không có policy => mặc định từ chối: bảng nhật ký chỉ-thêm.
ALTER TABLE payment_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_webhooks FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_webhooks_read ON payment_webhooks FOR SELECT
  USING (EXISTS (SELECT 1 FROM payment_intents i
                 WHERE i.order_code = payment_webhooks.order_code
                   AND i.tenant_id = app.current_tenant_id()
                   AND app.current_store_ok(i.store_id)));
CREATE POLICY payment_webhooks_insert ON payment_webhooks FOR INSERT
  WITH CHECK (true);

-- ---------------------------------------------------------------------
-- Phân quyền CSDL
-- ---------------------------------------------------------------------
-- app_api   : đọc/ghi nghiệp vụ (không phải chủ bảng => RLS có hiệu lực)
-- app_apply : tiến trình áp dụng sự kiện (ghi giao dịch, số dư, tổng hợp)
-- app_ai_ro : MCP server của Hermes, CHỈ SELECT các view v_ai_* và bảng drafts (INSERT trạng thái pending)
-- app_report: bản sao chỉ đọc cho báo cáo nặng
-- Tạo role và GRANT trong migration riêng (không để mật khẩu trong file này).

-- ---------------------------------------------------------------------
-- Partition mẫu (job hằng tháng tạo trước 2 tháng; pg_partman là lựa chọn)
-- ---------------------------------------------------------------------
CREATE TABLE orders_2026_11      PARTITION OF orders      FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE order_lines_2026_11 PARTITION OF order_lines FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE payments_2026_11    PARTITION OF payments    FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE stock_ledger_2026_11 PARTITION OF stock_ledger FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE orders_default      PARTITION OF orders      DEFAULT;
CREATE TABLE order_lines_default PARTITION OF order_lines DEFAULT;
CREATE TABLE payments_default    PARTITION OF payments    DEFAULT;
CREATE TABLE stock_ledger_default PARTITION OF stock_ledger DEFAULT;
