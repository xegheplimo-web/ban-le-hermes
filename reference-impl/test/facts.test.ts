import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDbWithSchema, all, type Db } from '../src/db.ts';
import { factCode, factCatalogGaps, publishFactCatalog, type FactResolution } from '../src/facts.ts';
import { factNumberBase, formatFactNumber, readFactNumber } from '../src/fact_numbers.ts';
import { bindFacts, checkGrounded, groundingContracts, requireFactCode } from '../src/grounding.ts';

const SCHEMA = readFileSync(new URL('../../specs/db/pos-sqlite.sql', import.meta.url), 'utf8');

function makeDb(): Db {
  return openDbWithSchema(':memory:', SCHEMA);
}

/** Danh mục mã chỉ tiêu — đồng bộ với mcp.grounding.contracts trong specs/mcp/hermes-tools.json */
const CATALOG = [
  { code: 'revenue', label: 'doanh thu', unit: 'đ' },
  { code: 'net_revenue', label: 'doanh thu thuần', unit: 'đ' },
  { code: 'refunds', label: 'tiền hoàn', unit: 'đ' },
  { code: 'gross_margin_pct', label: 'biên lãi gộp', unit: '%' },
  { code: 'orders', label: 'số đơn', unit: 'đơn' },
  { code: 'inventory_cost', label: 'giá trị tồn kho', unit: 'đ' },
];

function seededDb(): Db {
  const db = makeDb();
  const r = publishFactCatalog(db, CATALOG, CATALOG.map((c) => c.code));
  assert.equal(r.ok, true, JSON.stringify(r));
  return db;
}

/** Facts mô phỏng kết quả công cụ (get_sales_summary / get_stock) sau khi qua factCode. */
function sampleFacts(db: Db): FactResolution[] {
  return [
    factCode(db, { name: 'revenue', label: 'doanh thu', value: 89_100_000, unit: 'đ' }),
    factCode(db, { name: 'inventory_value', label: 'giá trị tồn kho', value: 17_000_000, unit: 'đ' }),
    factCode(db, { name: 'orders', label: 'số đơn', value: 1_832, unit: 'đơn' }),
    factCode(db, { name: 'gross_margin_pct', label: 'biên lãi gộp', value: 18.0, unit: '%' }),
  ];
}

test('factCode: nhãn -> mã qua fact_catalog; nhãn lạ hoặc không nhãn -> unverified', () => {
  const db = seededDb();
  const ok = factCode(db, { name: 'revenue', label: 'doanh thu', value: 89_100_000, unit: 'đ' });
  assert.equal(ok.status, 'verified');
  assert.equal(ok.code, 'revenue');
  assert.equal(ok.label, 'doanh thu');

  const strange = factCode(db, { name: 'x', label: 'chỉ tiêu không có trong danh mục', value: 1 });
  assert.equal(strange.status, 'unverified');
  assert.equal(strange.reason, 'label_not_in_catalog');

  const noLabel = factCode(db, { name: 'y', value: 2 });
  assert.equal(noLabel.status, 'unverified');
  assert.equal(noLabel.reason, 'no_label');
});

test('cổng xuất bản fact_catalog: thiếu mã hợp đồng => không ghi gì (miss = không xuất bản)', () => {
  const db = makeDb();
  const r = publishFactCatalog(db, [{ code: 'revenue', label: 'doanh thu', unit: 'đ' }], ['revenue', 'inventory_cost']);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ['inventory_cost']);
  const n = all(db, 'SELECT COUNT(*) AS n FROM fact_catalog')[0].n as number;
  assert.equal(n, 0, 'catalog không được ghi khi còn mã hợp đồng thiếu nhãn');

  const r2 = publishFactCatalog(db, CATALOG, CATALOG.map((c) => c.code));
  assert.equal(r2.ok, true);
  assert.deepEqual(factCatalogGaps(db, ['revenue', 'inventory_cost']), []);
});

test('requireFactCode: chỉ mã có trong mcp.grounding.contracts mới được dùng', () => {
  const contract = groundingContracts();
  assert.ok(contract.length > 0, 'spec phải khai báo grounding.contracts');
  assert.ok(requireFactCode('revenue', contract));
  assert.ok(requireFactCode('inventory_cost', contract));
  assert.equal(requireFactCode('doanh_thu_bia_dat', contract), false);
});

test('P1-5 — sai nhãn chỉ tiêu: đúng con số nhưng gõ tay vào mẫu => refused', () => {
  const db = seededDb();
  const facts = sampleFacts(db);
  const contract = groundingContracts();
  // 89.100.000đ là DOANH THU; mẫu gán nó cho "giá trị tồn kho" — đúng số, sai ý nghĩa
  const wrongLabel = bindFacts('Giá trị tồn kho là 89.100.000đ', facts, contract);
  assert.equal(wrongLabel.status, 'refused');
  assert.ok(wrongLabel.reasons.some((r) => r.startsWith('free_number')), JSON.stringify(wrongLabel));
  // chiều ngược lại cũng bị chặn
  const wrongLabel2 = bindFacts('Doanh thu là 17.000.000đ', facts, contract);
  assert.equal(wrongLabel2.status, 'refused');
});

test('P1-5/T06 — ô giữ chỗ điền cả nhãn lẫn giá trị (AC2 docs/14)', () => {
  const db = seededDb();
  const facts = [
    factCode(db, { name: 'revenue', label: 'doanh thu', value: 128_450_000, unit: 'đ' }),
    factCode(db, { name: 'refunds', label: 'tiền hoàn', value: 1_254_000, unit: 'đ' }),
  ];
  const r = bindFacts('Tháng 10: {{revenue}}, {{refunds}}.', facts, groundingContracts());
  assert.equal(r.status, 'grounded', JSON.stringify(r));
  if (r.status !== 'grounded') return;
  assert.equal(r.answer, 'Tháng 10: doanh thu 128.450.000đ, tiền hoàn 1.254.000đ.');
});

