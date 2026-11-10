/**
 * fixtures-worker.mjs — worker thread chạy một shard ca fixture.
 * Nhận {cases:[{group,id,given,when,then}]} qua workerData, trả [{group,id,ok,diffs}].
 */
import { parentPort, workerData } from 'node:worker_threads';
import { createContext, runStep, runAfter, matchThen } from './fixtures-engine.mjs';
import { assertStockLedgerSum } from '../reference-impl/test/helpers.ts';

const out = [];
for (const c of workerData.cases) {
  const rec = { group: c.group, id: c.id };
  try {
    const ctx = createContext(c.given ?? {}, { when: c.when, then: c.then });
    const whenRes = runStep(ctx, c.when);
    runAfter(ctx, c.then ?? {});
    assertStockLedgerSum(ctx.cloud);
    const m = matchThen(ctx, whenRes, c.then ?? {});
    rec.ok = m.ok;
    if (!m.ok) rec.diffs = m.diffs;
  } catch (e) {
    rec.ok = false;
    rec.diffs = [`exception — ${e?.message ?? e}`];
  }
  out.push(rec);
}
parentPort.postMessage(out);
