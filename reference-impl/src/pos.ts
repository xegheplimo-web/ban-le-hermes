/**
 * PHẦN LÕI QUẦY THU NGÂN (bản mẫu tham chiếu)
 *
 * Mọi thao tác ghi tuân theo một khuôn:
 *   1. Kiểm tra chống trùng (client_txn_id) và quyền (PIN duyệt) — NGOÀI giao dịch.
 *   2. Mở MỘT giao dịch: ghi sự kiện outbox + chứng từ + dòng + thanh toán + sổ kho + nhật ký.
 *   3. COMMIT (fsync). Chỉ sau bước này giao diện mới được báo "đã lưu" và mới in bill.
 * Lỗi ở bất kỳ đâu trong bước 2 => không còn dấu vết nào (xem test/sale.test.ts).
 */
import type { Db, Row } from './db.ts';
import { openPosDb, tx, one, all, run } from './db.ts';
import { AppError, uuidv7, sha256, canonicalJson, vnDayKey, verifyPinHash, isValidGtin } from './util.ts';
import { lineGross, allocateProportional, refundForReturn } from './money.ts';
import { grantOf, type Role } from './permissions.ts';
import { appendAudit } from './audit.ts';

export interface Approval {
  userId: string;
  pin: string;
}

export interface SaleLineInput {
  productId: string;
  qtyMilli: number;
  unitPrice?: number; // bỏ trống = giá niêm yết
  lineDiscount?: number;
  barcode?: string;
}

export type PaymentInput =
  | { method: 'cash'; amount: number; tendered: number }
  | { method: 'transfer_qr'; amount: number; intentId: string }
  | { method: 'transfer_manual'; amount: number; attestedBy: Approval }
  | { method: 'card_manual'; amount: number; slipRef: string };

export interface SaleCommand {
  clientTxnId: string;
  cashierId: string;
  lines: SaleLineInput[];
  orderDiscount?: number;
  payments: PaymentInput[];
  approver?: Approval;
}

export interface ReturnCommand {
  clientTxnId: string;
  orderId: string;
  userId: string;
  approver?: Approval;
  lines: { orderLineId: string; qtyMilli: number; restock: boolean }[];
  reason: string;
  refundMethod?: 'cash' | 'transfer_manual';
}

export type FailPoint = 'after_outbox' | 'after_order' | 'after_lines' | 'after_payments' | 'after_movements';

export interface PendingEvent {
  eventId: string;
  deviceSeq: number;
  type: string;
  aggregateId: string;
  createdAt: string;
  payload: any;
}

export interface PullResponse {
  changes: { seq: number; entity: string; entityId: string; data: any }[];
  nextCursor: number;
  hasMore: boolean;
  deviceAppliedSeq: number;
}

const PIN_MAX_FAILS = 5;
const PIN_LOCK_MS = 5 * 60 * 1000;

/** Bỏ PIN khỏi lệnh trước khi băm: hai lần gửi cùng nội dung nhưng khác người duyệt vẫn là một đơn. */
function stripSecrets(cmd: unknown): unknown {
  return JSON.parse(JSON.stringify(cmd, (k, v) => (k === 'pin' || k === 'approver' ? undefined : v)));
}

export class PosStore {
  readonly db: Db;
  readonly storeId: string;
  readonly deviceId: string;
  readonly devicePrefix: string;
  private clock: () => Date;

  constructor(opts: { path: string; storeId: string; deviceId: string; devicePrefix: string; clock?: () => Date }) {
    this.db = openPosDb(opts.path);
    this.clock = opts.clock ?? (() => new Date());
    this.storeId = opts.storeId;
    this.deviceId = opts.deviceId;
    this.devicePrefix = opts.devicePrefix;
    const existing = one(this.db, `SELECT value FROM meta WHERE key = 'device_id'`);
    if (existing && existing.value !== opts.deviceId) {
      throw new AppError('DEVICE_MISMATCH', 'CSDL này thuộc máy khác');
    }
    run(
      this.db,
      `INSERT OR IGNORE INTO meta (key, value) VALUES
         ('store_id', ?), ('device_id', ?), ('device_prefix', ?), ('discount_limit_pct', '5'), ('schema_version', '1')`,
      opts.storeId, opts.deviceId, opts.devicePrefix,
    );
  }

  now(): string {
    return this.clock().toISOString();
  }

  close(): void {
    this.db.close();
  }

  setting(key: string, def: string): string {
    return (one(this.db, 'SELECT value FROM meta WHERE key = ?', key)?.value as string) ?? def;
  }

  // ------------------------------------------------------------------
  // Người dùng, PIN, phân quyền
  // ------------------------------------------------------------------
  private user(id: string): Row {
    const u = one(this.db, 'SELECT * FROM users WHERE id = ?', id);
    if (!u || !u.active) throw new AppError('USER_NOT_FOUND', id);
    return u;
  }

  /** Kiểm PIN có khóa tạm sau 5 lần sai. Chạy trong giao dịch RIÊNG để số lần sai không bị rollback. */
  checkPin(userId: string, pin: string): Row {
    const u = this.user(userId);
    const nowMs = this.clock().getTime();
    if (u.locked_until && Date.parse(u.locked_until) > nowMs) {
      throw new AppError('PIN_LOCKED', 'tạm khóa do nhập sai nhiều lần');
    }
    if (verifyPinHash(pin, u.pin_hash)) {
      if (u.failed_pin_count) run(this.db, 'UPDATE users SET failed_pin_count = 0, locked_until = NULL WHERE id = ?', userId);
      return u;
    }
    tx(this.db, () => {
      const fails = (u.failed_pin_count as number) + 1;
      const lock = fails >= PIN_MAX_FAILS ? new Date(nowMs + PIN_LOCK_MS).toISOString() : null;
      run(this.db, 'UPDATE users SET failed_pin_count = ?, locked_until = ? WHERE id = ?', fails, lock, userId);
      appendAudit(this.db, this.now(), { userId, action: 'pin.failed', entity: 'user', entityId: userId, details: { fails } });
    });
    throw new AppError('PIN_INVALID', 'sai mã PIN');
  }

