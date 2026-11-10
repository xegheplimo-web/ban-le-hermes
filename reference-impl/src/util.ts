import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/** Lỗi nghiệp vụ có mã ổn định để giao diện và test bắt theo mã, không theo câu chữ. */
export class AppError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

/** UUIDv7: 48 bit thời gian (ms) + ngẫu nhiên. Sinh tại máy, không cần mạng, sắp xếp theo thời gian. */
export function uuidv7(nowMs: number = Date.now()): string {
  const b = randomBytes(16);
  let ts = BigInt(nowMs);
  for (let i = 5; i >= 0; i--) {
    b[i] = Number(ts & 0xffn);
    ts >>= 8n;
  }
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

/** JSON có thứ tự khóa cố định, để băm nội dung lệnh (chống trùng) và nhật ký. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

/** Ngày theo giờ Việt Nam (UTC+7, không có giờ mùa hè) dạng yymmdd cho số chứng từ. */
export function vnDayKey(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
  const yy = String(d.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
}

/**
 * Mã vạch chấp nhận khi thêm nhanh: GTIN-13 (đúng 13 số, số kiểm tra mod-10)
 * hoặc mã nội bộ tự in tem bắt đầu bằng '2' (hàng cân, tem giá — không có số kiểm tra).
 */
export function isValidGtin(code: string): boolean {
  if (!/^\d+$/.test(code)) return false;
  if (code.startsWith('2')) return code.length >= 2 && code.length <= 13;
  if (code.length !== 13) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

export function hashPin(pin: string): string {
  if (!/^\d{4,6}$/.test(pin)) throw new AppError('INVALID_PIN', 'PIN phải gồm 4–6 chữ số');
  const salt = randomBytes(16);
  const hash = scryptSync(pin, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPinHash(pin: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [algo, saltHex, hashHex] = stored.split('$');
  if (algo !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(pin, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(expected, actual);
}

/** Nhân rồi chia nguyên, làm tròn nửa lên. Dùng BigInt để không tràn khi tiền × số lượng lớn. */
export function mulDivRound(a: number, b: number, c: number): number {
  if (c === 0) throw new AppError('DIV_ZERO', 'chia cho 0');
  const A = BigInt(a), B = BigInt(b), C = BigInt(c);
  const num = A * B;
  const neg = (num < 0n) !== (C < 0n);
  const absNum = num < 0n ? -num : num;
  const absC = C < 0n ? -C : C;
  const q = (absNum * 2n + absC) / (2n * absC);
  return Number(neg ? -q : q);
}

export function mulDivFloor(a: number, b: number, c: number): number {
  const A = BigInt(a), B = BigInt(b), C = BigInt(c);
  return Number((A * B) / C);
}
