/**
 * fixtures-engine.mjs — bộ máy chạy lại fixture JSON qua reference-impl.
 *
 * Được dùng bởi cả hai phía:
 *   - tools/export-fixtures.mjs  : dựng kịch bản, ghi specs/fixtures/<nhóm>.json
 *   - tools/fixtures.test.mjs    : đọc JSON, chạy lại từng ca, so khớp `then`
 *
 * Mô hình một ca fixture:
 *   given.world  : luôn "std" (thế giới mẫu của test/helpers.makeWorld)
 *   given.cloud  : các bước chạy trên CloudSim TRƯỚC khi gắn quầy
 *   given.pos    : các quầy (mặc định một quầy dev-1/Q1)
 *   given.setup  : các bước chuẩn bị (có thể bắt lỗi bằng "expectError")
 *   when         : một thao tác đo lường {op, on?, args?}
 *   then         : {ok, code?, result?, checks?, after?}
 *
 * Tham chiếu trong args/checks:
 *   "$users.cashier" "$products.milk" "$pins.manager"  — thế giới mẫu
 *   "$<tên-bắt>" / "$<tên-bắt>.<đường.dẫn>"             — giá trị bắt bằng "as"
 *   Chuỗi có "$" ở giữa được nội suy (vd "FT$intent.orderCode").
 *   Trong `then.result`/`expect`: "$uuid" = mọi UUID, "$any" = khác null/undefined.
 */
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { makeClock, assertStockLedgerSum, PINS } from '../reference-impl/test/helpers.ts';
import { CloudSim } from '../reference-impl/src/cloud.ts';
import { PosStore } from '../reference-impl/src/pos.ts';
import { syncOnce } from '../reference-impl/src/sync.ts';
import { one, all, run } from '../reference-impl/src/db.ts';
import { verifyAuditChain } from '../reference-impl/src/audit.ts';
import { payosSign } from '../reference-impl/src/payos.ts';
import { allocateProportional, refundForReturn } from '../reference-impl/src/money.ts';
import { uuidv7, hashPin } from '../reference-impl/src/util.ts';

export const DEFAULT_CLOCK_START = '2026-11-10T02:00:00.000Z';
export const PAYOS_KEY = 'checksum-key-test';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MATCHERS = new Set(['$uuid', '$any', '$exists', '$null']);

// ------------------------------------------------------------------ context

// hashPin dùng scrypt (~20ms/lần): tính MỘT lần mỗi process rồi tái dùng cho mọi
// thế giới fixture — pin_hash là chuỗi "scrypt$salt$hash" tự chứa muối nên verify
// vẫn đúng. Bỏ qua cloud.createUser (vốn gọi hashPin mỗi lần) và insert trực tiếp
// cùng shape change_log mà createUser/logChange tạo ra.
let PIN_HASHES = null;
function pinHashes() {
  if (!PIN_HASHES) {
    PIN_HASHES = {};
    for (const [k, pin] of Object.entries(PINS)) PIN_HASHES[k] = hashPin(pin);
  }
  return PIN_HASHES;
}

const USER_SEED = [
  ['owner', 'Chị Lan (chủ)', 'owner'],
  ['manager', 'Anh Tú (quản lý)', 'manager'],
  ['cashier', 'Hà (thu ngân)', 'cashier'],
  ['cashier2', 'Minh (thu ngân)', 'cashier'],
  ['stockkeeper', 'Bình (thủ kho)', 'stockkeeper'],
];