  /**
   * Y: làm được. P: cần quản lý/chủ nhập PIN duyệt (người duyệt phải có quyền Y). N: từ chối.
   * Người đang đăng nhập quầy đã xác thực PIN lúc mở phiên, nên không hỏi lại PIN của chính họ.
   */
  authorize(actorId: string, permission: string, approver?: Approval): { approvedBy: string | null } {
    const actor = this.user(actorId);
    const g = grantOf(actor.role as Role, permission);
    if (g === 'Y') return { approvedBy: null };
    if (g === 'N') throw new AppError('PERMISSION_DENIED', `${actor.role} không có quyền ${permission}`);
    if (!approver) throw new AppError('PERMISSION_REQUIRED', `${permission} cần quản lý duyệt`);
    if (approver.userId === actorId) throw new AppError('PERMISSION_DENIED', 'không tự duyệt cho mình');
    const ap = this.checkPin(approver.userId, approver.pin);
    if (grantOf(ap.role as Role, permission) !== 'Y') {
      throw new AppError('PERMISSION_DENIED', `${ap.role} không được duyệt ${permission}`);
    }
    return { approvedBy: ap.id as string };
  }

  // ------------------------------------------------------------------
  // Hạ tầng: số chứng từ, outbox
  // ------------------------------------------------------------------
  private nextDocNo(kind: 'HD' | 'TH' | 'PN' | 'KK' | 'DC', at: string): string {
    const prefix = `${kind}-${this.devicePrefix}-${vnDayKey(at)}`;
    run(
      this.db,
      `INSERT INTO doc_sequences (prefix, last) VALUES (?, 1)
       ON CONFLICT(prefix) DO UPDATE SET last = last + 1`,
      prefix,
    );
    const n = one(this.db, 'SELECT last FROM doc_sequences WHERE prefix = ?', prefix)!.last as number;
    return `${prefix}-${String(n).padStart(4, '0')}`;
  }

  /** Ghi sự kiện đồng bộ trong CÙNG giao dịch với chứng từ. Trả về device_seq (liên tục, không nhảy cóc). */
  private emit(type: string, aggregateId: string, payload: unknown, at: string): number {
    const r = run(
      this.db,
      'INSERT INTO outbox (event_id, event_type, aggregate_id, payload, created_at) VALUES (?, ?, ?, ?, ?)',
      uuidv7(), type, aggregateId, JSON.stringify(payload), at,
    );
    return Number(r.lastInsertRowid);
  }

  // ------------------------------------------------------------------
  // Danh mục và tồn
  // ------------------------------------------------------------------
  lookupBarcode(code: string): { product: Row; qtyMilli: number } | null {
    const b = one(this.db, 'SELECT * FROM barcodes WHERE code = ?', code);
    if (!b) return null;
    const p = one(this.db, 'SELECT * FROM products WHERE id = ? AND active = 1', b.product_id);
    return p ? { product: p, qtyMilli: b.qty_milli as number } : null;
  }

  /** Tồn hiển thị = số dư đám mây lần kéo gần nhất + biến động cục bộ đám mây chưa áp dụng. */
  stockOf(productId: string): number {
    return (one(this.db, 'SELECT qty_milli FROM v_stock_display WHERE product_id = ?', productId)?.qty_milli as number) ?? 0;
  }

  /**
   * THÊM NHANH hàng khi quét gặp mã chưa có — ngoại lệ duy nhất được ghi danh mục lúc mất mạng
   * (docs/04 mục 1). Quyền product.quick_add: thu ngân cần quản lý duyệt tại chỗ.
   * Hàng tạo với origin='quick_add' và sự kiện product.quick_added đi trong CÙNG giao dịch;
   * đám mây tạo hàng needs_review, gắn mã nếu mã chưa có chủ, không thì gắn cờ barcode_conflict.
   */
  quickAddProduct(args: {
    userId: string;
    approver?: Approval;
    barcode: string;
    name: string;
    sellPrice: number;
    unit?: string;
    isWeighed?: boolean;
    trackStock?: boolean;
  }): { productId: string } {
    const { approvedBy } = this.authorize(args.userId, 'product.quick_add', args.approver);
    const code = args.barcode?.trim() ?? '';
    if (!isValidGtin(code)) throw new AppError('INVALID_BARCODE', code);
    const name = args.name?.trim() ?? '';
    if (!name) throw new AppError('INVALID_NAME', 'thiếu tên hàng');
    if (!Number.isInteger(args.sellPrice) || args.sellPrice < 0) throw new AppError('INVALID_PRICE', 'giá bán');
    if (one(this.db, 'SELECT 1 AS x FROM barcodes WHERE code = ?', code)) throw new AppError('BARCODE_TAKEN', code);
    return tx(this.db, () => {
      const at = this.now();
      const id = uuidv7();
      const product = {
        id, sku: null, name, unit: args.unit?.trim() || 'cái', sell_price: args.sellPrice,
        is_weighed: args.isWeighed ? 1 : 0, track_stock: args.trackStock === false ? 0 : 1,
        active: 1, origin: 'quick_add', version: 1, updated_at: at,
      };
      const barcode = { code, product_id: id, qty_milli: 1000 };
      this.emit('product.quick_added', id, { product, barcode, added_by: args.userId, approved_by: approvedBy }, at);
      run(this.db,
        `INSERT INTO products (id, sku, name, unit, sell_price, cost_hint, is_weighed, track_stock, active, origin, version, updated_at)
         VALUES (?, NULL, ?, ?, ?, NULL, ?, ?, 1, 'quick_add', 1, ?)`,
        id, product.name, product.unit, product.sell_price, product.is_weighed, product.track_stock, at);
      run(this.db, 'INSERT INTO barcodes (code, product_id, qty_milli) VALUES (?, ?, ?)', code, id, 1000);
      appendAudit(this.db, at, {
        userId: args.userId, action: 'product.quick_add', entity: 'product', entityId: id,
        details: { barcode: code, name, sell_price: args.sellPrice, approved_by: approvedBy },
      });
      return { productId: id };
    });
  }

  // ------------------------------------------------------------------
  // Ca thu ngân
  // ------------------------------------------------------------------
  openShiftRow(): Row | undefined {
    return one(this.db, `SELECT * FROM shifts WHERE status = 'open'`);
  }

  openShift(args: { cashierId: string; openingCash: number }): string {
    this.authorize(args.cashierId, 'shift.open');
    if (this.openShiftRow()) throw new AppError('SHIFT_ALREADY_OPEN', 'đã có ca đang mở trên máy này');
    if (!Number.isInteger(args.openingCash) || args.openingCash < 0) throw new AppError('INVALID_AMOUNT', 'tiền đầu ca');
    return tx(this.db, () => {
      const at = this.now();
      const id = uuidv7();
      const shift = { id, cashier_id: args.cashierId, opening_cash: args.openingCash, opened_at: at };
      const seq = this.emit('shift.opened', id, { shift }, at);
      run(
        this.db,
        `INSERT INTO shifts (id, cashier_id, status, opening_cash, opened_at, device_seq_open) VALUES (?, ?, 'open', ?, ?, ?)`,
        id, args.cashierId, args.openingCash, at, seq,
      );
      appendAudit(this.db, at, { userId: args.cashierId, action: 'shift.open', entity: 'shift', entityId: id, details: shift });
      return id;
    });
  }

