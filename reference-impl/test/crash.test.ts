import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld, checkWorldsLedgerSum } from './helpers.ts';
import { PosStore } from '../src/pos.ts';
import { one, all } from '../src/db.ts';
import { verifyAuditChain } from '../src/audit.ts';

afterEach(checkWorldsLedgerSum);

const CHILD = fileURLToPath(new URL('./fixtures/crash-child.ts', import.meta.url));
const ROUNDS = Number(process.env.CRASH_ROUNDS ?? 8);
/** Trần chờ ACK đầu tiên: quá hạn nghĩa là máy không chạy nổi một đơn (lỗi môi trường, không phải test chập chờn). */
const FIRST_ACK_TIMEOUT_MS = 30_000;

interface RoundResult {
  acks: string[];
  sawFirstAck: boolean;
}

/**
 * Chạy tiến trình con bán liên tục rồi SIGKILL.
 * Mốc bắt đầu đếm giờ kill là ACK đầu tiên (con đã bán >= 1 đơn, tức đã fsync xong),
 * nên cửa sổ kill không phụ thuộc thời gian khởi động Node/SQLite của từng máy.
 * Độ trễ kill sau ACK đầu vẫn ngẫu nhiên để rơi vào nhiều điểm khác nhau giữa vòng bán.
 */
function runAndKill(dbPath: string, cashierId: string, productId: string): Promise<RoundResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CHILD, dbPath, cashierId, productId], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    let sawFirstAck = false;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = () => {
      if (killTimer) clearTimeout(killTimer);
      clearTimeout(firstAckTimer);
      // Chỉ tính dòng ACK đã kết thúc bằng \n — dòng cuối có thể cụt nếu tiến trình chết giữa lúc ghi
      const complete = out.endsWith('\n') ? out : out.slice(0, out.lastIndexOf('\n') + 1);
      const acks = complete.split('\n').filter((l) => l.startsWith('ACK ')).map((l) => l.slice(4).trim());
      resolve({ acks, sawFirstAck });
    };
    child.stdout.on('data', (d) => {
      out += d;
      if (!sawFirstAck && /^ACK /m.test(out)) {
        sawFirstAck = true;
        killTimer = setTimeout(() => child.kill('SIGKILL'), 150 + Math.floor(Math.random() * 600));
      }
    });
    const firstAckTimer = setTimeout(() => child.kill('SIGKILL'), FIRST_ACK_TIMEOUT_MS);
    child.on('close', finish);
    child.on('error', finish);
  });
}

test(`giết tiến trình (SIGKILL) giữa lúc bán ${ROUNDS} lần: 0 đơn đã báo thành công bị mất, không có đơn dở dang`, async () => {
  const w = makeWorld();
  w.cloud.registerDevice('dev-crash', 'store-1');
  const dbPath = join(w.dir, 'crash.db');
  const seedPos = new PosStore({ path: dbPath, storeId: 'store-1', deviceId: 'dev-crash', devicePrefix: 'QC' });
  const { syncOnce } = await import('../src/sync.ts');
  syncOnce(seedPos, w.cloud);
  seedPos.openShift({ cashierId: w.users.cashier, openingCash: 0 });
  seedPos.close();

  const acked: string[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const { acks, sawFirstAck } = await runAndKill(dbPath, w.users.cashier, w.products.milk);
    assert.ok(sawFirstAck, `vòng ${round + 1}/${ROUNDS}: tiến trình con không bán được đơn nào trong ${FIRST_ACK_TIMEOUT_MS}ms`);
    acked.push(...acks);

    const pos = new PosStore({ path: dbPath, storeId: 'store-1', deviceId: 'dev-crash', devicePrefix: 'QC' });
    assert.equal(one(pos.db, 'PRAGMA integrity_check')!.integrity_check, 'ok');
    // 1) Mọi đơn đã báo ACK đều còn
    const docs = new Set(all(pos.db, 'SELECT doc_no FROM orders').map((r) => r.doc_no as string));
    for (const d of acked) assert.ok(docs.has(d), `mất đơn đã báo thành công: ${d}`);
    // 2) Không có đơn dở dang: mỗi đơn đủ dòng, đủ tiền, đủ sổ kho, đủ sự kiện đồng bộ
    const broken = one(pos.db, `
      SELECT COUNT(*) AS n FROM orders o
      WHERE NOT EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id)
         OR o.total <> (SELECT COALESCE(SUM(amount), 0) FROM payments p WHERE p.order_id = o.id)
         OR NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.ref_id = o.id)
         OR NOT EXISTS (SELECT 1 FROM outbox e WHERE e.aggregate_id = o.id AND e.event_type = 'order.completed')`)!.n;
    assert.equal(broken, 0);
    // 3) Sổ kho khớp dòng đơn; outbox liên tục không nhảy cóc
    const sold = one(pos.db, 'SELECT COALESCE(SUM(qty_milli), 0) AS q FROM order_lines')!.q as number;
    const moved = one(pos.db, `SELECT COALESCE(SUM(qty_delta_milli), 0) AS q FROM stock_movements WHERE kind = 'sale'`)!.q as number;
    // 0 - sold thay vì -sold: khi sold = 0 thì -sold là -0, còn moved là +0, mà strictEqual phân biệt -0 và +0
    assert.equal(moved, 0 - sold);
    const seq = one(pos.db, 'SELECT COUNT(*) AS n, MIN(device_seq) AS lo, MAX(device_seq) AS hi FROM outbox')!;
    assert.equal(seq.hi - seq.lo + 1, seq.n);
    assert.ok(verifyAuditChain(pos.db).ok);
    pos.close();
  }
  assert.ok(acked.length > 0, 'tiến trình con chưa kịp bán đơn nào — tăng thời gian chờ');

  // 4) Đồng bộ sau sự cố: đám mây nhận đủ, không trùng
  const pos = new PosStore({ path: dbPath, storeId: 'store-1', deviceId: 'dev-crash', devicePrefix: 'QC' });
  syncOnce(pos, w.cloud);
  const nLocal = one(pos.db, 'SELECT COUNT(*) AS n FROM orders')!.n;
  assert.equal(one(w.cloud.db, 'SELECT COUNT(*) AS n FROM orders')!.n, nLocal);
  assert.equal(w.cloud.stockOf(w.products.milk).qtyMilli, pos.stockOf(w.products.milk));
  console.log(`   → ${ROUNDS} lần giết tiến trình, ${acked.length} đơn đã ACK, ${nLocal} đơn trong CSDL, 0 mất`);
});
