/**
 * MÔ PHỎNG PHÍA ĐÁM MÂY (bản mẫu tham chiếu, SQLite trong bộ nhớ).
 * Bản thật: PostgreSQL + API (specs/db/cloud-postgres.sql, specs/api/openapi.yaml).
 *
 * Nguyên tắc áp dụng sự kiện từ quầy:
 *   - Quầy báo SỰ THẬT đã xảy ra (đã thu tiền, hàng đã ra khỏi cửa). Đám mây KHÔNG từ chối sự thật;
 *     nó ghi nhận và GẮN CỜ bất thường (tồn âm, trả vượt, chênh quỹ...) cho chủ xử lý.
 *   - Chỉ từ chối sự kiện sai định dạng hoặc từ máy không được phép.
 *   - Áp dụng đúng thứ tự device_seq, mỗi sự kiện một giao dịch, trùng event_id = bỏ qua.
 *   - Giá vốn tính tại đây (bình quân gia quyền di động), theo thứ tự sự kiện đến.
 */
import { readFileSync } from 'node:fs';
import type { Db, Row } from './db.ts';
import { openDbWithSchema, tx, one, all, run } from './db.ts';
import { AppError, uuidv7, hashPin, mulDivRound, mulDivFloor } from './util.ts';
import { verifyPayosWebhook } from './payos.ts';
import type { PendingEvent, PullResponse } from './pos.ts';

const SCHEMA = readFileSync(new URL('./cloud-sim.sql', import.meta.url), 'utf8');

export interface PushResult {
  appliedThroughSeq: number;
  expectedNextSeq: number;
  results: { eventId: string; status: 'applied' | 'duplicate' | 'rejected'; reason?: string }[];
}

export class CloudSim {
  readonly db: Db;
  private clock: () => Date;

  constructor(path = ':memory:', clock?: () => Date) {
    this.db = openDbWithSchema(path, SCHEMA);
    this.clock = clock ?? (() => new Date());
  }

  now(): string {
    return this.clock().toISOString();
  }

  // ------------------------------------------------------------------
  // Quản trị danh mục (web quản trị gọi)
  // ------------------------------------------------------------------
  private logChange(entity: string, id: string, data: unknown): void {
    run(this.db, 'INSERT INTO change_log (entity, entity_id, data) VALUES (?, ?, ?)', entity, id, JSON.stringify(data));
  }

  registerDevice(deviceId: string, storeId: string): void {
    run(this.db, 'INSERT OR IGNORE INTO devices (device_id, store_id) VALUES (?, ?)', deviceId, storeId);
  }

  revokeDevice(deviceId: string): void {
    run(this.db, 'UPDATE devices SET revoked = 1 WHERE device_id = ?', deviceId);
  }

  createUser(u: { id?: string; name: string; role: string; pin: string }): string {
    const id = u.id ?? uuidv7();
    const row = { id, name: u.name, role: u.role, pin_hash: hashPin(u.pin), active: 1, version: 1 };
    run(this.db, 'INSERT INTO users (id, name, role, pin_hash, active, version) VALUES (?, ?, ?, ?, ?, ?)',
      id, row.name, row.role, row.pin_hash, 1, 1);
    this.logChange('user', id, row);
    return id;
  }