test('P1-5/T06 — văn xuôi gán nhầm nhãn chỉ tiêu => refused label_mismatch', () => {
  const db = seededDb();
  const facts = [
    factCode(db, { name: 'revenue', label: 'doanh thu', value: 128_450_000, unit: 'đ' }),
    factCode(db, { name: 'refunds', label: 'tiền hoàn', value: 1_254_000, unit: 'đ' }),
  ];
  // 1.254.000đ là TIỀN HOÀN; mẫu gán nó cho "Doanh thu" — đúng số, sai nhãn
  const r = bindFacts('Doanh thu {{refunds}}', facts, groundingContracts());
  assert.equal(r.status, 'refused', JSON.stringify(r));
  if (r.status !== 'refused') return;
  assert.ok(r.reasons.some((x) => x.startsWith('label_mismatch')), JSON.stringify(r.reasons));
});

test('số đúng + nhãn đúng qua mã => grounded, gateway điền số, checkGrounded qua', () => {
  const db = seededDb();
  const facts = sampleFacts(db);
  const contract = groundingContracts();
  const r = bindFacts(
    'Doanh thu {{revenue}}; giá trị tồn kho {{inventory_cost}}; {{orders}} đơn hoàn tất, biên lãi gộp {{gross_margin_pct}}',
    facts,
    contract,
  );
  assert.equal(r.status, 'grounded', JSON.stringify(r));
  if (r.status !== 'grounded') return;
  assert.match(r.answer, /89\.100\.000đ/);
  assert.match(r.answer, /17\.000\.000đ/);
  assert.match(r.answer, /1\.832 đơn/);
  assert.match(r.answer, /18%/);
  const chk = checkGrounded(r.answer, r.numbers);
  assert.ok(chk.ok, JSON.stringify(chk.ungrounded));
});

test('hợp đồng thiếu mã => refused', () => {
  const db = seededDb();
  const facts = sampleFacts(db);
  const onlyRevenue = groundingContracts().filter((c) => c.code === 'revenue');
  const r = bindFacts('Giá trị tồn kho {{inventory_cost}}', facts, onlyRevenue);
  assert.equal(r.status, 'refused');
  assert.ok(r.reasons.includes('contract_missing_code:inventory_cost'), JSON.stringify(r));
});

test('mẫu còn số tự do ngoài hợp đồng => refused', () => {
  const db = seededDb();
  const facts = sampleFacts(db);
  const contract = groundingContracts();
  const r = bindFacts('Doanh thu {{revenue}}, tăng 9% so với kỳ trước', facts, contract);
  assert.equal(r.status, 'refused');
  assert.ok(r.reasons.some((x) => x.startsWith('free_number')), JSON.stringify(r));
});

test('mã có trong hợp đồng nhưng chưa có fact đã kiểm => refused', () => {
  const db = seededDb();
  const facts = sampleFacts(db);
  const contract = groundingContracts();
  const r = bindFacts('Tồn kho {{refunds}}', facts, contract);
  assert.equal(r.status, 'refused');
  assert.ok(r.reasons.includes('fact_missing:refunds'), JSON.stringify(r));
});

test('fact không kiểm được (nhãn lạ) không thể điền vào mẫu', () => {
  const db = seededDb();
  const bad = factCode(db, { name: 'inventory_value', label: 'giá vốn tồn kho ABC', value: 17_000_000 });
  assert.equal(bad.status, 'unverified');
  const r = bindFacts('Giá trị tồn kho {{inventory_cost}}', [bad], groundingContracts());
  assert.equal(r.status, 'refused');
  assert.ok(r.reasons.includes('fact_missing:inventory_cost'), JSON.stringify(r));
});

test('số có trong câu hỏi được phép nhắc lại trong mẫu', () => {
  const db = seededDb();
  const facts = sampleFacts(db);
  const r = bindFacts('Cửa hàng có 3 quầy, tổng {{orders}} đơn', facts, groundingContracts(), 'cửa hàng của tôi có 3 quầy đúng không');
  assert.equal(r.status, 'grounded', JSON.stringify(r));
  // cùng mẫu đó nhưng câu hỏi không chứa số 3 => số tự do bị chặn
  const noQ = bindFacts('Cửa hàng có 3 quầy, tổng {{orders}} đơn', facts, groundingContracts());
  assert.equal(noQ.status, 'refused');
});

test('checkGrounded chỉ đối chiếu tập số được cho — không quét JSON tự do', () => {
  const ok = checkGrounded('Doanh thu 89.100.000đ', [89_100_000]);
  assert.ok(ok.ok);
  const bad = checkGrounded('Doanh thu 89.100.000đ', [17_000_000]);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.ungrounded, ['89.100.000']);
});

test('factNumberBase chỉ giữ fact verified; đọc theo code; format tiếng Việt', () => {
  const db = seededDb();
  const facts = [
    factCode(db, { name: 'revenue', label: 'doanh thu', value: 89_100_000, unit: 'đ' }),
    factCode(db, { name: 'x', label: 'nhãn lạ', value: 1 }),
  ];
  const base = factNumberBase(facts);
  const n = readFactNumber(base, 'revenue');
  assert.ok(n);
  assert.equal(n!.value, 89_100_000);
  assert.equal(readFactNumber(base, 'inventory_cost'), undefined);
  assert.equal(formatFactNumber(n!), '89.100.000đ');
});
