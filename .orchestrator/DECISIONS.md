# DECISIONS — ban-le-hermes

One entry per binding decision. Newest at the bottom. Frozen interfaces/names change only via a new entry.

## D-001 (2026-11-11) — Control plane seeded

- Workspace created via `bootstrap-project.sh`; control plane seeded (state, tasks, rules,
  verification, decisions, interfaces).

## D-002 (2026-11-11) — Fix the red baseline BEFORE building CI/gates

- Verified on this machine (Windows, Node v24.19.0): `cd reference-impl && npm test`
  → 37 tests, 36 pass, 1 fail — `crash.test.ts` SIGKILL test.
- Root causes found (two, not one):
  1. `URL(...).pathname` cho path Windows (`/F:/...`) bị Node bóp thành `F:\F:\...` →
     tiến trình con không khởi động được (MODULE_NOT_FOUND) → mọi round 0 ACK. Đây là lý do
     `sold === 0` và assert `-0` nổ ngay vòng đầu trên Windows.
  2. `assert.equal(moved, -sold)` với `assert/strict` (Object.is) phân biệt `0` và `-0`;
     và kill window 150–750 ms tính từ spawn phụ thuộc tốc độ máy (flaky).
- Decision: sửa `crash.test.ts` (fileURLToPath + so `0 - sold` + neo kill clock vào ACK đầu
tiên, trần chờ 30 s) TRƯỚC khi dựng gate/CI — CI phải sinh ra đã xanh, không mang nợ đỏ.
- Recorded by task T-001.