/** Bản makeWorld tối ưu cho fixture: cùng seed với test/helpers nhưng user insert trực tiếp. */
export function makeFixtureWorld() {
  const dir = mkdtempSync(join(tmpdir(), 'ban-le-fixture-'));
  const clock = makeClock();
  const cloud = new CloudSim(':memory:', clock.now);
  const hashes = pinHashes();
  const users = {};
  for (const [key, name, role] of USER_SEED) {
    const id = uuidv7();
    const row = { id, name, role, pin_hash: hashes[key], active: 1, version: 1 };
    run(cloud.db,
      'INSERT INTO users (id, name, role, pin_hash, active, version) VALUES (?, ?, ?, ?, ?, ?)',
      id, name, role, row.pin_hash, 1, 1);
    run(cloud.db, 'INSERT INTO change_log (entity, entity_id, data) VALUES (?, ?, ?)',
      'user', id, JSON.stringify(row));
    users[key] = id;
  }
  const products = {
    milk: cloud.createProduct({ sku: 'SUA-1L', name: 'Sữa tươi 1L', sellPrice: 32_000, barcodes: [{ code: '8930000000011' }, { code: '8930000000028', qtyMilli: 12_000 }] }),
    bread: cloud.createProduct({ sku: 'BMI-01', name: 'Bánh mì gối', sellPrice: 18_500, barcodes: [{ code: '8930000000035' }] }),
    rice: cloud.createProduct({ sku: 'GAO-ST25', name: 'Gạo ST25 (kg)', unit: 'kg', sellPrice: 36_000, isWeighed: true, barcodes: [{ code: '2000001' }] }),
    bag: cloud.createProduct({ sku: 'TUI', name: 'Túi nilon', sellPrice: 1_000, trackStock: false }),
  };
  cloud.setOpeningStock(products.milk, 20_000, 25_000);
  cloud.setOpeningStock(products.bread, 10_000, 12_000);
  cloud.setOpeningStock(products.rice, 50_000, 28_000);
  return { dir, cloud, clock, users, products };
}

/**
 * Dựng thế giới + chạy given.cloud / gắn quầy / chạy given.setup. Trả về ctx.
 * extra: {when, then, checks, after} — dùng để nhận diện ca cần CSDL file thật
 * (reopen / posOpenError / sameFileAs). Mặc định quầy chạy ':memory:' vì exec
 * schema trên file tốn ~150ms còn trên bộ nhớ chỉ ~2ms.
 */
export function createContext(given = {}, extra = {}) {
  const w = makeFixtureWorld();
  const ctx = {
    world: w,
    cloud: w.cloud,
    clock: w.clock,
    users: w.users,
    products: w.products,
    pins: PINS,
    pos: {},
    posSpec: {},
    posOrder: [],
    captures: {},
  };
  for (const s of given.cloud ?? []) runStep(ctx, s);

  const rawSpecs = given.pos ?? [{ deviceId: 'dev-1', prefix: 'Q1' }];
  const specs = rawSpecs.map((s, i) => ({
    name: s.name ?? (rawSpecs.length === 1 ? 'pos' : (s.deviceId ?? `p${i}`)),
    deviceId: s.deviceId,
    prefix: s.prefix,
    file: s.file,
    sameFileAs: s.sameFileAs,
    _path: null,
  }));
  ctx.posSpec = Object.fromEntries(specs.map((s) => [s.name, s]));
  const probe = [...(given.setup ?? []), extra.when, ...(extra.after ?? []),
    ...(extra.checks ?? []), ...(extra.then?.after ?? []),
    ...(extra.then?.checks ?? [])].filter(Boolean);
  const needsFile = specs.some((s) => s.sameFileAs || s.file)
    || probe.some((s) => s.op === 'reopen' || s.op === 'posOpenError');
  for (const s of specs) {
    s._path = (s.memory ?? !needsFile) ? ':memory:' : posPath(ctx, s);
  }
  for (const s of specs) attachPos(ctx, s);

  for (const s of given.setup ?? []) runStep(ctx, s);
  return ctx;
}

function posPath(ctx, spec, seen = new Set()) {
  if (spec._path) return spec._path;
  if (seen.has(spec)) throw new Error('sameFileAs tạo vòng lặp');
  seen.add(spec);
  if (spec.sameFileAs) {
    const target = Object.values(ctx.posSpec).find((t) => t.name === spec.sameFileAs || t.deviceId === spec.sameFileAs);
    if (!target) throw new Error(`sameFileAs trỏ tới quầy không tồn tại: ${spec.sameFileAs}`);
    spec._path = posPath(ctx, target, seen);
  } else {
    spec._path = join(ctx.world.dir, spec.file ?? `${spec.deviceId}.db`);
  }
  return spec._path;
}

function attachPos(ctx, spec) {
  ctx.cloud.registerDevice(spec.deviceId, 'store-1');
  const pos = new PosStore({
    path: posPath(ctx, spec), storeId: 'store-1', deviceId: spec.deviceId,
    devicePrefix: spec.prefix, clock: ctx.clock.now,
  });
  // sameFileAs = kết nối thứ hai vào cùng file (mô phỏng tiến trình song song): không sync lúc gắn.
  if (!spec.sameFileAs) syncOnce(pos, ctx.cloud);
  ctx.pos[spec.name] = pos;
  ctx.posOrder.push(spec.name);
}

