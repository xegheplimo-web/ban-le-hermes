#!/usr/bin/env node
/**
 * validate-specs.mjs — gate kiểm tra các đặc tả normative trong specs/.
 *
 * Chạy không cần build step: node builtins + package `yaml` (devDependency ở root).
 * Mỗi check in một dòng PASS/FAIL; exit 1 nếu có bất kỳ FAIL nào.
 *
 *   1. specs/api/openapi.yaml               — parse YAML, openapi 3.1.x, mọi $ref nội bộ resolve, mọi operation có responses
 *   2. specs/db/pos-sqlite.sql              — nạp vào node:sqlite :memory:, trigger bất biến + bảng outbox + view tồn
 *   3. specs/db/cloud-postgres.sql          — kiểm cấu trúc: RLS policies + partition DDL (không cần Postgres thật)
 *   4. specs/permissions/permissions.csv    — header + 5 vai trò × 39 quyền, không vai trò lạ
 *   5. specs/tests/acceptance-cases.csv     — mã AT-xx duy nhất
 *   6. specs/mcp/hermes-tools.json          — JSON hợp lệ, tên công cụ duy nhất
 *   7. specs/hermes-eval/questions.jsonl    — JSONL hợp lệ
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SPEC = (p) => join(ROOT, 'specs', p);
const METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const KNOWN_ROLES = ['owner', 'manager', 'cashier', 'stockkeeper', 'accountant'];

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${detail}`);
}
function check(name, fn) {
  try {
    fn();
  } catch (e) {
    record(name, false, e instanceof Error ? e.message : String(e));
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function readSpec(rel) {
  return readFileSync(SPEC(rel), 'utf8');
}

// ---------------------------------------------------------------- CSV ---
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// ------------------------------------------------------------- $ref -----
function resolvePointer(doc, ref) {
  // ref dạng '#/a/b/c' (JSON pointer trong URI fragment)
  const segments = ref
    .slice(2)
    .split('/')
    .map((s) => decodeURIComponent(s).replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur = doc;
  for (const seg of segments) {
    if (cur === null || typeof cur !== 'object' || !(seg in cur)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function walkRefs(node, path, out) {
  if (Array.isArray(node)) {
    node.forEach((v, i) => walkRefs(v, `${path}[${i}]`, out));
  } else if (node && typeof node === 'object') {
    if (typeof node.$ref === 'string') out.push({ ref: node.$ref, path });
    for (const [k, v] of Object.entries(node)) walkRefs(v, `${path}.${k}`, out);
  }
}

// ---------------------------------------------------------------- 1 ----
check('api/openapi.yaml', () => {
  const doc = parse(readSpec('api/openapi.yaml'));
  assert(doc && typeof doc === 'object', 'YAML không parse thành object');
  const v = String(doc.openapi ?? '');
  assert(/^3\.1\./.test(v), `openapi phải là 3.1.x, gặp "${v}"`);
  const paths = doc.paths;
  assert(paths && typeof paths === 'object', 'thiếu paths');

  const refs = [];
  walkRefs(doc, '$', refs);
  const external = refs.filter((r) => !r.ref.startsWith('#/'));
  assert(external.length === 0, `${external.length} $ref ngoài file: ${external.slice(0, 3).map((r) => r.ref).join(', ')}`);
  const broken = refs.filter((r) => resolvePointer(doc, r.ref) === undefined);
  assert(broken.length === 0, `${broken.length} $ref không resolve: ${broken.slice(0, 3).map((r) => `${r.path} -> ${r.ref}`).join(', ')}`);

  let ops = 0;
  const noResponses = [];
  for (const [p, item] of Object.entries(paths)) {
    for (const [m, op] of Object.entries(item)) {
      if (!METHODS.has(m)) continue;
      ops++;
      const res = op && typeof op === 'object' ? op.responses : undefined;
      if (!res || typeof res !== 'object' || Array.isArray(res) || Object.keys(res).length === 0) {
        noResponses.push(`${m.toUpperCase()} ${p}`);
      }
    }
  }
  assert(noResponses.length === 0, `operation thiếu responses: ${noResponses.slice(0, 5).join(', ')}`);
  record('api/openapi.yaml', true, `openapi ${v}, ${Object.keys(paths).length} paths, ${ops} operations, ${refs.length} $refs`);
});

// ---------------------------------------------------------------- 2 ----
check('db/pos-sqlite.sql', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(readSpec('db/pos-sqlite.sql'));
    const trg = db
      .prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_orders_immutable'")
      .get();
    assert(trg && trg.tbl_name === 'orders', 'thiếu trigger bất biến trg_orders_immutable trên orders');
    const ob = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'outbox'").get();
    assert(ob, 'thiếu bảng outbox');
    const n = db.prepare('SELECT COUNT(*) AS n FROM v_stock_display').get().n;
    assert(n === 0, `v_stock_display phải trả 0 dòng trên CSDL rỗng, gặp ${n}`);
    const counts = db.prepare("SELECT type, COUNT(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' GROUP BY type ORDER BY type").all();
    const summary = counts.map((r) => `${r.n} ${r.type}`).join(', ');
    record('db/pos-sqlite.sql', true, `nạp OK (${summary}); trg_orders_immutable, outbox, v_stock_display=0 rows`);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------- 3 ----
check('db/cloud-postgres.sql', () => {
  const sql = readSpec('db/cloud-postgres.sql');
  const rls = (sql.match(/ENABLE ROW LEVEL SECURITY/g) || []).length;
  const policies = (sql.match(/CREATE POLICY/g) || []).length;
  const partitionBy = (sql.match(/PARTITION BY RANGE/g) || []).length;
  const partitionOf = (sql.match(/PARTITION OF/g) || []).length;
  assert(rls >= 1, 'thiếu ENABLE ROW LEVEL SECURITY');
  assert(policies >= 1, 'thiếu CREATE POLICY');
  assert(partitionBy >= 1, 'thiếu PARTITION BY RANGE');
  assert(partitionOf >= 1, 'thiếu PARTITION OF');
  record('db/cloud-postgres.sql', true, `${rls} RLS enable, ${policies} policies, ${partitionBy} partition parents, ${partitionOf} partitions`);
});

// ---------------------------------------------------------------- 4 ----
check('permissions/permissions.csv', () => {
  const rows = parseCsv(readSpec('permissions/permissions.csv'));
  assert(rows.length >= 2, 'CSV rỗng');
  const [header, ...data] = rows;
  assert(header[0] === 'permission' && header[1] === 'mo_ta', `header lạ: ${header.slice(0, 2).join(',')}`);
  assert(header.length === 8, `header phải có 8 cột, gặp ${header.length}`);
  assert(header[7] === 'giai_doan', `cột cuối phải là giai_doan, gặp ${header[7]}`);
  const roles = header.slice(2, 7);
  assert(roles.length === 5, `phải có 5 vai trò, gặp ${roles.length}`);
  const unknown = roles.filter((r) => !KNOWN_ROLES.includes(r));
  assert(unknown.length === 0, `vai trò không biết: ${unknown.join(', ')}`);
  assert(data.length === 39, `phải có 39 quyền, gặp ${data.length}`);
  const badGrants = [];
  const seen = new Set();
  for (const r of data) {
    if (r.length !== 8) {
      badGrants.push(`${r[0] ?? '?'}: ${r.length} cột`);
      continue;
    }
    if (seen.has(r[0])) badGrants.push(`trùng quyền ${r[0]}`);
    seen.add(r[0]);
    for (const g of r.slice(2, 7)) {
      if (!['Y', 'P', 'N'].includes(g)) badGrants.push(`${r[0]}: grant "${g}"`);
    }
  }
  assert(badGrants.length === 0, `grant lỗi: ${badGrants.slice(0, 5).join('; ')}`);
  record('permissions/permissions.csv', true, `5 roles × ${data.length} permissions (${roles.join('/')})`);
});

// ---------------------------------------------------------------- 5 ----
check('tests/acceptance-cases.csv', () => {
  const rows = parseCsv(readSpec('tests/acceptance-cases.csv'));
  assert(rows.length >= 2, 'CSV rỗng');
  const [, ...data] = rows;
  const ids = data.map((r) => r[0]);
  const bad = ids.filter((id) => !/^AT-\d+$/.test(id));
  assert(bad.length === 0, `mã không đúng dạng AT-xx: ${bad.slice(0, 5).join(', ')}`);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert(dup.length === 0, `mã trùng: ${[...new Set(dup)].join(', ')}`);
  record('tests/acceptance-cases.csv', true, `${ids.length} tiêu chí nghiệm thu, id duy nhất`);
});

// ---------------------------------------------------------------- 6 ----
check('mcp/hermes-tools.json', () => {
  const doc = JSON.parse(readSpec('mcp/hermes-tools.json'));
  assert(doc && Array.isArray(doc.tools), 'thiếu mảng tools');
  const names = doc.tools.map((t) => t && t.name);
  assert(names.every((n) => typeof n === 'string' && n.length > 0), 'có tool thiếu name');
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  assert(dup.length === 0, `tên tool trùng: ${[...new Set(dup)].join(', ')}`);
  record('mcp/hermes-tools.json', true, `${names.length} tools, tên duy nhất`);
});

// ---------------------------------------------------------------- 7 ----
check('hermes-eval/questions.jsonl', () => {
  const lines = readSpec('hermes-eval/questions.jsonl').split(/\r?\n/).filter((l) => l.trim() !== '');
  assert(lines.length > 0, 'file rỗng');
  let bad = 0;
  for (const [i, l] of lines.entries()) {
    try {
      JSON.parse(l);
    } catch {
      bad++;
      if (bad <= 3) console.log(`   dòng ${i + 1} không phải JSON hợp lệ`);
    }
  }
  assert(bad === 0, `${bad}/${lines.length} dòng JSONL không hợp lệ`);
  record('hermes-eval/questions.jsonl', true, `${lines.length} câu hỏi`);
});

// ------------------------------------------------------------- tổng -----
const failed = results.filter((r) => !r.ok);
console.log(`spec-validate: ${results.length - failed.length}/${results.length} checks PASS`);
process.exit(failed.length ? 1 : 0);
