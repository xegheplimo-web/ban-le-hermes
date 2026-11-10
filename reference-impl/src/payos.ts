import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Xác minh chữ ký webhook payOS (luồng payment-requests), theo tài liệu
 * https://payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature/ :
 *   - chỉ ký nội dung object `data`
 *   - sắp xếp khóa theo alphabet, nối "key=value" bằng "&"
 *   - null/undefined/"null"/"undefined" => chuỗi rỗng
 *   - mảng: sắp khóa từng phần tử rồi JSON.stringify
 *   - HMAC-SHA256 với checksum key, so với `signature` (hex)
 * Luồng chi hộ (payouts) dùng cách ký KHÁC — không dùng hàm này cho payouts.
 * Khi tích hợp thật: đối chiếu lại tài liệu payOS phiên bản hiện hành.
 */
function sortKeys(o: unknown): unknown {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return o;
  return Object.fromEntries(Object.keys(o as object).sort().map((k) => [k, (o as Record<string, unknown>)[k]]));
}

export function payosSignatureString(data: Record<string, unknown>): string {
  return Object.keys(data)
    .sort()
    .map((k) => {
      let v: unknown = data[k];
      if (v === null || v === undefined || v === 'null' || v === 'undefined') v = '';
      else if (Array.isArray(v)) v = JSON.stringify(v.map(sortKeys));
      else if (typeof v === 'object') v = JSON.stringify(sortKeys(v));
      return `${k}=${v}`;
    })
    .join('&');
}

export function payosSign(data: Record<string, unknown>, checksumKey: string): string {
  return createHmac('sha256', checksumKey).update(payosSignatureString(data)).digest('hex');
}

export function verifyPayosWebhook(body: { data?: Record<string, unknown>; signature?: string }, checksumKey: string): boolean {
  if (!body?.data || typeof body.signature !== 'string' || !/^[0-9a-f]{64}$/i.test(body.signature)) return false;
  const expected = Buffer.from(payosSign(body.data, checksumKey), 'hex');
  const got = Buffer.from(body.signature, 'hex');
  return expected.length === got.length && timingSafeEqual(expected, got);
}