  createProduct(p: { id?: string; sku?: string; name: string; unit?: string; sellPrice: number; trackStock?: boolean; isWeighed?: boolean; barcodes?: { code: string; qtyMilli?: number }[] }): string {
    const id = p.id ?? uuidv7();
    const row = {
      id, sku: p.sku ?? null, name: p.name, unit: p.unit ?? 'cái', sell_price: p.sellPrice,
      is_weighed: p.isWeighed ? 1 : 0, track_stock: p.trackStock === false ? 0 : 1, active: 1, version: 1,
    };
    run(this.db,
      `INSERT INTO products (id, sku, name, unit, sell_price, is_weighed, track_stock, active, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, row.sku, row.name, row.unit, row.sell_price, row.is_weighed, row.track_stock, 1, 1);
    this.logChange('product', id, row);
    for (const b of p.barcodes ?? []) {
      const br = { code: b.code, product_id: id, qty_milli: b.qtyMilli ?? 1000 };
      run(this.db, 'INSERT INTO barcodes (code, product_id, qty_milli) VALUES (?, ?, ?)', br.code, id, br.qty_milli);
      this.logChange('barcode', b.code, br);
    }
    run(this.db, 'INSERT INTO stock (product_id) VALUES (?)', id);
    return id;
  }

  updateSellPrice(productId: string, sellPrice: number): void {
    run(this.db, 'UPDATE products SET sell_price = ?, version = version + 1 WHERE id = ?', sellPrice, productId);
    this.logChange('product', productId, one(this.db, 'SELECT * FROM products WHERE id = ?', productId));
  }

  setOpeningStock(productId: string, qtyMilli: number, unitCost: number): void {
    tx(this.db, () => {
      const vd = this.receiveDelta(productId, qtyMilli, unitCost);
      this.postMovement(productId, qtyMilli, vd, 'opening', 'opening', productId, null, this.now(), null, null, unitCost);
      this.emitStock(productId);
    });
  }

  // ------------------------------------------------------------------
  // Sổ kho và giá vốn bình quân gia quyền di động
  //
  // Một cửa duy nhất đổi tồn: postMovement() chỉ GHI vào ledger; số dư stock
  // do trigger trg_ledger_apply_stock (cloud-sim.sql) cộng dồn — ứng dụng
  // không tự UPDATE stock. Mọi thay đổi tồn, kể cả dòng bù
  // stocktake_correction, đều đi qua cửa này.
  // value_delta = thay đổi GIÁ TRỊ TỒN (đồng), khác với giá vốn dòng bán:
  // khi bán vượt tồn, giá trị tồn chỉ về 0 còn giá vốn ước tính vẫn ghi vào
  // sale_lines.cogs cho báo cáo.
  // ------------------------------------------------------------------
  private stockRow(pid: string): Row {
    let s = one(this.db, 'SELECT * FROM stock WHERE product_id = ?', pid);
    if (!s) {
      run(this.db, 'INSERT INTO stock (product_id) VALUES (?)', pid);
      s = one(this.db, 'SELECT * FROM stock WHERE product_id = ?', pid)!;
    }
    return s;
  }

  private anomaly(kind: string, severity: 'info' | 'warn' | 'error', refType: string, refId: string, details: unknown): void {
    run(this.db, 'INSERT INTO anomalies (kind, severity, ref_type, ref_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      kind, severity, refType, refId, JSON.stringify(details), this.now());
  }

  private emitStock(pid: string): void {
    const s = this.stockRow(pid);
    this.logChange('stock', pid, { product_id: pid, qty_milli: s.qty_milli });
  }

  /** Xuất kho: trả về giá vốn dòng bán và delta giá trị tồn. Đủ tồn => tỷ lệ theo giá trị tồn (xuất hết = đúng toàn bộ giá trị, không lệch đồng nào). */
  private issueCost(pid: string, q: number): { cogs: number; valueDelta: number } {
    const s = this.stockRow(pid);
    const qty = s.qty_milli as number, value = s.inventory_value as number, last = s.last_unit_cost as number;
    if (qty >= q) {
      const cogs = qty > 0 ? mulDivRound(value, q, qty) : 0;
      return { cogs, valueDelta: -cogs };
    }
    // Bán vượt tồn ghi sổ: phần còn tồn lấy hết giá trị, phần thiếu ước theo giá nhập gần nhất.
    // Giá trị tồn về 0 nên delta sổ = -value; phần ước chỉ nằm trong cogs của dòng bán.
    const covered = Math.max(qty, 0);
    const cogs = (covered > 0 ? value : 0) + mulDivRound(last, q - covered, 1000);
    return { cogs, valueDelta: -value };
  }

  /** Nhập kho với đơn giá: trả về delta giá trị tồn. Ghi nhận lệch giá khi bù phần đã bán âm. */
  private receiveDelta(pid: string, q: number, unitCost: number): number {
    const s = this.stockRow(pid);
    const qty = s.qty_milli as number, value = s.inventory_value as number, last = s.last_unit_cost as number;
    const newQty = qty + q;
    let newValue: number;
    if (qty < 0) {
      // Bù phần đã bán âm: phần đó đã ước giá vốn theo giá cũ, chênh lệch ghi nhận để kế toán xử lý
      const filled = Math.min(-qty, q);
      const variance = mulDivRound(unitCost - last, filled, 1000);
      if (variance !== 0) this.anomaly('cost_variance', 'info', 'product', pid, { reason: 'bán âm rồi mới nhập', variance });
      newValue = newQty > 0 ? mulDivRound(unitCost, newQty, 1000) : 0;
    } else {
      newValue = value + mulDivRound(unitCost, q, 1000);
    }
    return newValue - value;
  }

  /** Nhận lại hàng (hủy đơn, khách trả) với giá trị đã xuất trước đó. */
  private putBackDelta(pid: string, q: number, valueBack: number): number {
    const s = this.stockRow(pid);
    const qty = s.qty_milli as number, value = s.inventory_value as number;
    const newQty = qty + q;
    const newValue = qty >= 0 ? value + valueBack : (newQty > 0 ? mulDivRound(valueBack, newQty, q) : 0);
    return newValue - value;
  }

  /** Đơn giá cho biến động dương không rõ giá (kiểm kê thừa, điều chỉnh tăng): bình quân hiện tại (hoặc giá nhập gần nhất). */
  private averageCost(pid: string): number {
    const s = this.stockRow(pid);
    const qty = s.qty_milli as number, value = s.inventory_value as number;
    return qty > 0 ? mulDivRound(value, 1000, qty) : (s.last_unit_cost as number);
  }

  /**
   * CỬA DUY NHẤT ghi sổ kho: chỉ INSERT vào ledger, trigger cập nhật stock.
   * Biến động có occurred_at <= counted_at của mốc kiểm kê gần nhất
   * (stock_counts) nghĩa là "đến muộn" — số đếm đã phản ánh sự kiện đó —
   * nên sau biến động gốc, tự ghi thêm một dòng bù stocktake_correction
   * ngược dấu tham chiếu phiếu kiểm kê. Dòng bù mang occurred_at = hiện tại
   * để không làm sai "tồn tại lúc đếm" của mốc đó; giá vốn bán không đổi,
   * chỉ phần hao hụt của phiếu kiểm kê tự giảm tương ứng.
   */
  private postMovement(pid: string, qtyDelta: number, valueDelta: number, kind: string,
    refType: string, refId: string, refLineId: string | null, occurredAt: string,
    deviceId: string | null, eventId: string | null, unitCost: number | null = null): void {
    run(this.db,
      `INSERT INTO ledger (product_id, qty_delta_milli, value_delta, kind, ref_type, ref_id, ref_line_id, occurred_at, device_id, event_id, unit_cost)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      pid, qtyDelta, valueDelta, kind, refType, refId, refLineId, occurredAt, deviceId, eventId, unitCost);
    if (kind === 'stocktake_correction') return;
    const ck = one(this.db,
      'SELECT counted_at, stocktake_id FROM stock_counts WHERE product_id = ? ORDER BY counted_at DESC, rowid DESC LIMIT 1', pid);
    if (!ck || occurredAt > (ck.counted_at as string)) return;
    this.anomaly('late_event_after_stocktake', 'warn', 'stocktake', ck.stocktake_id as string,
      { product_id: pid, occurred_at: occurredAt, counted_at: ck.counted_at, qty_delta_milli: qtyDelta, value_delta: valueDelta, device_id: deviceId });
    this.postMovement(pid, -qtyDelta, -valueDelta, 'stocktake_correction', 'stocktake', ck.stocktake_id as string,
      null, this.now(), deviceId, eventId);
  }

