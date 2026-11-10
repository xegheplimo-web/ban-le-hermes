import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CloudSim } from '../src/cloud.ts';
import { PosStore, type SaleCommand } from '../src/pos.ts';
import { syncOnce } from '../src/sync.ts';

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
  return { dir, cloud, clock, users, products, newPos };
}

export function txn(): string {
  return randomUUID();
}

export function cashSale(cashierId: string, lines: SaleCommand['lines'], total: number, tendered = total): SaleCommand {
  return { clientTxnId: txn(), cashierId, lines, payments: [{ method: 'cash', amount: total, tendered }] };
}

export { syncOnce };