function firstPosName(ctx) {
  return ctx.posOrder[0];
}

function pickPos(ctx, name) {
  const n = name ?? firstPosName(ctx);
  const p = ctx.pos[n];
  if (!p) throw new Error(`quầy không tồn tại: ${n} (có: ${ctx.posOrder.join(', ')})`);
  return p;
}

// ------------------------------------------------------------ resolve "$…"

function resolvePath(ctx, ref) {
  const parts = ref.slice(1).split('.');
  const head = parts[0];
  let cur;
  if (head === 'users') cur = ctx.users;
  else if (head === 'products') cur = ctx.products;
  else if (head === 'pins') cur = ctx.pins;
  else cur = ctx.captures[head];
  if (cur === undefined) throw new Error(`tham chiếu fixture không tồn tại: ${ref}`);
  for (const p of parts.slice(1)) {
    cur = cur?.[p];
    if (cur === undefined) throw new Error(`tham chiếu fixture không tồn tại: ${ref}`);
  }
  return cur;
}

/** resolve sâu: "$x.y" nguyên chuỗi -> giá trị thô; "$" giữa chuỗi -> nội suy text. */
export function resolveValue(ctx, v) {
  if (typeof v === 'string') {
    if (v.startsWith('$')) {
      if (MATCHERS.has(v)) return v; // matcher, không phải ref
      return resolvePath(ctx, v);
    }
    if (v.includes('$')) {
      return v.replace(/\$([A-Za-z_][\w]*(?:\.[\w]+)*)/g, (_m, p) => {
        const r = resolvePath(ctx, `$${p}`);
        return r === null || r === undefined ? '' : String(r);
      });
    }
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => resolveValue(ctx, x));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveValue(ctx, x)]));
  }
  return v;
}

/** resolve cho phía `expect`: giống resolveValue nhưng "$uuid"/"$any" giữ nguyên làm matcher. */
function resolveExpected(ctx, v) {
  if (typeof v === 'string' && MATCHERS.has(v)) return v;
  return resolveValue(ctx, v);
}

// ------------------------------------------------------------------- ops

const POS_METHODS = new Set([
  'openShift', 'commitSale', 'createReturn', 'voidOrder', 'cashMove', 'closeShift',
  'expectedCash', 'postReceipt', 'adjustStock', 'startStocktake', 'countStocktakeLine',
  'postStocktake', 'quickAddProduct', 'saveCartDraft', 'loadCartDraft', 'lookupBarcode',
  'checkPin', 'authorize', 'recordIntent', 'stockOf', 'pullCursor',
]);
const CLOUD_METHODS = new Set([
  'createProduct', 'createUser', 'setOpeningStock', 'updateSellPrice', 'registerDevice',
  'revokeDevice', 'createPaymentIntent', 'getIntent', 'cancelIntent', 'reconcilePayments',
  'salesSummary', 'stockOf', 'anomalies', 'push', 'pull',
]);
const HARNESS_OPS = new Set([
  'advanceClock', 'sync', 'pendingEvents', 'pushPending', 'pushSeq', 'pushForged', 'pushRaw',
  'verifiedIntent', 'payosWebhook', 'sql', 'execSql', 'execSqlBatch', 'reopen', 'moneyFuzz',
  'tamperAudit', 'markAcked',
]);

/** op -> tham số gọi method (mảng). Mặc định: một object args. */
const ADAPTERS = {
  // PosStore
  expectedCash: (a) => [a?.shiftId ?? a],
  stockOf: (a) => [a?.productId ?? a],
  lookupBarcode: (a) => [a?.code ?? a],
  saveCartDraft: (a) => [a?.clientTxnId, a?.data],
  checkPin: (a) => [a.userId, a.pin],
  authorize: (a) => [a.userId, a.permission, a.approver],
  pendingEvents: (a) => (a?.limit ? [a.limit] : []),
  pullCursor: () => [],
  // CloudSim
  setOpeningStock: (a) => [a.productId, a.qtyMilli, a.unitCost],
  updateSellPrice: (a) => [a.productId, a.sellPrice],
  registerDevice: (a) => [a.deviceId, a.storeId ?? 'store-1'],
  revokeDevice: (a) => [a.deviceId],
  getIntent: (a) => [a.id ?? a],
  cancelIntent: (a) => [a.id ?? a],
  anomalies: (a) => (a?.kind ? [a.kind] : []),
  salesSummary: (a) => (a ? [a] : []),
  push: (a) => [a.deviceId, a.events],
  pull: (a) => [a.deviceId, a.cursor ?? 0, a.limit],
};

