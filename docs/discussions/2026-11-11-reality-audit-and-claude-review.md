# Reality audit + phản biện độc lập (2026-11-11)

Người thực hiện: Hermes (tự chạy lệnh, tự đo, không dựa vào bản nhận xét).
Bản nhận xét được kiểm chứng: `Pasted text.txt` (đánh giá bản thiết kế POS, 8 mục P0–P2).
Phản biện sinh bởi: Claude Opus 5.5 Extra, thread `claude.ai/chat/20f49e52-6a1b-41ce-99cb-5d2a1e3d69bb`.

---

## 1. hermes-orchestrator — reality audit (chạy thật, không đọc mót)

| Kiểm tra | Lệnh | Kết quả thật |
| --- | --- | --- |
| Smoke test kit | `scripts/smoke-test.sh` | **85 passed, 0 failed** (exit 0) |
| Preflight | `scripts/preflight.sh` | **8 passed, 0 failed** (exit 0) |
| Skill routing | `scripts/verify-skill-routing.sh` | **15/15 OK** (exit 0) |
| Doc stats | `scripts/doc-stats.py .` | exit 0 — **15 cảnh báo doc-stale** |
| Invariants | `scripts/invariants.py` | **12 ok, 1 FAIL** |

**FAIL thật:** `seed patch missing/stale: C:\Users\atton\AppData\Local\hermes\hermes-agent\tools\browser_use_cli.py (x0)`.

**WARN:** `skills: tree CHANGED (707 files)` — update đã chạm skills, cần chạy lại routing eval rồi `--rebless`.

**CRG:** hermes-orchestrator 352 nodes (11 commit behind, 47.2h) · hermes-browser-kit 680 nodes (1 commit behind, 35.0h).

### Thống kê cơ bản (pygount + git)

| | hermes-orchestrator | hermes-browser-kit |
| --- | --- | --- |
| File (pygount) | 713 | 426 |
| Dòng code | 22.005 | 12.083 |
| Dòng comment | 13.471 | — |
| JSON | 335 file (47%) | — |
| CI | `.github/workflows/ci.yml` | `.github/workflows/ci.yml` (chỉ job `offline`) |
| Test trong CI | — | `benchmark/tests` 303 LOC |
| Test ngoài CI | — | `tests/` 3.669 LOC (chạy tay) |

**Lưu ý:** JSON 335 file trong orchestrator là control-plane/task artifact, không phải mã.

---

## 2. Kiểm chứng bản đánh giá — verdict từng claim

### P0-1 — REPRODUCED (bằng chứng runtime, không chỉ đọc mã)

Probe (`scratch/probe-p0-intent.mjs`, chạy trên `reference-impl`, không sửa repo):

```
webhook verify : VERIFIED
intent status  : paid_verified
order A        : HD-Q1-261110-0001
order B        : HD-Q1-261110-0002
orders created : 2 | payment_intents: 1
payments using this intent: 2
indexes on payments: [ 'CREATE INDEX ix_payments_order ON payments(order_id)' ]
unique constraints touching payments: (none)
VERDICT: BUG REPRODUCED — 1 intent thanh toán 2 đơn
```

Nguyên nhân đã xác định:
- `reference-impl/src/pos.ts:399` — chỉ kiểm tra `status='paid_verified'` + `amount`. **Không** kiểm tra `client_txn_id`, **không** kiểm tra intent đã bị đơn khác dùng.
- `specs/db/pos-sqlite.sql` — `payments.intent_id` chỉ có index thường (`ix_payments_order` trên `order_id`), **không có UNIQUE**.
- Trigger `trg_payment_verified_requires_intent` cũng không ràng buộc `client_txn_id` / đã-dùng.

**Kết luận: ĐÚNG. Chưa được đưa QR tự xác nhận vào vận hành.**

### P0-2 — ĐÚNG

`specs/db/cloud-postgres.sql`: **38 bảng**, chỉ **4** bật RLS (`orders`, `order_lines`, `stock_balances`, `products`).
4 view AI (`v_ai_sales_daily`, `v_ai_product_daily`, `v_ai_stock_current`, `v_ai_data_freshness`) **không có `security_invoker`**, đọc từ `daily_product_sales` / `daily_store_summary` — 2 bảng này **không có RLS**.

**Kết luận: ĐÚNG. RLS chưa hoàn chỉnh; view AI đi quyền chủ view.**

### P0-3 — ĐÚNG

- `docs/01-pham-vi-chuc-nang.md` F-101: "Tạo/sửa hàng hóa … **Làm trên màn hình quản trị của ứng dụng Windows** (đẩy lên đám mây khi có mạng)".
- `docs/04-dong-bo-offline.md` §1: "Danh mục (hàng, mã vạch, giá, người dùng, cài đặt) | **Đám mây** (web quản trị) | Dùng bản đã kéo gần nhất".

Hai quy tắc trái nhau. **ĐÚNG.**

### P1-5 — ĐÚNG

