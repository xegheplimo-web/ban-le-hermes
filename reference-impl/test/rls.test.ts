/**
 * rls.test.ts — kiểm chứng Row Level Security của specs/db/cloud-postgres.sql
 * trên PostgreSQL THẬT (service postgres:16 trong CI job `db`, hoặc docker local).
 *
 * Cách chạy:
 *   - CSDL đích phải đã nạp specs/db/cloud-postgres.sql (CI làm bước riêng;
 *     local: `docker exec -i <ctr> psql -U postgres -d <db> -v ON_ERROR_STOP=1 -f - < specs/db/cloud-postgres.sql`).
 *   - Cần `psql` client và quyền tạo role/GRANT (superuser hoặc owner CSDL).
 *   - Biến môi trường:
 *       RLS_PSQL — tiền tố lệnh psql, tách bằng dấu cách. BẮT BUỘC để test chạy;
 *                 không đặt => toàn bộ test SKIP (npm test offline vẫn xanh).
 *                 Ví dụ: RLS_PSQL=psql  |  RLS_PSQL="docker exec -i pg psql"
 *       PG*     — psql tự resolve kết nối (PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE).
 *                 Với `docker exec` thì truyền env qua prefix, vd:
 *                 RLS_PSQL="docker exec -i -e PGUSER=postgres -e PGDATABASE=banle_rls pg psql"
 *
 * Test tạo role rls_app (NOLOGIN) + GRANT mô phỏng app_api + seed 2 tenant/3 cửa hàng,
 * rồi kiểm:
 *   1. Phủ RLS: mọi bảng app (trừ partition) có relrowsecurity + relforcerowsecurity
 *      và ít nhất một policy — tự bắt bảng mới quên RLS.
 *   2. Cách ly: ctx tenant A / store A1 không thấy dòng tenant B lẫn cửa hàng A2.
 *   3. Ghi chéo: INSERT/UPDATE sang tenant/cửa hàng khác bị RLS chặn; ghi đúng phạm vi được.
 *   4. View v_ai_* chịu RLS (security_invoker = on).
 *   5. Partition: truy vấn qua bảng cha được lọc; truy vấn thẳng partition bị từ chối
 *      vì migration không GRANT trên partition.
 *   6. Không đặt app.tenant_id => 0 dòng trên mọi bảng (mặc định an toàn).
 *
 * CSDL phải còn nguyên schema vừa nạp (test không nạp lại); chạy lại cần CSDL mới
 * hoặc dọn dữ liệu seed trước.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const PSQL = process.env.RLS_PSQL;
const RUN = typeof PSQL === 'string' && PSQL.trim().length > 0;
const SKIP = RUN
  ? false
  : 'can Postgres that: dat RLS_PSQL (vd "psql" hoac "docker exec -i <ctr> psql")';
const OPTS: { skip?: string | boolean } = SKIP === false ? {} : { skip: SKIP };

// Role test chuyên dụng (role là đối tượng cluster-global — tránh đụng role
// khác cùng cluster). DROP OWNED dọn grant của lần chạy trước trong CSDL này.
const TEST_ROLE = 'rls_test_app';

// ---------------------------------------------------------------- psql ----
interface PsqlOut {
  code: number;
  out: string;
  err: string;
}

function psql(sql: string): PsqlOut {
  const [bin, ...pre] = (PSQL as string).trim().split(/\s+/);
  const r = spawnSync(bin, [...pre, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], {
    input: sql,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    code: r.status ?? (r.error ? 127 : 0),
    out: r.stdout ?? '',
    err: (r.stderr ?? '') + (r.error ? `\n${r.error.message}` : ''),
  };
}

// ---------------------------------------------------------------- ids -----
// UUID sinh deterministic: U(1) = tenant A, U(2) = tenant B, U(3..5) = cửa hàng.
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TA = U(1);
const TB = U(2);
const SA1 = U(3);
const SA2 = U(4);
const SB1 = U(5);

// ------------------------------------------------------------- ngữ cảnh ----
function ctx(tenant: string | null, storeIds: string[]): string {
  const parts = [`SET ROLE ${TEST_ROLE};`];
  if (tenant !== null) parts.push(`SET app.tenant_id = '${tenant}';`);
  if (storeIds.length > 0) parts.push(`SET app.store_ids = '${storeIds.join(',')}';`);
  return `${parts.join('\n')}\n`;
}
const CTX_A1 = ctx(TA, [SA1]);
const CTX_A12 = ctx(TA, [SA1, SA2]);
const CTX_B1 = ctx(TB, [SB1]);

const TABLES = [
  'tenants', 'stores', 'users', 'products', 'barcodes', 'suppliers',
  'devices', 'device_pairing_codes', 'user_store_roles', 'store_product_prices',
  'events_inbox', 'change_log',
  'orders', 'order_lines', 'payments', 'returns', 'return_lines',
  'shifts', 'cash_movements', 'stock_ledger', 'stock_balances',
  'purchase_receipts', 'purchase_receipt_lines', 'stocktakes', 'stocktake_lines', 'stock_counts',
  'payment_intents', 'payment_webhooks', 'invoices', 'anomalies', 'audit_log', 'drafts',
  'ai_conversations', 'ai_messages', 'ai_tool_calls', 'ai_usage_monthly',
  'daily_product_sales', 'daily_store_summary',
] as const;

function countAll(prefix: string): Record<string, number> {
  const union = TABLES.map((t) => `SELECT '${t}' AS k, count(*) AS n FROM app.${t}`).join(' UNION ALL ');
  const r = psql(`${prefix}SELECT k, n FROM (${union}) AS u ORDER BY k;`);
  assert.equal(r.code, 0, `countAll lỗi:\n${r.err}`);
  const out: Record<string, number> = {};
  for (const line of r.out.split('\n')) {
    const i = line.indexOf('|');
    if (i > 0) out[line.slice(0, i)] = parseInt(line.slice(i + 1), 10);
  }
  return out;
}

function countView(view: string, prefix: string): number {
  const r = psql(`${prefix}SELECT count(*) FROM app.${view};`);
  assert.equal(r.code, 0, `count ${view} lỗi:\n${r.err}`);
  return parseInt(r.out.trim(), 10);
}

// --------------------------------------------------------------- seed ----
// Chạy với quyền superuser/owner: RLS không cản seed (superuser bypass;
// owner cũng bị FORCE chặn nên seed BẮT BUỘC dùng superuser/BYPASSRLS).
// Mỗi bảng có dòng cho (A, store A1), (A, store A2), (B, store B1) khi phạm vi cho phép;
// thêm dòng tenant-level / store_id NULL để kiểm nhánh đó.
const SEED = `
INSERT INTO app.tenants(id, name) VALUES ('${TA}', 'Tenant A'), ('${TB}', 'Tenant B');
INSERT INTO app.stores(id, tenant_id, name) VALUES
  ('${SA1}', '${TA}', 'Cua hang A1'), ('${SA2}', '${TA}', 'Cua hang A2'), ('${SB1}', '${TB}', 'Cua hang B1');
INSERT INTO app.users(id, tenant_id, name) VALUES ('${U(20)}', '${TA}', 'User A'), ('${U(21)}', '${TB}', 'User B');
INSERT INTO app.products(id, tenant_id, name, sell_price, sku) VALUES
  ('${U(10)}', '${TA}', 'SP A', 1000, 'SPA'), ('${U(11)}', '${TB}', 'SP B', 2000, 'SPB');
INSERT INTO app.suppliers(id, tenant_id, name) VALUES ('${U(180)}', '${TA}', 'NCC A'), ('${U(181)}', '${TB}', 'NCC B');
INSERT INTO app.devices(id, tenant_id, store_id, label, doc_prefix, token_hash) VALUES
  ('${U(30)}', '${TA}', '${SA1}', 'Quay A1', 'QA1', 'th1'),
  ('${U(31)}', '${TA}', '${SA2}', 'Quay A2', 'QA2', 'th2'),
  ('${U(32)}', '${TB}', '${SB1}', 'Quay B1', 'QB1', 'th3');
INSERT INTO app.device_pairing_codes(code, store_id, created_by, expires_at) VALUES
  ('PAIR-A1', '${SA1}', '${U(20)}', '2027-01-01T00:00:00Z'),
  ('PAIR-A2', '${SA2}', '${U(20)}', '2027-01-01T00:00:00Z'),
  ('PAIR-B1', '${SB1}', '${U(21)}', '2027-01-01T00:00:00Z');
INSERT INTO app.user_store_roles(user_id, store_id, role) VALUES
  ('${U(20)}', '${SA1}', 'cashier'), ('${U(20)}', '${SA2}', 'manager'), ('${U(21)}', '${SB1}', 'owner');
INSERT INTO app.barcodes(tenant_id, code, product_id) VALUES ('${TA}', 'BC-A1', '${U(10)}'), ('${TB}', 'BC-B1', '${U(11)}');
INSERT INTO app.store_product_prices(store_id, product_id, sell_price) VALUES
  ('${SA1}', '${U(10)}', 1100), ('${SA2}', '${U(10)}', 1200), ('${SB1}', '${U(11)}', 2100);
INSERT INTO app.events_inbox(event_id, tenant_id, store_id, device_id, device_epoch, device_seq, event_type, occurred_at, payload) VALUES
  ('${U(170)}', '${TA}', '${SA1}', '${U(30)}', 1, 1, 'sale.test', '2026-11-10T03:00:00Z', '{}'),
  ('${U(171)}', '${TA}', '${SA2}', '${U(31)}', 1, 1, 'sale.test', '2026-11-10T03:00:00Z', '{}'),
  ('${U(172)}', '${TB}', '${SB1}', '${U(32)}', 1, 1, 'sale.test', '2026-11-10T03:00:00Z', '{}');
INSERT INTO app.change_log(tenant_id, store_id, entity, entity_id, data) VALUES
  ('${TA}', NULL, 'product', 'p-tenant', '{}'),
  ('${TA}', '${SA1}', 'product', 'p-a1', '{}'),
  ('${TA}', '${SA2}', 'product', 'p-a2', '{}'),
  ('${TB}', NULL, 'product', 'p-b-tenant', '{}'),
  ('${TB}', '${SB1}', 'product', 'p-b1', '{}');
INSERT INTO app.shifts(id, tenant_id, store_id, device_id, cashier_id, status, opening_cash, opened_at) VALUES
  ('${U(40)}', '${TA}', '${SA1}', '${U(30)}', '${U(20)}', 'open', 0, '2026-11-10T02:00:00Z'),
  ('${U(41)}', '${TA}', '${SA2}', '${U(31)}', '${U(20)}', 'open', 0, '2026-11-10T02:00:00Z'),
  ('${U(42)}', '${TB}', '${SB1}', '${U(32)}', '${U(21)}', 'open', 0, '2026-11-10T02:00:00Z');
INSERT INTO app.orders(id, tenant_id, store_id, device_id, shift_id, doc_no, cashier_id, status, subtotal, discount_total, total, payment_status, created_at) VALUES
  ('${U(50)}', '${TA}', '${SA1}', '${U(30)}', '${U(40)}', 'HD-A1-1', '${U(20)}', 'completed', 1000, 0, 1000, 'paid', '2026-11-10T03:00:00Z'),
  ('${U(51)}', '${TA}', '${SA2}', '${U(31)}', '${U(41)}', 'HD-A2-1', '${U(20)}', 'completed', 1000, 0, 1000, 'paid', '2027-02-10T03:00:00Z'),
  ('${U(52)}', '${TB}', '${SB1}', '${U(32)}', '${U(42)}', 'HD-B1-1', '${U(21)}', 'completed', 2000, 0, 2000, 'paid', '2026-11-10T03:00:00Z');
INSERT INTO app.order_lines(id, order_id, tenant_id, store_id, line_no, product_id, name_snapshot, qty_milli, list_price, unit_price, gross_amount, line_discount, order_discount_alloc, net_amount, created_at) VALUES
  ('${U(60)}', '${U(50)}', '${TA}', '${SA1}', 1, '${U(10)}', 'SP A', 1000, 1000, 1000, 1000, 0, 0, 1000, '2026-11-10T03:00:00Z'),
  ('${U(61)}', '${U(51)}', '${TA}', '${SA2}', 1, '${U(10)}', 'SP A', 1000, 1000, 1000, 1000, 0, 0, 1000, '2027-02-10T03:00:00Z'),
  ('${U(62)}', '${U(52)}', '${TB}', '${SB1}', 1, '${U(11)}', 'SP B', 1000, 2000, 2000, 2000, 0, 0, 2000, '2026-11-10T03:00:00Z');
INSERT INTO app.payments(id, order_id, tenant_id, store_id, method, amount, verification, created_at) VALUES
  ('${U(70)}', '${U(50)}', '${TA}', '${SA1}', 'cash', 1000, 'cash', '2026-11-10T03:00:00Z'),
  ('${U(71)}', '${U(51)}', '${TA}', '${SA2}', 'cash', 1000, 'cash', '2027-02-10T03:00:00Z'),
  ('${U(72)}', '${U(52)}', '${TB}', '${SB1}', 'cash', 2000, 'cash', '2026-11-10T03:00:00Z');
INSERT INTO app.returns(id, tenant_id, store_id, device_id, doc_no, original_order_id, shift_id, refund_total, refund_method, reason, created_by, created_at) VALUES
  ('${U(80)}', '${TA}', '${SA1}', '${U(30)}', 'TH-A1-1', '${U(50)}', '${U(40)}', 1000, 'cash', 'test', '${U(20)}', '2026-11-10T04:00:00Z'),
  ('${U(81)}', '${TA}', '${SA2}', '${U(31)}', 'TH-A2-1', '${U(51)}', '${U(41)}', 1000, 'cash', 'test', '${U(20)}', '2027-02-10T04:00:00Z'),
  ('${U(82)}', '${TB}', '${SB1}', '${U(32)}', 'TH-B1-1', '${U(52)}', '${U(42)}', 2000, 'cash', 'test', '${U(21)}', '2026-11-10T04:00:00Z');
INSERT INTO app.return_lines(id, return_id, order_line_id, product_id, qty_milli, refund_amount, restock, cogs_portion, cogs_reversed) VALUES
  ('${U(83)}', '${U(80)}', '${U(60)}', '${U(10)}', 1000, 1000, true, 0, 0),
  ('${U(84)}', '${U(81)}', '${U(61)}', '${U(10)}', 1000, 1000, true, 0, 0),
  ('${U(85)}', '${U(82)}', '${U(62)}', '${U(11)}', 1000, 2000, true, 0, 0);
INSERT INTO app.cash_movements(id, tenant_id, store_id, shift_id, kind, amount, reason, user_id, created_at) VALUES
  ('${U(90)}', '${TA}', '${SA1}', '${U(40)}', 'in', 1000, 'test', '${U(20)}', '2026-11-10T02:30:00Z'),
  ('${U(91)}', '${TA}', '${SA2}', '${U(41)}', 'in', 1000, 'test', '${U(20)}', '2026-11-10T02:30:00Z'),
  ('${U(92)}', '${TB}', '${SB1}', '${U(42)}', 'in', 1000, 'test', '${U(21)}', '2026-11-10T02:30:00Z');
INSERT INTO app.stock_ledger(tenant_id, store_id, product_id, qty_delta_milli, value_delta, kind, ref_type, ref_id, occurred_at) VALUES
  ('${TA}', '${SA1}', '${U(10)}', 1000, 5000, 'opening', 'seed', '${U(200)}', '2026-11-10T01:00:00Z'),
  ('${TA}', '${SA2}', '${U(10)}', 1000, 5000, 'opening', 'seed', '${U(201)}', '2027-02-10T01:00:00Z'),
  ('${TB}', '${SB1}', '${U(11)}', 1000, 9000, 'opening', 'seed', '${U(202)}', '2026-11-10T01:00:00Z');
INSERT INTO app.purchase_receipts(id, tenant_id, store_id, doc_no, status, created_by, created_at) VALUES
  ('${U(100)}', '${TA}', '${SA1}', 'PN-A1-1', 'draft', '${U(20)}', '2026-11-10T05:00:00Z'),
  ('${U(101)}', '${TA}', '${SA2}', 'PN-A2-1', 'draft', '${U(20)}', '2026-11-10T05:00:00Z'),
  ('${U(102)}', '${TB}', '${SB1}', 'PN-B1-1', 'draft', '${U(21)}', '2026-11-10T05:00:00Z');
INSERT INTO app.purchase_receipt_lines(id, receipt_id, product_id, qty_milli, unit_cost, amount) VALUES
  ('${U(110)}', '${U(100)}', '${U(10)}', 1000, 4000, 4000000),
  ('${U(111)}', '${U(101)}', '${U(10)}', 1000, 4000, 4000000),
  ('${U(112)}', '${U(102)}', '${U(11)}', 1000, 8000, 8000000);
INSERT INTO app.stocktakes(id, tenant_id, store_id, doc_no, status, created_at) VALUES
  ('${U(120)}', '${TA}', '${SA1}', 'KK-A1-1', 'counting', '2026-11-10T06:00:00Z'),
  ('${U(121)}', '${TA}', '${SA2}', 'KK-A2-1', 'counting', '2026-11-10T06:00:00Z'),
  ('${U(122)}', '${TB}', '${SB1}', 'KK-B1-1', 'counting', '2026-11-10T06:00:00Z');
INSERT INTO app.stocktake_lines(stocktake_id, product_id, counted_qty_milli, system_qty_at_count, counted_at, counted_by) VALUES
  ('${U(120)}', '${U(10)}', 900, 1000, '2026-11-10T06:30:00Z', '${U(20)}'),
  ('${U(121)}', '${U(10)}', 900, 1000, '2026-11-10T06:30:00Z', '${U(20)}'),
  ('${U(122)}', '${U(11)}', 900, 1000, '2026-11-10T06:30:00Z', '${U(21)}');
INSERT INTO app.stock_counts(tenant_id, store_id, stocktake_id, product_id, counted_at, counted_qty_milli) VALUES
  ('${TA}', '${SA1}', '${U(120)}', '${U(10)}', '2026-11-10T06:30:00Z', 900),
  ('${TA}', '${SA2}', '${U(121)}', '${U(10)}', '2026-11-10T06:30:00Z', 900),
  ('${TB}', '${SB1}', '${U(122)}', '${U(11)}', '2026-11-10T06:30:00Z', 900);
INSERT INTO app.payment_intents(id, tenant_id, store_id, device_id, client_txn_id, order_code, amount, status, expires_at) VALUES
  ('${U(130)}', '${TA}', '${SA1}', '${U(30)}', '${U(210)}', 900001, 1000, 'created', '2027-01-01T00:00:00Z'),
  ('${U(131)}', '${TA}', '${SA2}', '${U(31)}', '${U(211)}', 900002, 1000, 'created', '2027-01-01T00:00:00Z'),
  ('${U(132)}', '${TB}', '${SB1}', '${U(32)}', '${U(212)}', 900003, 2000, 'created', '2027-01-01T00:00:00Z');
INSERT INTO app.payment_webhooks(provider, signature_ok, order_code, body, result) VALUES
  ('payos', true, 900001, '{}', 'VERIFIED'),
  ('payos', true, 900002, '{}', 'VERIFIED'),
  ('payos', true, 900003, '{}', 'VERIFIED'),
  ('payos', false, 999999, '{}', 'BAD_SIGNATURE');
INSERT INTO app.invoices(id, tenant_id, store_id, order_id, status) VALUES
  ('${U(140)}', '${TA}', '${SA1}', '${U(50)}', 'queued'),
  ('${U(141)}', '${TA}', '${SA2}', '${U(51)}', 'queued'),
  ('${U(142)}', '${TB}', '${SB1}', '${U(52)}', 'queued');
INSERT INTO app.anomalies(tenant_id, store_id, kind, severity) VALUES
  ('${TA}', '${SA1}', 'negative_stock', 'info'),
  ('${TA}', '${SA2}', 'negative_stock', 'info'),
  ('${TB}', '${SB1}', 'negative_stock', 'info');
INSERT INTO app.audit_log(tenant_id, store_id, source, at, action, entity, entity_id, prev_hash, hash) VALUES
  ('${TA}', '${SA1}', 'pos', '2026-11-10T07:30:00Z', 'seed', 'seed', 'a1', 'p', 'h-al1'),
  ('${TA}', NULL, 'system', '2026-11-10T07:31:00Z', 'seed', 'seed', 'tenant', 'p', 'h-al2'),
  ('${TA}', '${SA2}', 'pos', '2026-11-10T07:32:00Z', 'seed', 'seed', 'a2', 'p', 'h-al3'),
  ('${TB}', '${SB1}', 'pos', '2026-11-10T07:33:00Z', 'seed', 'seed', 'b1', 'p', 'h-al4'),
  ('${TB}', NULL, 'system', '2026-11-10T07:34:00Z', 'seed', 'seed', 'tenant-b', 'p', 'h-al5');
INSERT INTO app.drafts(id, tenant_id, store_id, kind, status, created_by, payload, expires_at) VALUES
  ('${U(150)}', '${TA}', '${SA1}', 'purchase_receipt', 'pending', 'test', '{}', '2027-01-01T00:00:00Z'),
  ('${U(151)}', '${TA}', '${SA2}', 'purchase_receipt', 'pending', 'test', '{}', '2027-01-01T00:00:00Z'),
  ('${U(152)}', '${TB}', '${SB1}', 'purchase_receipt', 'pending', 'test', '{}', '2027-01-01T00:00:00Z');
INSERT INTO app.ai_conversations(id, tenant_id, store_id, user_id) VALUES
  ('${U(160)}', '${TA}', '${SA1}', '${U(20)}'),
  ('${U(161)}', '${TA}', '${SA2}', '${U(20)}'),
  ('${U(162)}', '${TB}', '${SB1}', '${U(21)}');
INSERT INTO app.ai_messages(conversation_id, role, content) VALUES
  ('${U(160)}', 'user', 'cau hoi A1'), ('${U(161)}', 'user', 'cau hoi A2'), ('${U(162)}', 'user', 'cau hoi B1');
INSERT INTO app.ai_tool_calls(conversation_id, tool, params, result_digest, status) VALUES
  ('${U(160)}', 'sales.daily', '{}', 'd1', 'ok'),
  ('${U(161)}', 'sales.daily', '{}', 'd2', 'ok'),
  ('${U(162)}', 'sales.daily', '{}', 'd3', 'ok');
INSERT INTO app.ai_usage_monthly(tenant_id, store_id, month) VALUES
  ('${TA}', '${SA1}', '2026-11-01'), ('${TA}', '${SA2}', '2026-11-01'), ('${TB}', '${SB1}', '2026-11-01');
INSERT INTO app.daily_product_sales(store_id, day, product_id) VALUES
  ('${SA1}', '2026-11-10', '${U(10)}'), ('${SA2}', '2026-11-10', '${U(10)}'), ('${SB1}', '2026-11-10', '${U(11)}');
INSERT INTO app.daily_store_summary(store_id, day) VALUES
  ('${SA1}', '2026-11-10'), ('${SA2}', '2026-11-10'), ('${SB1}', '2026-11-10');
`;

const SETUP = `
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${TEST_ROLE}') THEN
    EXECUTE 'DROP OWNED BY ${TEST_ROLE}';
  END IF;
END $$;
DROP ROLE IF EXISTS ${TEST_ROLE};
CREATE ROLE ${TEST_ROLE} NOLOGIN;
GRANT USAGE ON SCHEMA app TO ${TEST_ROLE};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO ${TEST_ROLE};
REVOKE ALL ON app.orders_2026_11, app.orders_default, app.order_lines_2026_11, app.order_lines_default,
  app.payments_2026_11, app.payments_default, app.stock_ledger_2026_11, app.stock_ledger_default FROM ${TEST_ROLE};
GRANT USAGE ON ALL SEQUENCES IN SCHEMA app TO ${TEST_ROLE};
-- Dọn dữ liệu seed của lần chạy trước (giữ nguyên schema + trạng thái RLS —
-- nhờ vậy có thể chạy lại trên cùng CSDL, kể cả sau khi cố tình tắt RLS để kiểm đảo ngược).
TRUNCATE ${TABLES.map((t) => `app.${t}`).join(', ')} CASCADE;
${SEED}
`;

// ------------------------------------------------------------ kỳ vọng ----
// ctx tenant A + store_ids={A1}: mọi bảng đúng 1 dòng nhìn thấy, TRỪ:
//   stores=2       (cấp tenant: thấy cả A1 lẫn A2)
//   change_log=2   (dòng store NULL cấp tenant + dòng gắn A1)
//   audit_log=2    (như change_log)
const EXPECTED_A1: Record<string, number> = Object.fromEntries(TABLES.map((t) => [t, 1]));
EXPECTED_A1.stores = 2;
EXPECTED_A1.change_log = 2;
EXPECTED_A1.audit_log = 2;

const VIEWS = ['v_ai_sales_daily', 'v_ai_product_daily', 'v_ai_stock_current', 'v_ai_data_freshness'] as const;

before(() => {
  if (!RUN) return;
  const r = psql(SETUP);
  assert.equal(r.code, 0, `setup (role+grant+seed) lỗi:\n${r.err}`);
});

// ---------------------------------------------------------------- test ---
test('phủ RLS: mọi bảng app (trừ partition) bật RLS + FORCE và có policy', OPTS, () => {
  const r = psql(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relkind IN ('r','p') AND NOT c.relispartition
      AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)
    ORDER BY 1;
    SELECT '--no-policy--';
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relkind IN ('r','p') AND NOT c.relispartition
      AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
    ORDER BY 1;
  `);
  assert.equal(r.code, 0, r.err);
  const lines = r.out.split('\n').map((l) => l.trim()).filter(Boolean);
  const sep = lines.indexOf('--no-policy--');
  assert.deepEqual(lines.slice(0, sep), [], 'bảng thiếu ENABLE/FORCE RLS');
  assert.deepEqual(lines.slice(sep + 1), [], 'bảng thiếu policy');
});

test('view v_ai_* đều security_invoker = on', OPTS, () => {
  const r = psql(`
    SELECT c.relname || '|' || COALESCE(c.reloptions::text, '')
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relkind = 'v' ORDER BY 1;
  `);
  assert.equal(r.code, 0, r.err);
  const got = new Map(r.out.split('\n').filter(Boolean).map((l) => l.split('|') as [string, string]));
  for (const v of VIEWS) {
    assert.ok(got.has(v), `thiếu view ${v}`);
    assert.match(got.get(v) ?? '', /security_invoker=on/, `${v} chưa security_invoker`);
  }
});

test('cách ly đọc: ctx A/{A1} không thấy dòng tenant B lẫn cửa hàng A2', OPTS, () => {
  assert.deepEqual(countAll(CTX_A1), EXPECTED_A1);
});

test('ctx A/{A1,A2} thấy cả hai cửa hàng; ctx B/{B1} chỉ thấy của B', OPTS, () => {
  // ctx A/{A1,A2}: bảng cấp cửa hàng nhân đôi so với {A1}; bảng cấp tenant giữ nguyên;
  // change_log/audit_log thêm dòng store NULL cấp tenant => 3.
  const TENANT_LEVEL = new Set(['tenants', 'stores', 'users', 'products', 'barcodes', 'suppliers',
    'change_log', 'audit_log']);
  const expectedA12: Record<string, number> = { ...EXPECTED_A1, change_log: 3, audit_log: 3 };
  for (const t of TABLES) if (!TENANT_LEVEL.has(t)) expectedA12[t] = 2;
  assert.deepEqual(countAll(CTX_A12), expectedA12);
  // ctx B/{B1}: tenant B chỉ có 1 cửa hàng; mọi bảng đúng 1 dòng nhìn thấy,
  // TRỪ change_log/audit_log = 2 (dòng gắn B1 + dòng store NULL cấp tenant).
  const expectedB1 = Object.fromEntries(TABLES.map((t) => [t, t === 'change_log' || t === 'audit_log' ? 2 : 1]));
  assert.deepEqual(countAll(CTX_B1), expectedB1);
});

test('view v_ai_* chịu RLS của bảng nền', OPTS, () => {
  for (const v of VIEWS) assert.equal(countView(v, CTX_A1), 1, `${v} phải trả đúng 1 dòng của A1`);
  assert.equal(countView('v_ai_sales_daily', CTX_B1), 1, 'B thấy đúng 1 dòng của mình');
  assert.equal(countView('v_ai_sales_daily', ctx(null, [])), 0, 'không ctx => view trả 0 dòng');
});

test('partition: lọc qua bảng cha, cấm truy vấn thẳng partition', OPTS, () => {
  // orders A1 nằm trong orders_2026_11, A2 trong orders_default — qua cha đều thấy đúng 1.
  assert.equal(parseInt(psql(`${CTX_A1}SELECT count(*) FROM app.orders;`).out.trim(), 10), 1);
  assert.equal(parseInt(psql(`${CTX_A12}SELECT count(*) FROM app.orders;`).out.trim(), 10), 2);
  const direct = psql(`${CTX_A1}SELECT count(*) FROM app.orders_2026_11;`);
  assert.notEqual(direct.code, 0, 'truy vấn thẳng partition phải bị từ chối');
  assert.match(direct.err, /permission denied/, `lỗi lạ: ${direct.err}`);
});

test('không đặt app.tenant_id => 0 dòng trên mọi bảng', OPTS, () => {
  const zero: Record<string, number> = Object.fromEntries(TABLES.map((t) => [t, 0]));
  assert.deepEqual(countAll(ctx(null, [])), zero);
});

test('tenant đặt nhưng store_ids rỗng => bảng cấp cửa hàng = 0, cấp tenant vẫn thấy', OPTS, () => {
  const c = countAll(ctx(TA, []));
  assert.equal(c.daily_store_summary, 0);
  assert.equal(c.orders, 0);
  assert.equal(c.products, 1);
  assert.equal(c.stores, 2);
});

test('ghi chéo tenant/cửa hàng bị RLS chặn; ghi đúng phạm vi được phép', OPTS, () => {
  const bad = (sql: string, label: string) => {
    const r = psql(`${CTX_A1}${sql}`);
    assert.notEqual(r.code, 0, `${label}: đáng lẽ bị chặn nhưng thành công`);
    assert.match(r.err, /row-level security|permission denied/, `${label}: lỗi lạ ${r.err}`);
  };
  bad(`INSERT INTO app.products(id, tenant_id, name, sell_price) VALUES ('${U(300)}', '${TB}', 'Hack', 1);`, 'insert products tenant B');
  bad(`INSERT INTO app.daily_store_summary(store_id, day) VALUES ('${SB1}', '2026-11-11');`, 'insert daily_store_summary store B');
  bad(`INSERT INTO app.daily_store_summary(store_id, day) VALUES ('${SA2}', '2026-11-11');`, 'insert daily_store_summary store A2 (ngoài store_ids)');
  bad(`INSERT INTO app.change_log(tenant_id, store_id, entity, entity_id, data) VALUES ('${TA}', '${SA2}', 'product', 'x', '{}');`, 'insert change_log store A2');
  bad(`INSERT INTO app.orders(id, tenant_id, store_id, device_id, shift_id, doc_no, cashier_id, status, subtotal, discount_total, total, payment_status, created_at)
       VALUES ('${U(310)}', '${TB}', '${SB1}', '${U(32)}', '${U(42)}', 'HD-X', '${U(21)}', 'completed', 1, 0, 1, 'paid', '2026-11-10T08:00:00Z');`, 'insert orders tenant B');
  bad(`INSERT INTO app.return_lines(id, return_id, order_line_id, product_id, qty_milli, refund_amount, restock, cogs_portion, cogs_reversed)
       VALUES ('${U(311)}', '${U(82)}', '${U(62)}', '${U(11)}', 1000, 2000, true, 0, 0);`, 'insert return_lines của return tenant B');
  bad(`UPDATE app.products SET tenant_id = '${TB}' WHERE id = '${U(10)}';`, 'update products sang tenant B');

  // Ghi đúng phạm vi: được phép.
  const ok = psql(`${CTX_A1}
    INSERT INTO app.products(id, tenant_id, name, sell_price) VALUES ('${U(301)}', '${TA}', 'SP A moi', 500);
    INSERT INTO app.daily_store_summary(store_id, day) VALUES ('${SA1}', '2026-11-11');
    INSERT INTO app.payment_webhooks(provider, signature_ok, order_code, body, result)
      VALUES ('payos', true, 900001, '{}', 'VERIFIED');
  `);
  assert.equal(ok.code, 0, `ghi đúng phạm vi phải thành công:\n${ok.err}`);
  // webhook vừa ghi khớp intent của A1 => ctx A1 thấy 2, ctx B1 vẫn chỉ thấy của B.
  assert.equal(countAll(CTX_A1).payment_webhooks, 2);
  assert.equal(countAll(CTX_B1).payment_webhooks, 1);
});
