import type { PosStore, PullResponse } from './pos.ts';
import type { CloudSim, PushResult } from './cloud.ts';

/**
 * Một vòng đồng bộ: ĐẨY rồi mới KÉO.
 *   - Đẩy: gửi lần lượt theo device_seq; đám mây trả về đã áp dụng tới seq nào.
 *   - Kéo: lấy hết các trang thay đổi rồi áp dụng MỘT lần (một giao dịch).
 * Bất kỳ bước nào đứt mạng giữa chừng đều an toàn: sự kiện vẫn nằm trong outbox,
 * gửi lại thì đám mây nhận diện trùng bằng event_id.
 * Trong ứng dụng thật, hàm này chạy nền mỗi 5–15 giây khi có mạng và ngay sau mỗi đơn.
 */
export function syncOnce(pos: PosStore, cloud: CloudSim, opts: { batch?: number; pageSize?: number; dropAck?: boolean } = {}): { push: PushResult | null; pulled: number } {
  const batch = opts.batch ?? 200;
  let lastPush: PushResult | null = null;
  for (;;) {
    const events = pos.pendingEvents(batch);
    if (!events.length) break;
    const res = cloud.push(pos.deviceId, events);
    lastPush = res;
    if (!opts.dropAck) pos.markAcked(res.appliedThroughSeq);
    const progressed = res.results.some((r) => r.status === 'applied' || r.status === 'duplicate');
    const rejected = res.results.find((r) => r.status === 'rejected');
    if (rejected || !progressed || opts.dropAck) break;
  }

  // Kéo toàn bộ trang rồi áp dụng một lần
  let cursor = pos.pullCursor();
  const merged: PullResponse = { changes: [], nextCursor: cursor, hasMore: false, deviceAppliedSeq: 0 };
  for (;;) {
    const page = cloud.pull(pos.deviceId, cursor, opts.pageSize ?? 500);
    merged.changes.push(...page.changes);
    merged.nextCursor = page.nextCursor;
    merged.deviceAppliedSeq = page.deviceAppliedSeq;
    cursor = page.nextCursor;
    if (!page.hasMore) break;
  }
  pos.applyPull(merged);
  return { push: lastPush, pulled: merged.changes.length };
}