function callParams(op, args) {
  const ad = ADAPTERS[op];
  if (ad) return ad(args);
  if (args === undefined || args === null) return [];
  return Array.isArray(args) ? args : [args];
}

/** Chạy một op trên đúng đích. Trả {ok:true,value} | {ok:false,error:{code,message}}. */
export function runOp(ctx, step) {
  const { op } = step;
  const rawArgs = step.args;
  try {
    let value;
    if (op === 'commitSale') {
      // commitSale(cmd, failAt?) — failAt là field riêng của step.
      const pos = pickPos(ctx, step.on);
      value = pos.commitSale(resolveValue(ctx, rawArgs), step.failAt);
    } else if (HARNESS_OPS.has(op)) {
      value = runHarness(ctx, step);
    } else {
      const inPos = POS_METHODS.has(op);
      const inCloud = CLOUD_METHODS.has(op);
      if (inPos && inCloud) {
        if (!step.on) throw new Error(`op "${op}" có ở cả pos lẫn cloud — cần "on"`);
        value = step.on === 'cloud' ? callCloud(ctx, op, rawArgs) : callPos(ctx, step.on, op, rawArgs);
      } else if (inPos) {
        value = callPos(ctx, step.on, op, rawArgs);
      } else if (inCloud) {
        value = callCloud(ctx, op, rawArgs);
      } else {
        throw new Error(`op không biết: ${op}`);
      }
    }
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: { code: e?.code ?? null, message: String(e?.message ?? e) } };
  }
}

function callPos(ctx, name, op, rawArgs) {
  const pos = pickPos(ctx, name);
  const args = resolveValue(ctx, rawArgs);
  return pos[op](...callParams(op, args));
}

function callCloud(ctx, op, rawArgs) {
  const args = resolveValue(ctx, rawArgs);
  const params = callParams(op, args);
  return ctx.cloud[op](...params);
}

// --------------------------------------------------------------- harness