  cashMove(args: { userId: string; kind: 'in' | 'out'; amount: number; reason: string; approver?: Approval }): string {
    const shift = this.openShiftRow();
    if (!shift) throw new AppError('NO_OPEN_SHIFT', 'chưa mở ca');
    const { approvedBy } = this.authorize(args.userId, 'cash.move', args.approver);
    if (!Number.isInteger(args.amount) || args.amount <= 0) throw new AppError('INVALID_AMOUNT', 'số tiền');
    if (!args.reason?.trim()) throw new AppError('REASON_REQUIRED', 'thiếu lý do');
    return tx(this.db, () => {
      const at = this.now();
      const id = uuidv7();
      const mv = { id, shift_id: shift.id, kind: args.kind, amount: args.amount, reason: args.reason, user_id: args.userId, approved_by: approvedBy };
      const seq = this.emit('cash.moved', id, { movement: mv }, at);
      run(
        this.db,
        `INSERT INTO cash_movements (id, shift_id, kind, amount, reason, user_id, approved_by, device_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, shift.id, args.kind, args.amount, args.reason, args.userId, approvedBy, seq, at,
      );
      appendAudit(this.db, at, { userId: args.userId, action: `cash.${args.kind}`, entity: 'shift', entityId: shift.id as string, details: mv });
      return id;
    });
  }

  /** Tiền mặt phải có trong két = đầu ca + tiền mặt bán (đơn chưa hủy) + nộp quỹ − chi quỹ − hoàn tiền mặt. */
  expectedCash(shiftId: string): number {
    const s = one(this.db, 'SELECT opening_cash FROM shifts WHERE id = ?', shiftId);
    if (!s) throw new AppError('SHIFT_NOT_FOUND', shiftId);
    const sales = one(
      this.db,
      `SELECT COALESCE(SUM(p.amount), 0) AS v FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE o.shift_id = ? AND o.status = 'completed' AND p.method = 'cash'`,
      shiftId,
    )!.v as number;
    const moves = one(
      this.db,
      `SELECT COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END), 0) AS v FROM cash_movements WHERE shift_id = ?`,
      shiftId,
    )!.v as number;
    const refunds = one(
      this.db,
      `SELECT COALESCE(SUM(refund_total), 0) AS v FROM returns WHERE shift_id = ? AND refund_method = 'cash'`,
      shiftId,
    )!.v as number;
    return (s.opening_cash as number) + sales + moves - refunds;
  }

  closeShift(args: { userId: string; countedCash: number; note?: string }): { expected: number; counted: number; difference: number } {
    const shift = this.openShiftRow();
    if (!shift) throw new AppError('NO_OPEN_SHIFT', 'chưa mở ca');
    this.authorize(args.userId, 'shift.close');
    if (!Number.isInteger(args.countedCash) || args.countedCash < 0) throw new AppError('INVALID_AMOUNT', 'tiền đếm');
    return tx(this.db, () => {
      const at = this.now();
      const expected = this.expectedCash(shift.id as string);
      const difference = args.countedCash - expected;
      const summary = { id: shift.id, expected_cash: expected, counted_cash: args.countedCash, difference, closed_at: at, closed_by: args.userId, close_note: args.note ?? null };
      const seq = this.emit('shift.closed', shift.id as string, { shift: summary }, at);
      run(
        this.db,
        `UPDATE shifts SET status = 'closed', expected_cash = ?, counted_cash = ?, difference = ?, closed_at = ?,
                closed_by = ?, close_note = ?, device_seq_close = ? WHERE id = ?`,
        expected, args.countedCash, difference, at, args.userId, args.note ?? null, seq, shift.id,
      );
      appendAudit(this.db, at, { userId: args.userId, action: 'shift.close', entity: 'shift', entityId: shift.id as string, details: summary });
      return { expected, counted: args.countedCash, difference };
    });
  }

  // ------------------------------------------------------------------
  // Giỏ hàng (chưa phải đơn)
  // ------------------------------------------------------------------
  saveCartDraft(clientTxnId: string, data: unknown): void {
    run(
      this.db,
      `INSERT INTO cart_draft (id, client_txn_id, data, updated_at) VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET client_txn_id = excluded.client_txn_id, data = excluded.data, updated_at = excluded.updated_at`,
      clientTxnId, JSON.stringify(data), this.now(),
    );
  }

  loadCartDraft(): { clientTxnId: string; data: any } | null {
    const r = one(this.db, 'SELECT * FROM cart_draft WHERE id = 1');
    return r ? { clientTxnId: r.client_txn_id as string, data: JSON.parse(r.data as string) } : null;
  }

  // ------------------------------------------------------------------
  // Thanh toán QR: ý định do đám mây tạo; trạng thái do đám mây xác nhận (webhook có chữ ký)
  // ------------------------------------------------------------------
  recordIntent(i: { id: string; clientTxnId: string; amount: number; orderCode: number; qrPayload: string; status: string; providerRef?: string | null; verifiedAt?: string | null; createdAt: string }): void {
    run(
      this.db,
      `INSERT INTO payment_intents (id, client_txn_id, amount, provider, provider_order_code, qr_payload, status, provider_ref, verified_at, created_at)
       VALUES (?, ?, ?, 'payos', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, provider_ref = excluded.provider_ref, verified_at = excluded.verified_at`,
      i.id, i.clientTxnId, i.amount, i.orderCode, i.qrPayload, i.status, i.providerRef ?? null, i.verifiedAt ?? null, i.createdAt,
    );
  }

  // ------------------------------------------------------------------
  // BÁN HÀNG
  // ------------------------------------------------------------------
  commitSale(cmd: SaleCommand, failAt?: FailPoint): { orderId: string; docNo: string; total: number; changeDue: number; duplicate: boolean } {
    const payloadHash = sha256(canonicalJson(stripSecrets(cmd)));

    // 1) Chống trùng: bấm lặp, gửi lại sau khi treo, khởi động lại giữa chừng
    const existing = one(this.db, 'SELECT * FROM orders WHERE client_txn_id = ?', cmd.clientTxnId);
    if (existing) {
      if (existing.payload_hash !== payloadHash) {
        throw new AppError('IDEMPOTENCY_CONFLICT', 'cùng mã giao dịch nhưng nội dung khác');
      }
      return { orderId: existing.id, docNo: existing.doc_no, total: existing.total, changeDue: existing.change_due ?? 0, duplicate: true };
    }

    // 2) Kiểm tra ca và quyền (ngoài giao dịch)
    const shift = this.openShiftRow();
    if (!shift) throw new AppError('NO_OPEN_SHIFT', 'chưa mở ca');
    if (shift.cashier_id !== cmd.cashierId) throw new AppError('SHIFT_OWNER_MISMATCH', 'ca đang mở thuộc thu ngân khác');
    this.authorize(cmd.cashierId, 'sale.create');
    if (!cmd.lines.length) throw new AppError('EMPTY_CART', 'giỏ hàng trống');

    const lines = cmd.lines.map((l, i) => {
      const p = one(this.db, 'SELECT * FROM products WHERE id = ? AND active = 1', l.productId);
      if (!p) throw new AppError('PRODUCT_NOT_FOUND', l.productId);
      if (!Number.isInteger(l.qtyMilli) || l.qtyMilli <= 0) throw new AppError('INVALID_QTY', `dòng ${i + 1}`);
      const listPrice = p.sell_price as number;
      const unitPrice = l.unitPrice ?? listPrice;
      if (!Number.isInteger(unitPrice) || unitPrice < 0) throw new AppError('INVALID_PRICE', `dòng ${i + 1}`);
      const gross = lineGross(unitPrice, l.qtyMilli);
      const lineDiscount = l.lineDiscount ?? 0;
      if (!Number.isInteger(lineDiscount) || lineDiscount < 0 || lineDiscount > gross) {
        throw new AppError('INVALID_DISCOUNT', `dòng ${i + 1}`);
      }
      return { p, lineNo: i + 1, qtyMilli: l.qtyMilli, listPrice, unitPrice, gross, lineDiscount, barcode: l.barcode ?? null };
    });

    let approvedBy: string | null = null;
    const note = (a: { approvedBy: string | null }) => {
      approvedBy = approvedBy ?? a.approvedBy;
    };
    const priceOverrides = lines.filter((l) => l.unitPrice !== l.listPrice);
    if (priceOverrides.length) note(this.authorize(cmd.cashierId, 'sale.price_override', cmd.approver));

    const subtotal = lines.reduce((s, l) => s + l.gross, 0);
    const orderDiscount = cmd.orderDiscount ?? 0;
    if (!Number.isInteger(orderDiscount) || orderDiscount < 0) throw new AppError('INVALID_DISCOUNT', 'giảm giá đơn');
    const alloc = allocateProportional(orderDiscount, lines.map((l) => l.gross - l.lineDiscount));
    const discountTotal = lines.reduce((s, l) => s + l.lineDiscount, 0) + orderDiscount;
    if (discountTotal > 0) {
      const limitPct = Number(this.setting('discount_limit_pct', '5'));
      const over = discountTotal * 100 > subtotal * limitPct;
      note(this.authorize(cmd.cashierId, over ? 'sale.discount_over_limit' : 'sale.discount_within_limit', cmd.approver));
    }
    const total = subtotal - discountTotal;

    // 3) Thanh toán: tổng phải khớp đúng từng đồng; mỗi phương thức có bằng chứng riêng
    const paid = cmd.payments.reduce((s, p) => s + p.amount, 0);
    if (cmd.payments.some((p) => !Number.isInteger(p.amount) || p.amount <= 0)) throw new AppError('INVALID_AMOUNT', 'số tiền thanh toán');
    if (paid !== total) throw new AppError('PAYMENT_MISMATCH', `thanh toán ${paid} ≠ phải trả ${total}`);
    const cashPays = cmd.payments.filter((p) => p.method === 'cash');
    if (cashPays.length > 1) throw new AppError('INVALID_PAYMENT', 'chỉ một dòng tiền mặt');
    const cash = cashPays[0] as Extract<PaymentInput, { method: 'cash' }> | undefined;
    if (cash && (!Number.isInteger(cash.tendered) || cash.tendered < cash.amount)) throw new AppError('INSUFFICIENT_CASH', 'khách đưa thiếu');
    const qrIntentIds = cmd.payments.flatMap((p) => (p.method === 'transfer_qr' ? [p.intentId] : []));
    if (new Set(qrIntentIds).size !== qrIntentIds.length) {
      throw new AppError('PAYMENT_INTENT_USED', 'một mã QR chỉ được dùng một lần trong đơn');
    }

    let manual = false;
    const paymentPlans = cmd.payments.map((p) => {
      switch (p.method) {
        case 'cash':
          return { method: 'cash', amount: p.amount, verification: 'cash', intent_id: null, provider_ref: null, attested_by: null };
        case 'transfer_qr': {
          const it = one(this.db, 'SELECT * FROM payment_intents WHERE id = ?', p.intentId);
          if (!it || it.status !== 'paid_verified' || it.amount !== p.amount) {
            throw new AppError('PAYMENT_NOT_VERIFIED', 'chưa có xác nhận hợp lệ từ cổng thanh toán');
          }
          if (one(this.db, 'SELECT 1 AS x FROM payments WHERE intent_id = ?', it.id)) {
            throw new AppError('PAYMENT_INTENT_USED', 'mã thanh toán đã gắn với đơn khác');
          }
          if (it.client_txn_id !== cmd.clientTxnId) {
            throw new AppError('PAYMENT_INTENT_MISMATCH', 'mã QR không thuộc giỏ hàng đang thanh toán');
          }
          return { method: 'transfer_qr', amount: p.amount, verification: 'provider_verified', intent_id: it.id, provider_ref: it.provider_ref, attested_by: null };
        }
        case 'transfer_manual': {
          const a = this.authorize(cmd.cashierId, 'payment.manual_attest', p.attestedBy);
          manual = true;
          return { method: 'transfer_manual', amount: p.amount, verification: 'manager_attested', intent_id: null, provider_ref: null, attested_by: a.approvedBy ?? cmd.cashierId };
        }
        case 'card_manual':
          if (!p.slipRef?.trim()) throw new AppError('SLIP_REQUIRED', 'thiếu số hóa đơn máy cà thẻ');
          return { method: 'card_manual', amount: p.amount, verification: 'card_slip', intent_id: null, provider_ref: p.slipRef, attested_by: null };
      }
    });
    const tendered = cash ? cash.tendered : null;
    const changeDue = cash ? cash.tendered - cash.amount : 0;

    // 4) Một giao dịch duy nhất
    return tx(this.db, () => {
      const at = this.now();
      const orderId = uuidv7();
      const docNo = this.nextDocNo('HD', at);
      const order = {
        id: orderId, doc_no: docNo, store_id: this.storeId, device_id: this.deviceId, shift_id: shift.id,
        cashier_id: cmd.cashierId, status: 'completed', subtotal, discount_total: discountTotal, total,
        cash_tendered: tendered, change_due: cash ? changeDue : null, payment_status: manual ? 'paid_manual' : 'paid',
        approved_by: approvedBy, created_at: at,
      };
      const lineRows = lines.map((l, i) => ({
        id: uuidv7(), order_id: orderId, line_no: l.lineNo, product_id: l.p.id, name_snapshot: l.p.name, barcode: l.barcode,
        qty_milli: l.qtyMilli, list_price: l.listPrice, unit_price: l.unitPrice, gross_amount: l.gross,
        line_discount: l.lineDiscount, order_discount_alloc: alloc[i], net_amount: l.gross - l.lineDiscount - alloc[i],
      }));
      const paymentRows = paymentPlans.map((p) => ({ id: uuidv7(), order_id: orderId, ...p, created_at: at }));
      const movementRows = lines
        .map((l, i) => ({ l, row: lineRows[i] }))
        .filter(({ l }) => l.p.track_stock)
        .map(({ l, row }) => ({
          id: uuidv7(), product_id: l.p.id, qty_delta_milli: -l.qtyMilli, kind: 'sale', ref_type: 'order',
          ref_id: orderId, ref_line_id: row.id, user_id: cmd.cashierId, created_at: at,
        }));

      const seq = this.emit('order.completed', orderId, { order, lines: lineRows, payments: paymentRows, movements: movementRows }, at);
      if (failAt === 'after_outbox') throw new AppError('INJECTED_FAILURE', failAt);

      run(
        this.db,
        `INSERT INTO orders (id, client_txn_id, payload_hash, doc_no, shift_id, cashier_id, status, subtotal, discount_total,
           total, cash_tendered, change_due, payment_status, device_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?)`,
        orderId, cmd.clientTxnId, payloadHash, docNo, shift.id, cmd.cashierId, subtotal, discountTotal, total,
        tendered, cash ? changeDue : null, order.payment_status, seq, at,
      );
      if (failAt === 'after_order') throw new AppError('INJECTED_FAILURE', failAt);

      const insLine = this.db.prepare(
        `INSERT INTO order_lines (id, order_id, line_no, product_id, name_snapshot, barcode, qty_milli, list_price, unit_price,
           gross_amount, line_discount, order_discount_alloc, net_amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of lineRows) {
        insLine.run(r.id, r.order_id, r.line_no, r.product_id, r.name_snapshot, r.barcode, r.qty_milli, r.list_price,
          r.unit_price, r.gross_amount, r.line_discount, r.order_discount_alloc, r.net_amount);
      }
      if (failAt === 'after_lines') throw new AppError('INJECTED_FAILURE', failAt);

      const insPay = this.db.prepare(
        `INSERT INTO payments (id, order_id, method, amount, verification, intent_id, provider_ref, attested_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of paymentRows) {
        insPay.run(p.id, p.order_id, p.method, p.amount, p.verification, p.intent_id, p.provider_ref, p.attested_by, p.created_at);
      }
      if (failAt === 'after_payments') throw new AppError('INJECTED_FAILURE', failAt);

      const insMv = this.db.prepare(
        `INSERT INTO stock_movements (id, product_id, qty_delta_milli, kind, ref_type, ref_id, ref_line_id, user_id, device_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const m of movementRows) {
        insMv.run(m.id, m.product_id, m.qty_delta_milli, m.kind, m.ref_type, m.ref_id, m.ref_line_id, m.user_id, seq, m.created_at);
      }
      if (failAt === 'after_movements') throw new AppError('INJECTED_FAILURE', failAt);

      run(
        this.db,
        `INSERT INTO print_jobs (id, ref_type, ref_id, status, created_at, updated_at) VALUES (?, 'order', ?, 'queued', ?, ?)`,
        uuidv7(), orderId, at, at,
      );
      run(this.db, 'DELETE FROM cart_draft WHERE client_txn_id = ?', cmd.clientTxnId);
      appendAudit(this.db, at, {
        userId: cmd.cashierId, action: 'sale.commit', entity: 'order', entityId: orderId,
        details: { doc_no: docNo, total, discount_total: discountTotal, approved_by: approvedBy, price_overrides: priceOverrides.length },
      });
      return { orderId, docNo, total, changeDue, duplicate: false };
    });
  }

  /** Hủy đơn: chỉ trong ca đang mở, chưa có phiếu trả. Không xóa — đánh dấu hủy và ghi biến động đảo. */
  voidOrder(args: { orderId: string; userId: string; reason: string; approver?: Approval }): { duplicate: boolean } {
    const o = one(this.db, 'SELECT * FROM orders WHERE id = ?', args.orderId);
    if (!o) throw new AppError('ORDER_NOT_FOUND', args.orderId);
    if (o.status === 'voided') return { duplicate: true };
    const shift = this.openShiftRow();
    if (!shift || shift.id !== o.shift_id) throw new AppError('VOID_OUTSIDE_SHIFT', 'chỉ hủy đơn trong ca đang mở; ngoài ca dùng trả hàng');
    if (one(this.db, 'SELECT 1 FROM returns WHERE original_order_id = ?', args.orderId)) {
      throw new AppError('ORDER_HAS_RETURNS', 'đơn đã có phiếu trả');
    }
    if (!args.reason?.trim()) throw new AppError('REASON_REQUIRED', 'thiếu lý do hủy');
    const { approvedBy } = this.authorize(args.userId, 'order.void', args.approver);
    return tx(this.db, () => {
      const at = this.now();
      const lines = all(this.db,
        `SELECT l.* FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = ? AND p.track_stock = 1`, args.orderId);
      const movements = lines.map((l) => ({
        id: uuidv7(), product_id: l.product_id, qty_delta_milli: l.qty_milli, kind: 'void', ref_type: 'order',
        ref_id: args.orderId, ref_line_id: l.id, user_id: args.userId, created_at: at,
      }));
      const nonCash = all(this.db, `SELECT method, amount FROM payments WHERE order_id = ? AND method <> 'cash'`, args.orderId);
      const seq = this.emit('order.voided', args.orderId, {
        order_id: args.orderId, voided_at: at, voided_by: args.userId, approved_by: approvedBy, reason: args.reason,
        non_cash_to_refund: nonCash, movements,
      }, at);
      run(this.db, `UPDATE orders SET status = 'voided', voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?`,
        at, args.userId, args.reason, args.orderId);
      const ins = this.db.prepare(
        `INSERT INTO stock_movements (id, product_id, qty_delta_milli, kind, ref_type, ref_id, ref_line_id, user_id, device_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const m of movements) ins.run(m.id, m.product_id, m.qty_delta_milli, m.kind, m.ref_type, m.ref_id, m.ref_line_id, m.user_id, seq, at);
      appendAudit(this.db, at, { userId: args.userId, action: 'order.void', entity: 'order', entityId: args.orderId, details: { reason: args.reason, approved_by: approvedBy } });
      return { duplicate: false };
    });
  }

  // ------------------------------------------------------------------
  // TRẢ HÀNG
  // ------------------------------------------------------------------
  createReturn(cmd: ReturnCommand): { returnId: string; docNo: string; refundTotal: number; duplicate: boolean } {
    const payloadHash = sha256(canonicalJson(stripSecrets(cmd)));
    const existing = one(this.db, 'SELECT * FROM returns WHERE client_txn_id = ?', cmd.clientTxnId);
    if (existing) {
      if (existing.payload_hash !== payloadHash) throw new AppError('IDEMPOTENCY_CONFLICT', 'cùng mã nhưng nội dung khác');
      return { returnId: existing.id, docNo: existing.doc_no, refundTotal: existing.refund_total, duplicate: true };
    }
    const order = one(this.db, 'SELECT * FROM orders WHERE id = ?', cmd.orderId);
    if (!order) throw new AppError('ORDER_NOT_FOUND', cmd.orderId);
    if (order.status !== 'completed') throw new AppError('ORDER_NOT_RETURNABLE', 'đơn đã hủy');
    const shift = this.openShiftRow();
    if (!shift) throw new AppError('NO_OPEN_SHIFT', 'chưa mở ca');
    if (!cmd.reason?.trim()) throw new AppError('REASON_REQUIRED', 'thiếu lý do trả');
    if (!cmd.lines.length) throw new AppError('EMPTY_RETURN', 'không có dòng trả');
    let { approvedBy } = this.authorize(cmd.userId, 'return.with_receipt', cmd.approver);
    if (cmd.lines.some((l) => !l.restock)) {
      approvedBy = approvedBy ?? this.authorize(cmd.userId, 'return.no_restock', cmd.approver).approvedBy;
    }

    const seen = new Set<string>();
    const plans = cmd.lines.map((rl) => {
      if (seen.has(rl.orderLineId)) throw new AppError('DUPLICATE_LINE', rl.orderLineId);
      seen.add(rl.orderLineId);
      const ol = one(this.db, 'SELECT * FROM order_lines WHERE id = ? AND order_id = ?', rl.orderLineId, cmd.orderId);
      if (!ol) throw new AppError('LINE_NOT_IN_ORDER', rl.orderLineId);
      const prev = one(this.db,
        'SELECT COALESCE(SUM(qty_milli), 0) AS q, COALESCE(SUM(refund_amount), 0) AS r FROM return_lines WHERE order_line_id = ?',
        rl.orderLineId)!;
      const refund = refundForReturn({
        netAmount: ol.net_amount, soldQtyMilli: ol.qty_milli, alreadyReturnedQtyMilli: prev.q as number,
        alreadyRefunded: prev.r as number, qtyMilli: rl.qtyMilli,
      });
      const tracked = (one(this.db, 'SELECT track_stock FROM products WHERE id = ?', ol.product_id)!.track_stock as number) === 1;
      return { ol, qtyMilli: rl.qtyMilli, restock: rl.restock, refund, tracked };
    });
    const refundTotal = plans.reduce((s, p) => s + p.refund, 0);
    const refundMethod = cmd.refundMethod ?? 'cash';

    return tx(this.db, () => {
      const at = this.now();
      const id = uuidv7();
      const docNo = this.nextDocNo('TH', at);
      const ret = {
        id, doc_no: docNo, original_order_id: cmd.orderId, shift_id: shift.id, refund_total: refundTotal,
        refund_method: refundMethod, reason: cmd.reason, created_by: cmd.userId, approved_by: approvedBy, created_at: at,
      };
      const lineRows = plans.map((p) => ({
        id: uuidv7(), return_id: id, order_line_id: p.ol.id, product_id: p.ol.product_id, qty_milli: p.qtyMilli,
        refund_amount: p.refund, restock: p.restock ? 1 : 0,
      }));
      const movements = plans
        .map((p, i) => ({ p, row: lineRows[i] }))
        .filter(({ p }) => p.restock && p.tracked)
        .map(({ p, row }) => ({
          id: uuidv7(), product_id: p.ol.product_id, qty_delta_milli: p.qtyMilli, kind: 'return', ref_type: 'return',
          ref_id: id, ref_line_id: row.id, user_id: cmd.userId, created_at: at,
        }));
      const seq = this.emit('return.completed', id, { return: ret, lines: lineRows, movements }, at);
      run(this.db,
        `INSERT INTO returns (id, client_txn_id, payload_hash, doc_no, original_order_id, shift_id, refund_total, refund_method,
           reason, created_by, approved_by, device_seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, cmd.clientTxnId, payloadHash, docNo, cmd.orderId, shift.id, refundTotal, refundMethod, cmd.reason,
        cmd.userId, approvedBy, seq, at);
      const insL = this.db.prepare(
        `INSERT INTO return_lines (id, return_id, order_line_id, product_id, qty_milli, refund_amount, restock) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of lineRows) insL.run(r.id, r.return_id, r.order_line_id, r.product_id, r.qty_milli, r.refund_amount, r.restock);
      const insM = this.db.prepare(
        `INSERT INTO stock_movements (id, product_id, qty_delta_milli, kind, ref_type, ref_id, ref_line_id, user_id, device_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const m of movements) insM.run(m.id, m.product_id, m.qty_delta_milli, m.kind, m.ref_type, m.ref_id, m.ref_line_id, m.user_id, seq, at);
      appendAudit(this.db, at, { userId: cmd.userId, action: 'return.create', entity: 'return', entityId: id, details: { doc_no: docNo, refund_total: refundTotal, approved_by: approvedBy } });
      return { returnId: id, docNo, refundTotal, duplicate: false };
    });
  }

  // ------------------------------------------------------------------
  // KHO: nhập hàng, điều chỉnh, kiểm kê
  // ------------------------------------------------------------------
  postReceipt(args: { userId: string; approver?: Approval; supplierId?: string; note?: string; lines: { productId: string; qtyMilli: number; unitCost: number }[] }): { receiptId: string; docNo: string; total: number } {
    const { approvedBy } = this.authorize(args.userId, 'receipt.post', args.approver);
    if (!args.lines.length) throw new AppError('EMPTY_RECEIPT', 'phiếu nhập trống');
    for (const l of args.lines) {
      if (!one(this.db, 'SELECT 1 FROM products WHERE id = ?', l.productId)) throw new AppError('PRODUCT_NOT_FOUND', l.productId);
      if (!Number.isInteger(l.qtyMilli) || l.qtyMilli <= 0) throw new AppError('INVALID_QTY', l.productId);
      if (!Number.isInteger(l.unitCost) || l.unitCost < 0) throw new AppError('INVALID_COST', l.productId);
    }
    return tx(this.db, () => {
      const at = this.now();
      const id = uuidv7();
      const docNo = this.nextDocNo('PN', at);
      const lineRows = args.lines.map((l) => ({
        id: uuidv7(), receipt_id: id, product_id: l.productId, qty_milli: l.qtyMilli, unit_cost: l.unitCost,
        amount: lineGross(l.unitCost, l.qtyMilli),
      }));
      const total = lineRows.reduce((s, l) => s + l.amount, 0);
      const movements = lineRows.map((l) => ({
        id: uuidv7(), product_id: l.product_id, qty_delta_milli: l.qty_milli, kind: 'receipt', ref_type: 'receipt',
        ref_id: id, ref_line_id: l.id, unit_cost: l.unit_cost, user_id: args.userId, created_at: at,
      }));
      const receipt = { id, doc_no: docNo, supplier_id: args.supplierId ?? null, total, note: args.note ?? null, posted_by: args.userId, approved_by: approvedBy, posted_at: at };
      const seq = this.emit('receipt.posted', id, { receipt, lines: lineRows, movements }, at);
      run(this.db,
        `INSERT INTO purchase_receipts (id, doc_no, supplier_id, status, total, note, created_by, posted_by, posted_at, device_seq, created_at)
         VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
        id, docNo, args.supplierId ?? null, total, args.note ?? null, args.userId, args.userId, at, seq, at);
      const insL = this.db.prepare(
        'INSERT INTO purchase_receipt_lines (id, receipt_id, product_id, qty_milli, unit_cost, amount) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (const l of lineRows) insL.run(l.id, l.receipt_id, l.product_id, l.qty_milli, l.unit_cost, l.amount);
      run(this.db, `UPDATE purchase_receipts SET status = 'posted' WHERE id = ?`, id);
      const insM = this.db.prepare(
        `INSERT INTO stock_movements (id, product_id, qty_delta_milli, kind, ref_type, ref_id, ref_line_id, unit_cost, user_id, device_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const m of movements) insM.run(m.id, m.product_id, m.qty_delta_milli, m.kind, m.ref_type, m.ref_id, m.ref_line_id, m.unit_cost, m.user_id, seq, at);
      appendAudit(this.db, at, { userId: args.userId, action: 'receipt.post', entity: 'receipt', entityId: id, details: { doc_no: docNo, total, approved_by: approvedBy } });
      return { receiptId: id, docNo, total };
    });
  }

  adjustStock(args: { userId: string; approver?: Approval; productId: string; deltaMilli: number; reason: string }): string {
    const { approvedBy } = this.authorize(args.userId, 'stock.adjust', args.approver);
    if (!args.reason?.trim()) throw new AppError('REASON_REQUIRED', 'điều chỉnh tồn phải có lý do');
    if (!Number.isInteger(args.deltaMilli) || args.deltaMilli === 0) throw new AppError('INVALID_QTY', 'chênh lệch');
    return tx(this.db, () => {
      const at = this.now();
      const id = uuidv7();
      const docNo = this.nextDocNo('DC', at);
      const mv = { id: uuidv7(), product_id: args.productId, qty_delta_milli: args.deltaMilli, kind: 'adjustment', ref_type: 'adjustment', ref_id: id, reason: args.reason, user_id: args.userId, created_at: at };
      const seq = this.emit('adjustment.posted', id, { adjustment: { id, doc_no: docNo, reason: args.reason, user_id: args.userId, approved_by: approvedBy, created_at: at }, movements: [mv] }, at);
      run(this.db,
        `INSERT INTO stock_movements (id, product_id, qty_delta_milli, kind, ref_type, ref_id, reason, user_id, device_seq, created_at)
         VALUES (?, ?, ?, 'adjustment', 'adjustment', ?, ?, ?, ?, ?)`,
        mv.id, args.productId, args.deltaMilli, id, args.reason, args.userId, seq, at);
      appendAudit(this.db, at, { userId: args.userId, action: 'stock.adjust', entity: 'product', entityId: args.productId, details: { doc_no: docNo, delta: args.deltaMilli, reason: args.reason, approved_by: approvedBy } });
      return id;
    });
  }

  startStocktake(args: { userId: string; note?: string }): string {
    this.authorize(args.userId, 'stocktake.count');
    return tx(this.db, () => {
      const at = this.now();
      const id = uuidv7();
      run(this.db, `INSERT INTO stocktakes (id, doc_no, status, scope_note, created_by, created_at) VALUES (?, ?, 'counting', ?, ?, ?)`,
        id, this.nextDocNo('KK', at), args.note ?? null, args.userId, at);
      return id;
    });
  }

  /** Ghi số đếm cùng tồn hệ thống TẠI LÚC ĐẾM; quầy vẫn bán bình thường trong khi kiểm kê. */
  countStocktakeLine(args: { stocktakeId: string; productId: string; countedQtyMilli: number; userId: string }): void {
    this.authorize(args.userId, 'stocktake.count');
    const st = one(this.db, 'SELECT status FROM stocktakes WHERE id = ?', args.stocktakeId);
    if (!st || st.status !== 'counting') throw new AppError('STOCKTAKE_NOT_OPEN', args.stocktakeId);
    if (!Number.isInteger(args.countedQtyMilli) || args.countedQtyMilli < 0) throw new AppError('INVALID_QTY', 'số đếm');
    const at = this.now();
    run(this.db,
      `INSERT INTO stocktake_lines (id, stocktake_id, product_id, counted_qty_milli, system_qty_at_count, counted_at, counted_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(stocktake_id, product_id) DO UPDATE SET counted_qty_milli = excluded.counted_qty_milli,
         system_qty_at_count = excluded.system_qty_at_count, counted_at = excluded.counted_at, counted_by = excluded.counted_by`,
      uuidv7(), args.stocktakeId, args.productId, args.countedQtyMilli, this.stockOf(args.productId), at, args.userId);
  }

  postStocktake(args: { stocktakeId: string; userId: string; approver?: Approval }): { productId: string; deltaMilli: number }[] {
    const { approvedBy } = this.authorize(args.userId, 'stocktake.post', args.approver);
    const st = one(this.db, 'SELECT * FROM stocktakes WHERE id = ?', args.stocktakeId);
    if (!st || st.status !== 'counting') throw new AppError('STOCKTAKE_NOT_OPEN', args.stocktakeId);
    return tx(this.db, () => {
      const at = this.now();
      const lines = all(this.db, 'SELECT * FROM stocktake_lines WHERE stocktake_id = ?', args.stocktakeId);
      const deltas = lines.map((l) => ({ l, delta: (l.counted_qty_milli as number) - (l.system_qty_at_count as number) }));
      const movements = deltas.filter((d) => d.delta !== 0).map((d) => ({
        id: uuidv7(), product_id: d.l.product_id, qty_delta_milli: d.delta, kind: 'stocktake', ref_type: 'stocktake',
        ref_id: args.stocktakeId, ref_line_id: d.l.id, user_id: args.userId, created_at: at,
      }));
      const seq = this.emit('stocktake.posted', args.stocktakeId, {
        stocktake: { id: args.stocktakeId, doc_no: st.doc_no, posted_by: args.userId, approved_by: approvedBy, posted_at: at },
        lines: lines.map((l) => ({ product_id: l.product_id, counted_qty_milli: l.counted_qty_milli, system_qty_at_count: l.system_qty_at_count, counted_at: l.counted_at })),
        movements,
      }, at);
      const ins = this.db.prepare(
        `INSERT INTO stock_movements (id, product_id, qty_delta_milli, kind, ref_type, ref_id, ref_line_id, user_id, device_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const m of movements) ins.run(m.id, m.product_id, m.qty_delta_milli, m.kind, m.ref_type, m.ref_id, m.ref_line_id, m.user_id, seq, at);
      run(this.db, `UPDATE stocktakes SET status = 'posted', posted_by = ?, posted_at = ? WHERE id = ?`, args.userId, at, args.stocktakeId);
      appendAudit(this.db, at, { userId: args.userId, action: 'stocktake.post', entity: 'stocktake', entityId: args.stocktakeId, details: { lines: lines.length, adjusted: movements.length, approved_by: approvedBy } });
      return deltas.map((d) => ({ productId: d.l.product_id as string, deltaMilli: d.delta }));
    });
  }

  // ------------------------------------------------------------------
  // ĐỒNG BỘ
  // ------------------------------------------------------------------
  pendingEvents(limit = 500): PendingEvent[] {
    return all(this.db, 'SELECT * FROM outbox WHERE acked_at IS NULL ORDER BY device_seq LIMIT ?', limit).map((r) => ({
      eventId: r.event_id, deviceSeq: r.device_seq, type: r.event_type, aggregateId: r.aggregate_id,
      createdAt: r.created_at, payload: JSON.parse(r.payload),
    }));
  }

  markAcked(throughSeq: number): void {
    run(this.db, 'UPDATE outbox SET acked_at = ? WHERE device_seq <= ? AND acked_at IS NULL', this.now(), throughSeq);
  }

  /** Áp dụng TẤT CẢ các trang của một lần kéo trong MỘT giao dịch, để tồn hiển thị không bị cộng trùng giữa chừng. */
  applyPull(resp: PullResponse): void {
    tx(this.db, () => {
      const at = this.now();
      for (const c of resp.changes) {
        const d = c.data;
        switch (c.entity) {
          case 'user':
            run(this.db,
              `INSERT INTO users (id, name, role, pin_hash, active, version) VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET name = excluded.name, role = excluded.role, pin_hash = excluded.pin_hash,
                 active = excluded.active, version = excluded.version WHERE excluded.version > users.version`,
              d.id, d.name, d.role, d.pin_hash, d.active, d.version);
            break;
          case 'product':
            run(this.db,
              `INSERT INTO products (id, sku, name, unit, sell_price, cost_hint, is_weighed, track_stock, active, origin, version, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'cloud', ?, ?)
               ON CONFLICT(id) DO UPDATE SET sku = excluded.sku, name = excluded.name, unit = excluded.unit,
                 sell_price = excluded.sell_price, cost_hint = excluded.cost_hint, is_weighed = excluded.is_weighed,
                 track_stock = excluded.track_stock, active = excluded.active, origin = 'cloud', version = excluded.version,
                 updated_at = excluded.updated_at WHERE excluded.version > products.version`,
              d.id, d.sku, d.name, d.unit, d.sell_price, d.cost_hint ?? null, d.is_weighed, d.track_stock, d.active, d.version, at);
            break;
          case 'barcode':
            run(this.db,
              `INSERT INTO barcodes (code, product_id, qty_milli) VALUES (?, ?, ?)
               ON CONFLICT(code) DO UPDATE SET product_id = excluded.product_id, qty_milli = excluded.qty_milli`,
              d.code, d.product_id, d.qty_milli);
            break;
          case 'stock':
            run(this.db,
              `INSERT INTO stock_server (product_id, qty_milli, pulled_at) VALUES (?, ?, ?)
               ON CONFLICT(product_id) DO UPDATE SET qty_milli = excluded.qty_milli, pulled_at = excluded.pulled_at`,
              d.product_id, d.qty_milli, at);
            break;
          default:
            throw new AppError('UNKNOWN_ENTITY', c.entity);
        }
      }
      run(this.db, `INSERT INTO sync_state (key, value) VALUES ('pull_cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(resp.nextCursor));
      if (!resp.hasMore) {
        run(this.db, `INSERT INTO sync_state (key, value) VALUES ('server_applied_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(resp.deviceAppliedSeq));
        run(this.db, 'UPDATE outbox SET acked_at = ? WHERE device_seq <= ? AND acked_at IS NULL', at, resp.deviceAppliedSeq);
      }
    });
  }

  pullCursor(): number {
    return Number(one(this.db, `SELECT value FROM sync_state WHERE key = 'pull_cursor'`)?.value ?? 0);
  }
}