`reference-impl/src/grounding.ts`: `collectNumbers()` gom **mọi số** trong JSON tool trả về; `checkGrounded()` chỉ hỏi "số này có xuất hiện ở đâu không" → không ràng buộc **nhãn chỉ tiêu**. "Doanh thu 1.254.000đ" vẫn qua nếu 1.254.000 là tiền hoàn.

**ĐÚNG.**

### P1-4 — KẾT QUẢ ĐÚNG, nhưng một chi tiết SAI

`reference-impl/src/cloud.ts:338-347`:
```ts
const asOf = this.balanceAsOf(l.product_id, l.counted_at);
const delta = l.counted_qty_milli - asOf;
const posDelta = l.counted_qty_milli - l.system_qty_at_count;
if (delta !== posDelta) this.anomaly('stocktake_recomputed', 'info', ...);
```

`balanceAsOf` = `SUM(qty_delta_milli) FROM ledger WHERE product_id=? AND occurred_at <= at`.

Kịch bản đơn đến muộn: `asOf = 20`, `counted = 19`, `system_qty_at_count = 19` → `delta = -1`, `posDelta = 0` → **khác nhau → anomaly `stocktake_recomputed` CÓ được raise** (mức `info`).

**Vậy claim "không phát sinh cảnh báo" là SAI** — cảnh báo có, nhưng ở mức `info` nên dễ bỏ sót.
**Nhưng kết quả vẫn sai đúng như bản nhận xét mô tả:** kho cloud về 18, thực tế 19, vì đơn bán đến muộn bị trừ thêm trên baseline đã bị kiểm kê chốt.

**Verdict: đúng về hệ quả, sai về chi tiết cảnh báo.**

---

## 3. Claude (Opus 5.5 Extra) phản biện

Claude xác nhận **cả 5 phát hiện đúng về bản chất** và nói rõ: "đều là lỗi trong bản mình gửi" (bản thiết kế do chính Claude tạo).

### A. Tồn kho — giữ `stock_balances`, hạ còn là bảng chiếu

Không chọn ledger-only (giá vốn bình quân phụ thuộc thứ tự; 1.000 cửa hàng → sổ lên hàng tỷ dòng).
Thiếu không phải bảng mà là **cơ chế buộc số dư = tổng sổ**:

1. Test đỏ trước: kịch bản đơn đến muộn sau kiểm kê (kỳ vọng 19, hiện 18) + hàm kiểm `stock = Σ ledger` sau mọi test.
2. Một cửa duy nhất đổi tồn: `postMovement(pid, qty_delta, value_delta, kind, ref, occurred_at)` — chỉ ghi sổ.
3. Số dư cập nhật bằng **trigger `AFTER INSERT ON stock_ledger`** cộng dồn; ứng dụng không còn quyền `UPDATE stock_balances`.
4. Kiểm kê thành **mốc (checkpoint)**: bảng `stock_counts(store_id, product_id, counted_at, counted_qty, stocktake_id)`. Biến động có `occurred_at <= counted_at` đến muộn → vẫn ghi, **tự ghi dòng bù `stocktake_correction` ngược dấu**.
5. `stocktake_recomputed` nâng lên `warn`; thêm cờ lệch đồng hồ.
6. Phía quầy giữ nguyên (tự đúng sau lần kéo kế tiếp). Chuyển nguyên cơ chế sang Postgres, cùng trigger, cùng test.

### B. Thứ tự 3 tháng — CI tối thiểu TRƯỚC, rồi sửa P0

| Tuần | Việc |
| --- | --- |
| 1 | GitHub Actions trên **cả ubuntu + windows**; chạy cổng sẵn có; **chặn merge vào main**. Test đỏ cho P0-1, P1-4, P1-5 |
| 1–2 | Sửa P0-1, P0-3, P1-4, P1-5 |
| 2–3 | P0-2: Postgres trong CI; RLS + `FORCE` cho **mọi** bảng có `tenant_id`; thêm `tenant_id` vào `daily_*`; view `WITH (security_invoker = true)`. Test liệt kê bảng chưa RLS → báo đỏ |
| 3–6 | Lõi sang `better-sqlite3`, API Fastify, Postgres thật |
| 6–10 | **Electron**: main, IPC, màn hình thu ngân, in. E2E bắt đầu từ đây (Playwright trên runner Windows) |
| 10–13 | Thử rút điện, chuẩn bị cửa hàng thí điểm |

Lý do: chưa có CI thì bản sửa có thể hỏng lại mà không ai biết (đặc biệt khi tác tử AI liên tục sửa mã). E2E bây giờ chưa có gì để chạy. P0 phải sửa sớm vì `reference-impl` là khuôn để chép vào sản phẩm.