function runHarness(ctx, step) {
  const a = resolveValue(ctx, step.args);
  switch (step.op) {
    case 'advanceClock':
      ctx.clock.advance(a?.ms ?? 0);
      return ctx.clock.now().toISOString();
    case 'sync': {
      const pos = pickPos(ctx, a?.pos ?? step.on);
      return syncOnce(pos, ctx.cloud, { dropAck: a?.dropAck, batch: a?.batch, pageSize: a?.pageSize });
    }
    case 'pendingEvents':
      return pickPos(ctx, a?.pos ?? step.on).pendingEvents();
    case 'pushPending': {
      const pos = pickPos(ctx, a?.pos ?? step.on);
      return ctx.cloud.push(a?.deviceId ?? pos.deviceId, pos.pendingEvents());
    }
    case 'pushSeq': {
      const pos = pickPos(ctx, a?.pos ?? step.on);
      const want = new Set(a?.seqs ?? []);
      const evs = pos.pendingEvents().filter((e) => want.has(e.deviceSeq));
      return ctx.cloud.push(a?.deviceId ?? pos.deviceId, evs);
    }
    case 'pushRaw':
      return ctx.cloud.push(a.deviceId, a.events);
    case 'pushForged': {
      const pos = pickPos(ctx, a?.pos ?? step.on);
      const evs = pos.pendingEvents();
      const src = evs[a?.index ?? 0];
      if (!src) throw new Error('pushForged: không có sự kiện');
      const forged = { ...src, eventId: a?.eventId ?? `forged-${src.deviceSeq}` };
      return ctx.cloud.push(a?.deviceId ?? pos.deviceId, [forged]);
    }
    case 'verifiedIntent': {
      // Luồng giống helper verifiedIntent trong test: tạo intent -> webhook ký đúng -> ghi về quầy.
      const pos = pickPos(ctx, a?.pos ?? step.on);
      const intent = ctx.cloud.createPaymentIntent({ clientTxnId: a.clientTxnId, amount: a.amount });
      const data = payosData(intent.orderCode, a.amount, a.reference);
      const key = a.checksumKey ?? PAYOS_KEY;
      const res = ctx.cloud.handlePayosWebhook(
        { code: '00', desc: 'success', success: true, data, signature: payosSign(data, key) }, key);
      if (res.result !== 'VERIFIED') throw new Error(`verifiedIntent: webhook ${res.result}`);
      pos.recordIntent(ctx.cloud.getIntent(intent.id));
      return ctx.cloud.getIntent(intent.id);
    }
    case 'payosWebhook': {
      const data = a.data;
      const key = a.checksumKey ?? PAYOS_KEY;
      const signKey = a.signKey ?? key;
      const body = {
        code: a.code ?? '00', desc: a.desc ?? 'success', success: a.success ?? true,
        data, signature: payosSign(data, signKey),
      };
      return ctx.cloud.handlePayosWebhook(body, key);
    }
    case 'sql': {
      const db = pickDb(ctx, a?.db ?? step.on);
      const params = (a?.params ?? []).map((p) => resolveValue(ctx, p));
      const rows = all(db, a.sql, ...params);
      return a?.first ? rows[0] ?? null : rows;
    }
    case 'execSql': {
      const db = pickDb(ctx, a?.db ?? step.on);
      const params = (a?.params ?? []).map((p) => resolveValue(ctx, p));
      return { changes: run(db, a.sql, ...params).changes };
    }
    case 'execSqlBatch': {
      // Mỗi phần tử {sql, params?, expectError?}: phải NÉM lỗi khớp expectError (chuỗi con).
      const db = pickDb(ctx, a?.db ?? step.on);
      const results = (a.sqls ?? []).map((s, i) => {
        const params = (s.params ?? []).map((p) => resolveValue(ctx, p));
        try {
          run(db, s.sql, ...params);
          return { i, threw: false, error: null, expected: s.expectError ?? null };
        } catch (e) {
          const msg = String(e?.message ?? e);
          const wants = s.expectError === undefined ? [] : [s.expectError].flat();
          const ok = wants.length === 0 || wants.some((w) => msg.includes(w));
          return { i, threw: true, ok, error: msg, expected: s.expectError ?? null };
        }
      });
      const passed = results.filter((r) => r.threw && r.ok).length;
      return { total: results.length, passed, results };
    }
    case 'reopen': {
      const name = a?.pos ?? step.on ?? firstPosName(ctx);
      const spec = ctx.posSpec[name];
      if (!spec) throw new Error(`reopen: quầy không tồn tại ${name}`);
      ctx.pos[name].close();
      ctx.pos[name] = new PosStore({
        path: posPath(ctx, spec), storeId: 'store-1', deviceId: spec.deviceId,
        devicePrefix: spec.prefix, clock: ctx.clock.now,
      });
      return { reopened: name, deviceId: spec.deviceId };
    }
    case 'markAcked': {
      pickPos(ctx, a?.pos ?? step.on).markAcked(a?.throughSeq ?? 0);
      return null;
    }
    case 'moneyFuzz': {
      // Sao chép đúng vòng lặp LCG của test/return-shift.test.ts (seed 42, 2000 vòng).
      const seed0 = a?.seed ?? 42;
      const rounds = a?.rounds ?? 2000;
      let seed = seed0;
      const rnd = (n) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed % n;
      };
      for (let k = 0; k < rounds; k++) {
        const weights = Array.from({ length: 1 + rnd(8) }, () => 1 + rnd(500_000));
        const sum = weights.reduce((x, y) => x + y, 0);
        const amount = rnd(sum + 1);
        const parts = allocateProportional(amount, weights);
        if (parts.reduce((x, y) => x + y, 0) !== amount) throw new Error(`moneyFuzz: phân bổ lệch ở vòng ${k}`);
        parts.forEach((p, i) => {
          if (!(p >= 0 && p <= weights[i])) throw new Error(`moneyFuzz: phần vượt ở vòng ${k}`);
        });
        const sold = (1 + rnd(20)) * 1000;
        const net = rnd(2_000_000);
        let returned = 0, refunded = 0;
        while (returned < sold) {
          const q = Math.min(sold - returned, (1 + rnd(5)) * 250);
          refunded += refundForReturn({
            netAmount: net, soldQtyMilli: sold, alreadyReturnedQtyMilli: returned,
            alreadyRefunded: refunded, qtyMilli: q,
          });
          returned += q;
          if (refunded > net) throw new Error(`moneyFuzz: hoàn vượt ở vòng ${k}`);
        }
        if (refunded !== net) throw new Error(`moneyFuzz: tổng hoàn ${refunded} ≠ ${net} ở vòng ${k}`);
      }
      return { rounds, seed: seed0, ok: true };
    }
    case 'tamperAudit': {
      // Mô phỏng sửa lén nhật kiểm toán: vô hiệu trigger rồi UPDATE một dòng.
      const pos = pickPos(ctx, a?.pos ?? step.on);
      pos.db.exec('DROP TRIGGER trg_audit_no_update');
      pos.db.exec(`UPDATE audit_log SET details = '${a.details ?? '{"total":1}'}' WHERE seq = ${Number(a.seq ?? 2)}`);
      return verifyAuditChain(pos.db);
    }
    default:
      throw new Error(`harness op không biết: ${step.op}`);
  }
}

