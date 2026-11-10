import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { CloudSim } from '../src/cloud.ts';
import { PosStore, type SaleCommand } from '../src/pos.ts';
import { syncOnce } from '../src/sync.ts';
import { one, all } from '../src/db.ts';

/** Đồng hồ điều khiển được để test thứ tự thời gian (kiểm kê, khóa PIN). */
export function makeClock(startIso = '2026-11-10T02:00:00.000Z') {
  let t = Date.parse(startIso);
  return {
    now: () => new Date(t),
    advance: (ms: number) => {
      t += ms;
    },
  };
}

export interface World {
  dir: string;
  cloud: CloudSim;
  clock: ReturnType<typeof makeClock>;
  users: { owner: string; manager: string; cashier: string; cashier2: string; stockkeeper: string };
  products: { milk: string; bread: string; rice: string; bag: string };
  newPos: (deviceId: string, prefix: string) => PosStore;
}

export const PINS = { owner: '1111', manager: '2222', cashier: '3333', cashier2: '3334', stockkeeper: '4444' };

const worlds: World[] = [];

/**
 * Bất biến sổ: tồn trong `stock` phải bằng đúng tổng các dòng `ledger`
 * (cả số lượng lẫn giá trị tồn) — mọi thay đổi tồn chỉ được đi qua sổ.
 */
export function assertStockLedgerSum(cloud: CloudSim): void {
  const pids = all(cloud.db, 'SELECT product_id FROM stock UNION SELECT product_id FROM ledger') as { product_id: string }[];
  for (const { product_id: pid } of pids) {
    const s = one(cloud.db, 'SELECT qty_milli, inventory_value FROM stock WHERE product_id = ?', pid)
      ?? { qty_milli: 0, inventory_value: 0 };
    const l = one(cloud.db,
      'SELECT COALESCE(SUM(qty_delta_milli), 0) AS q, COALESCE(SUM(value_delta), 0) AS v FROM ledger WHERE product_id = ?', pid)!;
    assert.equal(s.qty_milli, l.q as number, `qty ${pid}: stock=${s.qty_milli} nhưng Σledger=${l.q}`);
    assert.equal(s.inventory_value, l.v as number, `value ${pid}: stock=${s.inventory_value} nhưng Σledger=${l.v}`);
  }
}

/** Dùng với `afterEach`: mọi world đã dựng trong test vừa chạy đều phải thỏa bất biến sổ. */
export function checkWorldsLedgerSum(): void {
  for (const w of worlds.splice(0)) assertStockLedgerSum(w.cloud);
}

/** Dựng đám mây có dữ liệu mẫu: 5 người dùng, 4 mặt hàng (1 hàng cân, 1 hàng không quản lý tồn). */
export function makeWorld(): World {
  const dir = mkdtempSync(join(tmpdir(), 'ban-le-test-'));
  const clock = makeClock();
  const cloud = new CloudSim(':memory:', clock.now);
  const users = {
    owner: cloud.createUser({ name: 'Chị Lan (chủ)', role: 'owner', pin: PINS.owner }),
    manager: cloud.createUser({ name: 'Anh Tú (quản lý)', role: 'manager', pin: PINS.manager }),
    cashier: cloud.createUser({ name: 'Hà (thu ngân)', role: 'cashier', pin: PINS.cashier }),
    cashier2: cloud.createUser({ name: 'Minh (thu ngân)', role: 'cashier', pin: PINS.cashier2 }),
    stockkeeper: cloud.createUser({ name: 'Bình (thủ kho)', role: 'stockkeeper', pin: PINS.stockkeeper }),
  };
  const products = {
    milk: cloud.createProduct({ sku: 'SUA-1L', name: 'Sữa tươi 1L', sellPrice: 32_000, barcodes: [{ code: '8930000000011' }, { code: '8930000000028', qtyMilli: 12_000 }] }),
    bread: cloud.createProduct({ sku: 'BMI-01', name: 'Bánh mì gối', sellPrice: 18_500, barcodes: [{ code: '8930000000035' }] }),
    rice: cloud.createProduct({ sku: 'GAO-ST25', name: 'Gạo ST25 (kg)', unit: 'kg', sellPrice: 36_000, isWeighed: true, barcodes: [{ code: '2000001' }] }),
    bag: cloud.createProduct({ sku: 'TUI', name: 'Túi nilon', sellPrice: 1_000, trackStock: false }),
  };
  cloud.setOpeningStock(products.milk, 20_000, 25_000);
  cloud.setOpeningStock(products.bread, 10_000, 12_000);
  cloud.setOpeningStock(products.rice, 50_000, 28_000);
  const newPos = (deviceId: string, prefix: string) => {
    cloud.registerDevice(deviceId, 'store-1');
    const pos = new PosStore({ path: join(dir, `${deviceId}.db`), storeId: 'store-1', deviceId, devicePrefix: prefix, clock: clock.now });
    syncOnce(pos, cloud);
    return pos;
  };
  const world: World = { dir, cloud, clock, users, products, newPos };
  worlds.push(world);
  return world;
}

export function txn(): string {
  return randomUUID();
}

export function cashSale(cashierId: string, lines: SaleCommand['lines'], total: number, tendered = total): SaleCommand {
  return { clientTxnId: txn(), cashierId, lines, payments: [{ method: 'cash', amount: total, tendered }] };
}

export { syncOnce };
