import { readFileSync } from 'node:fs';
import { AppError } from './util.ts';

/**
 * Ma trận quyền nạp thẳng từ specs/permissions/permissions.csv (một nguồn duy nhất).
 * Y = được làm; P = được làm khi quản lý/chủ nhập PIN duyệt tại chỗ; N = không.
 */
export type Role = 'owner' | 'manager' | 'cashier' | 'stockkeeper' | 'accountant';
export type Grant = 'Y' | 'P' | 'N';

const CSV = new URL('../../specs/permissions/permissions.csv', import.meta.url);
const ROLES: Role[] = ['owner', 'manager', 'cashier', 'stockkeeper', 'accountant'];

function load(): Map<string, Record<Role, Grant>> {
  const lines = readFileSync(CSV, 'utf8').trim().split(/\r?\n/);
  const header = lines[0].split(',');
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  const m = new Map<string, Record<Role, Grant>>();
  for (const line of lines.slice(1)) {
    const cols = line.split(',');
    const rec = {} as Record<Role, Grant>;
    for (const r of ROLES) {
      const g = cols[idx[r]] as Grant;
      if (!['Y', 'P', 'N'].includes(g)) throw new Error(`permissions.csv: giá trị lạ ${g} ở ${cols[0]}`);
      rec[r] = g;
    }
    m.set(cols[0], rec);
  }
  return m;
}

export const PERMISSIONS = load();

export function grantOf(role: Role, permission: string): Grant {
  const rec = PERMISSIONS.get(permission);
  if (!rec) throw new AppError('UNKNOWN_PERMISSION', permission);
  return rec[role];
}
