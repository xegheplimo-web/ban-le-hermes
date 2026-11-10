import { AppError, mulDivFloor, mulDivRound } from './util.ts';

/** Thành tiền một dòng: đơn giá (đồng/đơn vị) × số lượng (phần nghìn), làm tròn nửa lên tới đồng. */
export function lineGross(unitPrice: number, qtyMilli: number): number {
  return mulDivRound(unitPrice, qtyMilli, 1000);
}

/**
 * Chia một khoản (vd. giảm giá cả đơn) cho các dòng theo tỷ lệ, bằng phương pháp phần dư lớn nhất.
 * Tổng kết quả luôn bằng đúng `amount` — không lệch 1 đồng nào.
 */
export function allocateProportional(amount: number, weights: number[]): number[] {
  if (amount < 0) throw new AppError('INVALID_AMOUNT', 'khoản phân bổ âm');
  if (amount === 0) return weights.map(() => 0);
  const sumW = weights.reduce((a, b) => a + b, 0);
  if (sumW <= 0) throw new AppError('INVALID_AMOUNT', 'không có dòng nào để phân bổ');
  if (amount > sumW) throw new AppError('DISCOUNT_TOO_LARGE', 'giảm giá lớn hơn tiền hàng');
  const base = weights.map((w) => mulDivFloor(amount, w, sumW));
  const fracs = weights.map((w, i) => ({
    i,
    // phần dư = (amount*w) mod sumW, so sánh nguyên để không sai số
    rem: Number((BigInt(amount) * BigInt(w)) % BigInt(sumW)),
  }));
  let left = amount - base.reduce((a, b) => a + b, 0);
  fracs.sort((x, y) => y.rem - x.rem || x.i - y.i);
  for (let k = 0; left > 0; k++, left--) base[fracs[k % fracs.length].i] += 1;
  return base;
}

/**
 * Số tiền hoàn cho một lần trả một phần dòng hàng.
 * Các lần trả lẻ làm tròn xuống; lần trả hết phần còn lại nhận đúng phần dư,
 * nên tổng hoàn qua nhiều lần không bao giờ vượt và không bao giờ thiếu so với tiền khách đã trả.
 */
export function refundForReturn(args: {
  netAmount: number;
  soldQtyMilli: number;
  alreadyReturnedQtyMilli: number;
  alreadyRefunded: number;
  qtyMilli: number;
}): number {
  const { netAmount, soldQtyMilli, alreadyReturnedQtyMilli, alreadyRefunded, qtyMilli } = args;
  if (qtyMilli <= 0) throw new AppError('INVALID_QTY', 'số lượng trả phải dương');
  if (alreadyReturnedQtyMilli + qtyMilli > soldQtyMilli) {
    throw new AppError('RETURN_EXCEEDS_SOLD', 'trả nhiều hơn số đã bán');
  }
  if (alreadyReturnedQtyMilli + qtyMilli === soldQtyMilli) return netAmount - alreadyRefunded;
  return mulDivFloor(netAmount, qtyMilli, soldQtyMilli);
}

/** Định dạng tiền kiểu Việt Nam: 1250000 -> "1.250.000đ" */
export function formatVnd(n: number): string {
  const s = Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${n < 0 ? '-' : ''}${s}đ`;
}