function pickDb(ctx, sel) {
  if (!sel || sel === 'cloud') return ctx.cloud.db;
  if (sel === 'pos') return pickPos(ctx, firstPosName(ctx)).db;
  // "pos:<name>" hoặc tên quầy
  const name = sel.startsWith('pos:') ? sel.slice(4) : sel;
  const pos = ctx.pos[name];
  if (!pos) throw new Error(`db pos không tồn tại: ${sel}`);
  return pos.db;
}

function payosData(orderCode, amount, reference) {
  return {
    orderCode, amount, description: `TT ${orderCode}`, accountNumber: '0123456789',
    reference: reference ?? `FT${orderCode}`, transactionDateTime: '2026-11-10 09:15:00',
    currency: 'VND', paymentLinkId: 'pl_1', code: '00', desc: 'Thành công',
    counterAccountBankId: '', counterAccountBankName: '', counterAccountName: '',
    counterAccountNumber: '', virtualAccountName: '', virtualAccountNumber: '',
  };
}

/** Chạy một step hoàn chỉnh (setup/when/after): resolve args, gọi op, ghi "as", kiểm expectError. */
export function runStep(ctx, step) {
  return finishStep(ctx, step, runOp(ctx, step));
}

function finishStep(ctx, step, res) {
  if (step.expectError !== undefined) {
    if (res.ok) throw new Error(`bước "${step.op}" lẽ ra phải lỗi ${step.expectError} nhưng thành công`);
    if (!errorMatches(res.error, step.expectError)) {
      throw new Error(`bước "${step.op}" lỗi "${res.error.message}" không khớp expectError "${step.expectError}"`);
    }
    return res;
  }
  if (step.as !== undefined) {
    if (!res.ok) throw new Error(`bước "${step.op}" lỗi khi đang cần bắt giá trị: ${res.error.message}`);
    ctx.captures[step.as] = res.value;
  }
  return res;
}

export function errorMatches(error, code) {
  if (!error) return false;
  if (error.code && error.code === code) return true;
  return String(error.message ?? '').includes(code);
}

// --------------------------------------------------------------- matching

/** So khớp sâu expected (đã resolve) với actual; trả danh sách lệch để báo lỗi. */
export function matchExpected(actual, expected, path = '$', diffs = []) {
  if (expected === '$uuid') {
    if (!(typeof actual === 'string' && UUID_RE.test(actual))) diffs.push(`${path}: mong UUID, được ${JSON.stringify(actual)}`);
    return diffs;
  }
  if (expected === '$any' || expected === '$exists') {
    if (actual === undefined || actual === null) diffs.push(`${path}: mong giá trị khác null`);
    return diffs;
  }
  if (expected === '$null') {
    if (actual !== null) diffs.push(`${path}: mong null, được ${JSON.stringify(actual)}`);
    return diffs;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      diffs.push(`${path}: mong array, được ${JSON.stringify(actual)}`);
      return diffs;
    }
    if (actual.length !== expected.length) {
      diffs.push(`${path}: độ dài ${actual.length} ≠ ${expected.length}`);
      return diffs;
    }
    expected.forEach((e, i) => matchExpected(actual[i], e, `${path}[${i}]`, diffs));
    return diffs;
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
      diffs.push(`${path}: mong object, được ${JSON.stringify(actual)}`);
      return diffs;
    }
    for (const [k, e] of Object.entries(expected)) {
      matchExpected(actual[k], e, `${path}.${k}`, diffs);
    }
    return diffs;
  }
  if (!Object.is(actual, expected)) {
    diffs.push(`${path}: mong ${JSON.stringify(expected)}, được ${JSON.stringify(actual)}`);
  }
  return diffs;
}

