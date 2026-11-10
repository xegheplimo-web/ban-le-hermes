#!/usr/bin/env node
/**
 * fixtures.test.mjs — chạy lại toàn bộ specs/fixtures/*.json qua reference-impl.
 *
 * Chạy:  node --test tools/fixtures.test.mjs   (mỗi file fixture = một test)
 *        npm run fixtures:verify               (chạy qua package.json)
 *
 * Mỗi ca: dựng lại thế giới (given) -> chạy `when` -> chạy `then.after` -> so `then`.
 * Sai một ca là đỏ. In số ca từng nhóm + tổng.
 *
 * Các ca được chia đều cho nhiều worker thread (mỗi ca tự dựng thế giới riêng,
 * không chia sẻ trạng thái) để tổng thời gian nằm trong ngân sách gates.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'specs', 'fixtures');

const files = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.json')).sort();
assert.ok(files.length > 0, `không thấy fixture nào trong ${FIXTURE_DIR} — chạy node tools/export-fixtures.mjs trước`);

const docs = files.map((f) => JSON.parse(readFileSync(join(FIXTURE_DIR, f), 'utf8')));

// Làm phẳng ca và chia round-robin cho các worker (trộn đều nhóm nặng/nhẹ).
const all = [];
for (const doc of docs) {
  for (const c of doc.cases) all.push({ group: doc.group, ...c });
}
const WORKERS = Math.max(1, Math.min(8, availableParallelism()));
const shards = Array.from({ length: WORKERS }, () => []);
all.forEach((c, i) => shards[i % WORKERS].push(c));

const resultsPromise = Promise.all(
  shards
    .filter((s) => s.length > 0)
    .map(
      (cases) =>
        new Promise((resolve, reject) => {
          const w = new Worker(new URL('./fixtures-worker.mjs', import.meta.url), { workerData: { cases } });
          w.once('message', resolve);
          w.once('error', reject);
        }),
    ),
).then((perWorker) => perWorker.flat());

let grandTotal = 0;
const counts = {};
for (const doc of docs) {
  counts[doc.group] = doc.cases.length;
  grandTotal += doc.cases.length;

  test(`fixtures ${doc.group}: ${doc.cases.length} ca`, async () => {
    const results = await resultsPromise;
    const mine = results.filter((r) => r.group === doc.group);
    assert.equal(mine.length, doc.cases.length, `${doc.group}: thiếu kết quả worker`);
    const failures = mine.filter((r) => !r.ok);
    assert.deepEqual(
      failures.map((f) => `${f.id}:\n  - ${(f.diffs ?? []).join('\n  - ')}`),
      [],
      `${doc.group}: ${failures.length}/${doc.cases.length} ca lệch\n${failures.map((f) => `${f.id}:\n  - ${(f.diffs ?? []).join('\n  - ')}`).join('\n')}`,
    );
  });
}

// In tổng kết sau khi mọi test chạy xong.
process.on('exit', () => {
  const parts = Object.entries(counts).map(([g, n]) => `${g}=${n}`);
  console.log(`\nfixtures: ${parts.join(' ')} | tổng=${grandTotal} | workers=${WORKERS}`);
});