  balanceAsOf(pid: string, at: string): number {
    return one(this.db, 'SELECT COALESCE(SUM(qty_delta_milli), 0) AS q FROM ledger WHERE product_id = ? AND occurred_at <= ?', pid, at)!.q as number;
  }

  stockOf(pid: string): { qtyMilli: number; value: number; avgUnitCost: number } {
    const s = this.stockRow(pid);
    const qty = s.qty_milli as number, value = s.inventory_value as number;
    return { qtyMilli: qty, value, avgUnitCost: qty > 0 ? mulDivRound(value, 1000, qty) : (s.last_unit_cost as number) };
  }

  // ------------------------------------------------------------------
  // ĐỒNG BỘ: nhận sự kiện (push) và trả thay đổi (pull)
  // ------------------------------------------------------------------
  push(deviceId: string, events: PendingEvent[]): PushResult {
    const dev = one(this.db, 'SELECT * FROM devices WHERE device_id = ?', deviceId);
    if (!dev || dev.revoked) throw new AppError('DEVICE_NOT_AUTHORIZED', deviceId);
    const results: PushResult['results'] = [];
    const lastOf = () => one(this.db, 'SELECT last_applied_seq FROM devices WHERE device_id = ?', deviceId)!.last_applied_seq as number;

    for (const ev of [...events].sort((a, b) => a.deviceSeq - b.deviceSeq)) {
      if (one(this.db, 'SELECT 1 FROM events_inbox WHERE event_id = ?', ev.eventId)) {
        results.push({ eventId: ev.eventId, status: 'duplicate' });
        continue;
      }
      const last = lastOf();
      if (ev.deviceSeq <= last) {
        // Cùng seq nhưng khác event_id: máy quầy bị khôi phục từ bản sao lưu cũ -> phải ghép lại với epoch mới
        this.anomaly('device_seq_reused', 'error', 'device', deviceId, { device_seq: ev.deviceSeq, event_id: ev.eventId });
        results.push({ eventId: ev.eventId, status: 'rejected', reason: 'SEQ_REUSED' });
        break;
      }
      if (ev.deviceSeq !== last + 1) break; // thiếu sự kiện: dừng, báo máy gửi lại từ expectedNextSeq
      try {
        tx(this.db, () => {
          run(this.db, 'INSERT INTO events_inbox (event_id, device_id, device_seq, event_type, payload, received_at) VALUES (?, ?, ?, ?, ?, ?)',
            ev.eventId, deviceId, ev.deviceSeq, ev.type, JSON.stringify(ev.payload), this.now());
          this.apply(deviceId, ev);
          run(this.db, 'UPDATE devices SET last_applied_seq = ? WHERE device_id = ?', ev.deviceSeq, deviceId);
        });
        results.push({ eventId: ev.eventId, status: 'applied' });
      } catch (e) {
        results.push({ eventId: ev.eventId, status: 'rejected', reason: (e as Error).message });
        break;
      }
    }
    const applied = lastOf();
    return { appliedThroughSeq: applied, expectedNextSeq: applied + 1, results };
  }