// ----------------------------------------------------------------- checks

/**
 * Đánh giá một check trong then.checks -> giá trị thực tế (để so với check.expect).
 * check.expect được resolveExpected trước khi matchExpected.
 */
export function evalCheck(ctx, check) {
  // "value" cần giữ nguyên chuỗi "$x.y" để resolvePath — không resolve sớm.
  if (check.op === 'value') return resolvePath(ctx, check.ref);
  const c = { ...check };
  delete c.op;
  delete c.expect;
  const params = resolveValue(ctx, c);
  switch (check.op) {
    case 'posStock': {
      const pos = pickPos(ctx, params.pos ?? params.on);
      return pos.stockOf(params.productId ?? params.product);
    }
    case 'cloudStock':
      return ctx.cloud.stockOf(params.productId ?? params.product);
    case 'count': {
      const db = pickDb(ctx, params.db ?? 'pos');
      const table = String(params.table ?? '');
      if (!/^[a-z_][a-z0-9_]*$/i.test(table)) throw new Error(`count: tên bảng lạ ${table}`);
      const where = params.where ?? {};
      const cols = Object.keys(where);
      const sql = `SELECT COUNT(*) AS n FROM ${table}${cols.length ? ` WHERE ${cols.map((k) => `${k} = ?`).join(' AND ')}` : ''}`;
      const vals = cols.map((k) => where[k]);
      return one(db, sql, ...vals).n;
    }
    case 'pendingEvents':
      return pickPos(ctx, params.pos ?? params.on).pendingEvents().length;
    case 'anomalies': {
      let rows = ctx.cloud.anomalies(params.kind);
      if (params.severity) rows = rows.filter((r) => r.severity === params.severity);
      if (params.where) {
        rows = rows.filter((r) => Object.entries(params.where).every(([k, v]) => r[k] === v));
      }
      return rows.length;
    }
    case 'summary':
      return ctx.cloud.salesSummary(params.range);
    case 'auditChain': {
      const pos = pickPos(ctx, params.pos ?? params.on);
      return verifyAuditChain(pos.db);
    }
    case 'integrity': {
      const db = pickDb(ctx, params.db ?? 'pos');
      return one(db, 'PRAGMA integrity_check').integrity_check;
    }
    case 'outboxSeq': {
      const pos = pickPos(ctx, params.pos ?? params.on);
      const s = one(pos.db, 'SELECT COUNT(*) AS n, MIN(device_seq) AS lo, MAX(device_seq) AS hi FROM outbox');
      return s.n > 0 && s.hi - s.lo + 1 === s.n;
    }
    case 'expectedCash': {
      const pos = pickPos(ctx, params.pos ?? params.on);
      return pos.expectedCash(params.shiftId ?? params.shift);
    }
    case 'reconcile':
      return ctx.cloud.reconcilePayments();
    case 'stocksEqual': {
      const pos = pickPos(ctx, params.pos ?? params.on);
      return Object.values(ctx.products).every((pid) => pos.stockOf(pid) === ctx.cloud.stockOf(pid).qtyMilli);
    }
    case 'reportConsistent': {
      const local = (name) => {
        const pos = pickPos(ctx, name);
        const sales = one(pos.db, `SELECT COALESCE(SUM(total),0) AS v FROM orders WHERE status='completed'`).v;
        const refunds = one(pos.db, `SELECT COALESCE(SUM(refund_total),0) AS v FROM returns`).v;
        return sales - refunds;
      };
      return local(params.posA) + local(params.posB) === ctx.cloud.salesSummary().netRevenue;
    }
    case 'posOpenError': {
      const name = params.pos ?? params.on;
      const spec = ctx.posSpec[name];
      if (!spec) throw new Error(`posOpenError: quầy không tồn tại ${name}`);
      try {
        const p = new PosStore({
          path: posPath(ctx, spec), storeId: 'store-1', deviceId: params.deviceId,
          devicePrefix: params.prefix ?? spec.prefix, clock: ctx.clock.now,
        });
        p.close();
        return null;
      } catch (e) {
        return e?.code ?? e?.message ?? String(e);
      }
    }
    case 'sql': {
      const db = pickDb(ctx, params.db ?? 'pos');
      const sqlParams = (params.params ?? []).map((p) => resolveValue(ctx, p));
      const rows = all(db, params.sql, ...sqlParams);
      if (params.first) return rows[0] ?? null;
      if (params.scalar) return rows.length ? (Object.values(rows[0])[0] ?? null) : null;
      if (params.expectIsCount) return rows.length;
      return rows;
    }
    case 'ledgerSum':
      assertStockLedgerSum(ctx.cloud);
      return true;
    default:
      throw new Error(`check không biết: ${check.op}`);
  }
}

