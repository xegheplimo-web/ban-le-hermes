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

## D-003 (2026-11-11) — Anomaly kiểm kê: `late_event_after_stocktake` mức `warn`

- `docs/14-huong-dan-devin.md` §T05 ghi `late_event_before_count` mức `info`; code (T-007) dùng
  `late_event_after_stocktake` mức `warn`.
- Quyết: giữ **tên code + mức `warn`**. Tên `late_event_after_stocktake` mô tả đúng sự kiện kích
  hoạt (biến động **đến sau** mốc kiểm kê); `warn` đúng vì phiếu kiểm kê đã cũ và hệ thống vừa tự
  bù một dòng `stocktake_correction`.
- `docs/05` (bảng bất thường) là nguồn chuẩn, đã cập nhật ở T-011.

## D-004 (2026-11-11) — Một tài khoản GitHub: KHÔNG bật "Require review from Code Owners"

- Repo chỉ có một tài khoản (`xegheplimo-web`). GitHub **chặn tự duyệt PR của chính mình**, nên
  bật rule Code Owners sẽ chặn toàn bộ merge — không dùng được.
- Quyết: giữ `CODEOWNERS` vai trò **tuyên bố vùng bảo vệ** (tài liệu hoá, định hướng người đọc);
  branch protection giữ "require PR + CI checks", **không** bật Code-Owner review.
- **Kiểm soát thật thay thế**: mọi PR chạm vùng [Bảo vệ] phải có một lần **verify độc lập** bằng
  cách *đảo ngược phần sửa rồi chạy lại test* — test phải đỏ lại. Việc này do Hermes thực hiện,
  kết quả ghi vào phần "Bằng chứng" của PR. Không dựa vào review tự động của cùng một tài khoản.

## D-005 (2026-11-11) — Phạm vi: E10 gộp, E17 thẻ riêng, E16 + G2 hoãn

- **E10 (trả hàng, hủy đơn)**: gộp vào thẻ màn hình thu ngân (không làm thẻ riêng) — thu ngân phải
  trả/hủy ngay tại quầy. Lõi đã có sẵn (`return-shift.test.ts`, `putBackDelta`).
- **E17 (hiệu năng 10.000 SKU + thử rút điện)**: làm, thẻ riêng. Phần "rút điện" đã có nền
  (`crash.test.ts` SIGKILL); còn thiếu script hiệu năng 10k SKU.
- **E16 (web tối thiểu: người dùng, máy quầy, bất thường)**: hoãn — chỉ cần khi có nhiều người
  quản trị; hiện chưa có người dùng thật.
- **G2 / E20–E27 (payOS, hoá đơn điện tử, nhập dữ liệu cũ, web mobile, retail-mcp, AI gateway,
  đánh giá, chi phí)**: hoãn — sau Mốc 1, phụ thuộc lõi đã chạy thật.