  private apply(deviceId: string, ev: PendingEvent): void {
    const p = ev.payload;
    const touched = new Set<string>();
    switch (ev.type) {
      case 'order.completed': {
        const o = p.order;
        run(this.db,
          `INSERT INTO orders (id, doc_no, device_id, shift_id, status, subtotal, discount_total, total, payment_status, created_at)
           VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?)`,
          o.id, o.doc_no, deviceId, o.shift_id, o.subtotal, o.discount_total, o.total, o.payment_status, o.created_at);
        const mvByLine = new Map<string, any>((p.movements as any[]).map((m) => [m.ref_line_id, m]));
        for (const l of p.lines) {
          let cogs = 0;
          if (mvByLine.has(l.id)) {
            const r = this.issueCost(l.product_id, l.qty_milli);
            cogs = r.cogs;
            this.postMovement(l.product_id, -l.qty_milli, r.valueDelta, 'sale', 'order', o.id, l.id, o.created_at, deviceId, ev.eventId);
            touched.add(l.product_id);
          }
          run(this.db,
            `INSERT INTO sale_lines (id, order_id, product_id, qty_milli, list_price, unit_price, net_amount, cogs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            l.id, o.id, l.product_id, l.qty_milli, l.list_price, l.unit_price, l.net_amount, cogs);
          if (l.unit_price !== l.list_price) {
            this.anomaly('price_override', 'info', 'order', o.id, { doc_no: o.doc_no, product_id: l.product_id, list_price: l.list_price, unit_price: l.unit_price, approved_by: o.approved_by });
          }
        }
        for (const pay of p.payments) {
          run(this.db, 'INSERT INTO payments (id, order_id, method, amount, verification, intent_id) VALUES (?, ?, ?, ?, ?, ?)',
            pay.id, o.id, pay.method, pay.amount, pay.verification, pay.intent_id ?? null);
          if (pay.verification === 'manager_attested') {
            this.anomaly('manual_transfer_unverified', 'warn', 'order', o.id, { doc_no: o.doc_no, amount: pay.amount, attested_by: pay.attested_by });
          }
        }
        for (const pid of touched) {
          const s = this.stockRow(pid);
          if ((s.qty_milli as number) < 0) this.anomaly('negative_stock', 'warn', 'product', pid, { qty_milli: s.qty_milli, doc_no: o.doc_no, device_id: deviceId });
        }
        break;
      }
      case 'order.voided': {
        run(this.db, `UPDATE orders SET status = 'voided', voided_at = ? WHERE id = ?`, p.voided_at, p.order_id);
        for (const m of p.movements) {
          const sl = one(this.db, 'SELECT * FROM sale_lines WHERE id = ?', m.ref_line_id);
          const vd = this.putBackDelta(m.product_id, m.qty_delta_milli, (sl?.cogs as number) ?? 0);
          this.postMovement(m.product_id, m.qty_delta_milli, vd, 'void', 'order', p.order_id, m.ref_line_id, p.voided_at, deviceId, ev.eventId);
          touched.add(m.product_id);
        }
        if (p.non_cash_to_refund?.length) this.anomaly('void_needs_bank_refund', 'warn', 'order', p.order_id, p.non_cash_to_refund);
        break;
      }
      case 'return.completed': {
        const r = p.return;
        run(this.db, 'INSERT INTO returns (id, doc_no, order_id, refund_total, refund_method, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          r.id, r.doc_no, r.original_order_id, r.refund_total, r.refund_method, r.created_at);
        const restockLines = new Set<string>((p.movements as any[]).map((m) => m.ref_line_id));
        for (const rl of p.lines) {
          const sl = one(this.db, 'SELECT * FROM sale_lines WHERE id = ?', rl.order_line_id);
          if (!sl) {
            this.anomaly('return_unknown_line', 'error', 'return', r.id, rl);
            continue;
          }
          const newRet = (sl.returned_qty_milli as number) + rl.qty_milli;
          if (newRet > (sl.qty_milli as number)) {
            this.anomaly('over_return', 'error', 'return', r.id, { doc_no: r.doc_no, order_line_id: sl.id, sold: sl.qty_milli, returned_total: newRet });
          }
          const portion = newRet >= (sl.qty_milli as number)
            ? Math.max((sl.cogs as number) - (sl.returned_cogs_basis as number), 0)
            : mulDivFloor(sl.cogs as number, rl.qty_milli, sl.qty_milli as number);
          let reversed = 0;
          if (restockLines.has(rl.id)) {
            const vd = this.putBackDelta(rl.product_id, rl.qty_milli, portion);
            this.postMovement(rl.product_id, rl.qty_milli, vd, 'return', 'return', r.id, rl.id, r.created_at, deviceId, ev.eventId);
            touched.add(rl.product_id);
            reversed = portion;
          } else if (!rl.restock) {
            this.anomaly('return_not_restocked', 'info', 'return', r.id, { doc_no: r.doc_no, product_id: rl.product_id, qty_milli: rl.qty_milli });
          }
          run(this.db, 'UPDATE sale_lines SET returned_qty_milli = ?, returned_cogs_basis = returned_cogs_basis + ? WHERE id = ?', newRet, portion, sl.id);
          run(this.db,
            `INSERT INTO return_lines (id, return_id, order_line_id, product_id, qty_milli, refund_amount, restock, cogs_portion, cogs_reversed)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            rl.id, r.id, rl.order_line_id, rl.product_id, rl.qty_milli, rl.refund_amount, rl.restock, portion, reversed);
        }
        break;
      }
      case 'receipt.posted': {
        for (const l of p.lines) {
          const vd = this.receiveDelta(l.product_id, l.qty_milli, l.unit_cost);
          this.postMovement(l.product_id, l.qty_milli, vd, 'receipt', 'receipt', p.receipt.id, l.id, p.receipt.posted_at, deviceId, ev.eventId, l.unit_cost);
          touched.add(l.product_id);
        }
        break;
      }
      case 'adjustment.posted': {
        for (const m of p.movements) {
          let vd: number;
          let unitCost: number | null = null;
          if (m.qty_delta_milli < 0) {
            vd = this.issueCost(m.product_id, -m.qty_delta_milli).valueDelta;
          } else {
            unitCost = this.averageCost(m.product_id);
            vd = this.receiveDelta(m.product_id, m.qty_delta_milli, unitCost);
          }
          this.postMovement(m.product_id, m.qty_delta_milli, vd, 'adjustment', 'adjustment', p.adjustment.id, null, m.created_at, deviceId, ev.eventId, unitCost);
          this.anomaly('stock_adjustment', 'info', 'product', m.product_id, { doc_no: p.adjustment.doc_no, delta: m.qty_delta_milli, value_delta: vd, reason: m.reason });
          touched.add(m.product_id);
        }
        break;
      }
      case 'stocktake.posted': {
        // Tính lại chênh lệch theo sổ kho đám mây TẠI THỜI ĐIỂM ĐẾM (đám mây là nơi quyết định tồn).
        // Mỗi dòng đếm ghi một mốc stock_counts: biến động occurred_at <= counted_at đến sau này
        // (đơn hàng đến muộn, máy lệch đồng hồ) sẽ được postMovement tự bù stocktake_correction.
        const storeId = (one(this.db, 'SELECT store_id FROM devices WHERE device_id = ?', deviceId)?.store_id as string) ?? '';
        for (const l of p.lines) {
          const asOf = this.balanceAsOf(l.product_id, l.counted_at);
          const delta = l.counted_qty_milli - asOf;
          const posDelta = l.counted_qty_milli - l.system_qty_at_count;
          if (delta !== posDelta) this.anomaly('stocktake_recomputed', 'warn', 'stocktake', p.stocktake.id, { product_id: l.product_id, pos_delta: posDelta, cloud_delta: delta });
          run(this.db,
            `INSERT INTO stock_counts (store_id, product_id, counted_at, counted_qty_milli, stocktake_id) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(stocktake_id, product_id) DO UPDATE SET store_id = excluded.store_id,
               counted_at = excluded.counted_at, counted_qty_milli = excluded.counted_qty_milli`,
            storeId, l.product_id, l.counted_at, l.counted_qty_milli, p.stocktake.id);
          if (delta === 0) continue;
          let vd: number;
          let unitCost: number | null = null;
          if (delta < 0) {
            vd = this.issueCost(l.product_id, -delta).valueDelta;
          } else {
            unitCost = this.averageCost(l.product_id);
            vd = this.receiveDelta(l.product_id, delta, unitCost);
          }
          this.postMovement(l.product_id, delta, vd, 'stocktake', 'stocktake', p.stocktake.id, null, p.stocktake.posted_at, deviceId, ev.eventId, unitCost);
          touched.add(l.product_id);
        }
        break;
      }
      case 'shift.opened': {
        const s = p.shift;
        run(this.db, `INSERT INTO shifts (id, device_id, cashier_id, status, opening_cash, opened_at) VALUES (?, ?, ?, 'open', ?, ?)`,
          s.id, deviceId, s.cashier_id, s.opening_cash, s.opened_at);
        break;
      }
      case 'shift.closed': {
        const s = p.shift;
        run(this.db, `UPDATE shifts SET status = 'closed', expected_cash = ?, counted_cash = ?, difference = ?, closed_at = ? WHERE id = ?`,
          s.expected_cash, s.counted_cash, s.difference, s.closed_at, s.id);
        if (s.difference !== 0) this.anomaly('cash_discrepancy', s.difference < 0 ? 'warn' : 'info', 'shift', s.id, s);
        break;
      }
      case 'cash.moved':
        break; // lưu nguyên trong events_inbox; báo cáo quỹ đọc từ đó
      case 'product.quick_added': {
        // Hàng thêm nhanh từ quầy (mất mạng): tạo ngay với needs_review để các đơn bán có chỗ ghi.
        // Mã vạch đã có chủ (tạo trên web lúc quầy mất mạng) thì KHÔNG gắn — gắn cờ barcode_conflict cho chủ gộp.
        const prod = p.product;
        const row = {
          id: prod.id, sku: prod.sku ?? null, name: prod.name, unit: prod.unit ?? 'cái',
          sell_price: prod.sell_price, is_weighed: prod.is_weighed ? 1 : 0,
          track_stock: prod.track_stock === 0 || prod.track_stock === false ? 0 : 1,
          active: 1, version: prod.version ?? 1, needs_review: 1,
        };
        run(this.db,
          `INSERT INTO products (id, sku, name, unit, sell_price, is_weighed, track_stock, active, version, needs_review)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          row.id, row.sku, row.name, row.unit, row.sell_price, row.is_weighed, row.track_stock, row.active, row.version);
        run(this.db, 'INSERT INTO stock (product_id) VALUES (?)', row.id);
        this.logChange('product', row.id, row);
        const bc = p.barcode;
        const owner = bc?.code ? one(this.db, 'SELECT product_id FROM barcodes WHERE code = ?', bc.code) : undefined;
        if (owner && owner.product_id !== row.id) {
          this.anomaly('barcode_conflict', 'warn', 'product', row.id,
            { barcode: bc.code, existing_product_id: owner.product_id, device_id: deviceId, added_by: p.added_by ?? null });
        } else if (bc?.code && !owner) {
          const br = { code: bc.code, product_id: row.id, qty_milli: bc.qty_milli ?? 1000 };
          run(this.db, 'INSERT INTO barcodes (code, product_id, qty_milli) VALUES (?, ?, ?)', br.code, br.product_id, br.qty_milli);
          this.logChange('barcode', br.code, br);
        }
        break;
      }
      default:
        throw new AppError('UNKNOWN_EVENT', ev.type);
    }
    for (const pid of touched) this.emitStock(pid);
  }

  pull(deviceId: string, cursor: number, limit = 500): PullResponse {
    const dev = one(this.db, 'SELECT * FROM devices WHERE device_id = ?', deviceId);
    if (!dev || dev.revoked) throw new AppError('DEVICE_NOT_AUTHORIZED', deviceId);
    const rows = all(this.db, 'SELECT * FROM change_log WHERE seq > ? ORDER BY seq LIMIT ?', cursor, limit + 1);
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    return {
      changes: page.map((r) => ({ seq: r.seq, entity: r.entity, entityId: r.entity_id, data: JSON.parse(r.data) })),
      nextCursor: page.length ? (page[page.length - 1].seq as number) : cursor,
      hasMore,
      deviceAppliedSeq: dev.last_applied_seq as number,
    };
  }

  // ------------------------------------------------------------------
  // Thanh toán QR qua payOS (mô phỏng phía máy chủ)
  // ------------------------------------------------------------------
  createPaymentIntent(args: { clientTxnId: string; amount: number }) {
    const id = uuidv7();
    const orderCode = ((one(this.db, 'SELECT MAX(order_code) AS m FROM payment_intents')?.m as number) ?? 100000) + 1;
    run(this.db,
      `INSERT INTO payment_intents (id, client_txn_id, amount, order_code, qr_payload, status, created_at) VALUES (?, ?, ?, ?, ?, 'created', ?)`,
      id, args.clientTxnId, args.amount, orderCode, `VIETQR-SIM|${orderCode}|${args.amount}`, this.now());
    return this.getIntent(id);
  }

  getIntent(id: string) {
    const r = one(this.db, 'SELECT * FROM payment_intents WHERE id = ?', id);
    if (!r) throw new AppError('INTENT_NOT_FOUND', id);
    return {
      id: r.id as string, clientTxnId: r.client_txn_id as string, amount: r.amount as number, orderCode: r.order_code as number,
      qrPayload: r.qr_payload as string, status: r.status as string, providerRef: r.provider_ref as string | null,
      verifiedAt: r.verified_at as string | null, createdAt: r.created_at as string,
    };
  }

  cancelIntent(id: string): void {
    run(this.db, `UPDATE payment_intents SET status = 'cancelled' WHERE id = ? AND status = 'created'`, id);
  }

  handlePayosWebhook(body: any, checksumKey: string): { ok: boolean; result: string } {
    if (!verifyPayosWebhook(body, checksumKey)) {
      this.anomaly('webhook_bad_signature', 'error', 'webhook', 'payos', { orderCode: body?.data?.orderCode ?? null });
      return { ok: false, result: 'BAD_SIGNATURE' };
    }
    const d = body.data;
    if (body.code !== '00' || d.code !== '00') return { ok: true, result: 'IGNORED_NOT_SUCCESS' };
    const it = one(this.db, 'SELECT * FROM payment_intents WHERE order_code = ?', d.orderCode);
    if (!it) {
      this.anomaly('payment_unmatched', 'warn', 'webhook', String(d.orderCode), d);
      return { ok: true, result: 'UNMATCHED' };
    }
    if (it.status === 'paid_verified') return { ok: true, result: 'DUPLICATE' };
    if (d.amount !== it.amount) {
      this.anomaly('payment_amount_mismatch', 'error', 'intent', it.id as string, { expected: it.amount, got: d.amount });
      return { ok: true, result: 'AMOUNT_MISMATCH' };
    }
    if (it.status === 'cancelled') this.anomaly('paid_after_cancel', 'warn', 'intent', it.id as string, { amount: d.amount, reference: d.reference });
    run(this.db, `UPDATE payment_intents SET status = 'paid_verified', provider_ref = ?, verified_at = ? WHERE id = ?`,
      d.reference ?? null, this.now(), it.id);
    return { ok: true, result: 'VERIFIED' };
  }

  /** Đối soát: tiền đã về nhưng không gắn với đơn nào (khách trả 2 lần, thu ngân đổi sang tiền mặt...). */
  reconcilePayments(): { intentId: string; amount: number }[] {
    const orphans = all(this.db,
      `SELECT i.id, i.amount FROM payment_intents i
       WHERE i.status = 'paid_verified' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.intent_id = i.id)`);
    for (const o of orphans) this.anomaly('payment_without_order', 'warn', 'intent', o.id as string, { amount: o.amount });
    return orphans.map((o) => ({ intentId: o.id as string, amount: o.amount as number }));
  }

  // ------------------------------------------------------------------
  // Báo cáo (nguồn cho web quản trị và công cụ của Hermes)
  // ------------------------------------------------------------------
  salesSummary(range: { from?: string; to?: string } = {}) {
    const from = range.from ?? '0000';
    const to = range.to ?? '9999';
    const o = one(this.db,
      `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS revenue FROM orders WHERE status = 'completed' AND created_at >= ? AND created_at < ?`,
      from, to)!;
    const refunds = one(this.db,
      `SELECT COALESCE(SUM(r.refund_total), 0) AS v FROM returns r WHERE r.created_at >= ? AND r.created_at < ?`, from, to)!.v as number;
    const cogsSold = one(this.db,
      `SELECT COALESCE(SUM(l.cogs), 0) AS v FROM sale_lines l JOIN orders o ON o.id = l.order_id
       WHERE o.status = 'completed' AND o.created_at >= ? AND o.created_at < ?`, from, to)!.v as number;
    const cogsBack = one(this.db,
      `SELECT COALESCE(SUM(rl.cogs_reversed), 0) AS v FROM return_lines rl JOIN returns r ON r.id = rl.return_id
       WHERE r.created_at >= ? AND r.created_at < ?`, from, to)!.v as number;
    const revenue = o.revenue as number;
    const netRevenue = revenue - refunds;
    const cogs = cogsSold - cogsBack;
    return { orders: o.n as number, revenue, refunds, netRevenue, cogs, grossProfit: netRevenue - cogs };
  }

  anomalies(kind?: string): Row[] {
    return kind
      ? all(this.db, 'SELECT * FROM anomalies WHERE kind = ? ORDER BY id', kind)
      : all(this.db, 'SELECT * FROM anomalies ORDER BY id');
  }
}