/** Chạy toàn bộ then.checks; trả danh sách lỗi (rỗng = đạt). */
export function runChecks(ctx, checks) {
  const diffs = [];
  for (const check of checks ?? []) {
    const { expect, ...rest } = check;
    let actual;
    try {
      actual = evalCheck(ctx, rest);
    } catch (e) {
      diffs.push(`check ${check.op}: lỗi đánh giá — ${e?.message ?? e}`);
      continue;
    }
    const expected = resolveExpected(ctx, expect);
    // sql check: expect number -> so với cột đầu của dòng đầu; object -> subset dòng đầu; array -> khớp từng dòng.
    matchExpected(actual, expected, `check(${check.op})`, diffs);
  }
  return diffs;
}

/** So then với kết quả when. Trả {ok, diffs[]}. */
export function matchThen(ctx, whenRes, then) {
  const diffs = [];
  const wantOk = then.ok !== false;
  if (wantOk !== whenRes.ok) {
    diffs.push(`ok: mong ${wantOk}, được ${whenRes.ok}${whenRes.error ? ` (${whenRes.error.code ?? ''} ${whenRes.error.message})` : ''}`);
    return { ok: false, diffs };
  }
  if (!whenRes.ok) {
    if (then.code && !errorMatches(whenRes.error, then.code)) {
      diffs.push(`code: mong ${then.code}, được ${whenRes.error.code ?? whenRes.error.message}`);
    }
  } else if (then.result !== undefined) {
    const expected = resolveExpected(ctx, then.result);
    matchExpected(whenRes.value, expected, 'result', diffs);
  }
  if (then.checks) {
    diffs.push(...runChecks(ctx, then.checks));
  }
  return { ok: diffs.length === 0, diffs };
}

/** Chạy then.after (các bước quan sát sau when, vd sync rồi mới kiểm bất thường). */
export function runAfter(ctx, then) {
  for (const s of then?.after ?? []) {
    const res = runStep(ctx, s);
    if (!res.ok && s.expectError === undefined) {
      throw new Error(`then.after bước "${s.op}" lỗi: ${res.error.message}`);
    }
  }
}

// --------------------------------------------------- capture cho export

const UUID_GLOBAL = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Chuẩn hóa giá trị bắt được thành dạng ghi vào fixture (UUID -> "$uuid"). */
export function sanitizeForFixture(v) {
  if (typeof v === 'string') {
    if (UUID_RE.test(v)) return '$uuid';
    return v;
  }
  if (Array.isArray(v)) return v.map(sanitizeForFixture);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sanitizeForFixture(x)]));
  }
  return v;
}

/**
 * Chạy một ca qua engine và SINH `then` từ kết quả thật (chế độ verified_by="impl"):
 * ok/code/result bắt từ when; mỗi check trong case.checksCapture được đánh giá -> expect.
 */
export function captureThen(ctx, whenRes, checkSpecs = []) {
  const then = { ok: whenRes.ok };
  if (!whenRes.ok) {
    then.code = whenRes.error?.code ?? whenRes.error?.message;
  } else {
    then.result = sanitizeForFixture(whenRes.value);
  }
  if (checkSpecs.length) {
    then.checks = checkSpecs.map((c) => {
      const { expect, ...rest } = c;
      void expect;
      const actual = evalCheck(ctx, rest);
      return { ...rest, expect: sanitizeForFixture(actual) };
    });
  }
  return then;
}
