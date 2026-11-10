/**
 * Tiến trình con cho test "giết tiến trình giữa lúc bán".
 * Bán liên tục; SAU KHI commitSale trả về (= đã fsync), in "ACK <doc_no>" ra stdout.
 * Tiến trình cha giết bằng SIGKILL ở thời điểm ngẫu nhiên rồi kiểm tra mọi ACK đều còn trong CSDL.
 * Lưu ý: trên Linux, ghi stdout vào pipe là đồng bộ, nên dòng ACK đã in nghĩa là đã ra khỏi tiến trình.
 */
import { randomUUID } from 'node:crypto';
import { PosStore } from '../../src/pos.ts';

const [dbPath, cashierId, productId] = process.argv.slice(2);
const pos = new PosStore({ path: dbPath, storeId: 'store-1', deviceId: 'dev-crash', devicePrefix: 'QC' });
for (let i = 0; ; i++) {
  const qty = 1_000 * (1 + (i % 3));
  const r = pos.commitSale({
    clientTxnId: randomUUID(),
    cashierId,
    lines: [{ productId, qtyMilli: qty }],
    payments: [{ method: 'cash', amount: 32 * qty, tendered: 32 * qty }],
  });
  process.stdout.write(`ACK ${r.docNo}\n`);
}