**Cách sửa ngắn:**
- **P0-1:** bắt buộc `intent.client_txn_id = cmd.clientTxnId`; `CREATE UNIQUE INDEX ... ON payments(intent_id) WHERE intent_id IS NOT NULL` (quầy + đám mây); trigger thêm điều kiện "intent chưa được dùng"; **giữ probe này làm test hồi quy**.
- **P0-3:** danh mục chỉ ghi qua API đám mây; màn hình Windows vẫn có nhưng cần mạng; mất mạng chỉ `quick_add`; sửa câu chữ F-101.
- **P1-5:** số theo **tham chiếu** — công cụ trả fact có mã (`revenue`, `refunds`); model viết `{{revenue}}`, gateway điền số; **mọi chữ số tự do trong câu trả lời đều bị từ chối** (trừ ngày tháng / số có trong câu hỏi); giữ kiểm số hiện tại làm lớp dự phòng.

### C. hermes-browser-kit — chọn **(b) rồi (a)**

- **(b) Đóng gói pip/uv trước** — rẻ và là điều kiện cho (a): `pyproject.toml` + `uv.lock` + entry point thật; sửa README hoặc tạo đúng `tests/all_tests.py`. "Không cài được bằng một lệnh thì CI trên nhiều hệ điều hành cũng khó."
- **(a) CI live Chrome headless** — giá trị lớn nhất: "khoảng **92% mã test (3.669/3.972 dòng) không chạy trong CI**, tức bộ kit gần như chưa được kiểm chứng." PR chạy bộ test live trên **trang mẫu phục vụ cục bộ** để ổn định; test chạm trang thật chỉ chạy hằng đêm, cho phép đỏ mà không chặn merge.
- **Không chọn (c)** — với Hermes của sản phẩm bán lẻ: Hermes phải chỉ đọc qua `retail-mcp`; cho nó trình duyệt là mở đường tiêm lệnh từ nội dung trang web + rò dữ liệu, phá ranh giới `docs/07`. Chỉ dùng như công cụ nội bộ cho người phát triển, có allowlist tên miền, tách khỏi Hermes của khách.
- **(d) để sau** — có ích để làm (a) ổn định, nhưng trang mẫu cục bộ giải quyết phần lớn với chi phí thấp hơn.
- **Không chọn (e)** — vision grounding tốn kém, kém ổn định, chưa có nhu cầu.

### D. Ranh giới người đọc / giao AI

**Bắt buộc người đọc từng dòng** (kể cả phần kiểm tra trong test; giá trị kỳ vọng phải do người tính/kiểm, không do chính tác giả mã):

| Vùng | File/phần |
| --- | --- |
| Tiền | `money.ts`, `mulDiv*` trong `util.ts`; mọi chỗ phân bổ, hoàn tiền, làm tròn |
| Biên giao dịch / chống trùng | `commitSale`, `createReturn`, `voidOrder`, `closeShift` trong `pos.ts` |
| Thanh toán | Kiểm tra intent, trigger `trg_payment_*`, `payos.ts`, đối soát |
| Sổ kho / giá vốn | `issue/receive/putBack`, checkpoint kiểm kê, trigger chiếu số dư trong `cloud.ts` |
| Đồng bộ | `push` (thứ tự seq, idempotent), `applyPull`, `server_applied_seq`, epoch khi khôi phục |
| CSDL | Trigger bất biến `pos-sqlite.sql`; RLS/policy/role/view `cloud-postgres.sql`; mọi migration |
| Quyền | `permissions.csv`, `authorize()`, PIN và khóa |
| Ranh giới AI | Phần che dữ liệu/giới hạn cửa hàng trong MCP, `grounding.ts`, cách ký JWT ở gateway |

**Giao AI được** (chỉ cần CI xanh + người lướt diff): giao diện renderer/web (chỉ hiển thị số do lõi tính), mẫu in, phân tích file nhập, định dạng báo cáo/xuất file, khung OpenAPI, cấu hình CI, script, dữ liệu mẫu, khung test, mở rộng bộ câu hỏi đánh giá, tài liệu, **toàn bộ bhkit**.

**Biến ranh giới thành cơ chế:** `CODEOWNERS` cho các đường dẫn trên + bắt buộc người duyệt; test bất biến chỉ sửa khi có người duyệt; vùng tiền/kho nên có test do **tác giả khác** viết (có thể là một tác tử AI khác được giao nhiệm vụ *phá mã*), người kiểm phần kiểm tra; **mutation test hằng tuần** cho `money.ts` và `cloud.ts`.

---

## 4. Đích danh công bằng của chính bản đánh giá

Bản nhận xét tự nhận một số điểm chưa đủ. Hermes ghi nhận để không lặp lại:
- "37 test xanh" **không** đồng nghĩa hệ thống không lỗi — 2 lỗi nghiệp vụ vẫn lọt.
- Chưa có bằng chứng nghiệm thu cho Electron hoàn chỉnh, PostgreSQL/API thật, máy in/máy quét, khôi phục sau hỏng ổ đĩa, hóa đơn điện tử, Hermes chạy E2E.
- `prototype/thu-ngan.html` là giao diện mẫu dữ liệu giả, **chưa phải** POS triển khai được.
- Không được để Devin chỉ chạy lại 37 test cũ rồi kết luận hoàn thành — phải mở rộng test để các lỗi này **thất bại trước khi sửa, đạt sau khi sửa**.
