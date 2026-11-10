# 14 · Hướng dẫn giao việc cho Devin — đợt tiếp theo

Tài liệu này dùng để giao việc cho Devin (hoặc tác tử AI viết mã khác) sau bản kiểm chứng độc lập ngày 11/11/2026.

**Hiện trạng repo `ban-le-hermes`:**
- 37/37 test xanh.
- Có cổng kiểm tra cục bộ: typecheck, spec:validate, secrets, docs:stats.
- Chưa có CI trên GitHub, chưa có E2E, chưa có Electron.
- Đã xác nhận các lỗi P0-1, P0-2, P0-3, P1-4, P1-5.

## 0. Cách dùng (dành cho bạn, không gửi Devin)

1. Đưa **mục 1 — Quy tắc chung** vào bộ nhớ dài hạn của Devin (Knowledge), hoặc dán ở đầu mỗi phiên.
2. Giao **từng thẻ một, đúng thứ tự** ở mục 2. Một thẻ = một nhánh = một PR.
3. Thẻ có nhãn **[Bảo vệ]** chạm vào tiền, kho, đồng bộ, quyền hoặc CSDL. Bạn hoặc người duyệt chính phải **đọc từng dòng diff và từng giá trị kỳ vọng trong test** trước khi merge.
4. Mẫu tin nhắn giao việc ở mục 5; danh sách duyệt PR ở mục 6.
5. Việc chỉ bạn làm được (quyền admin GitHub, tài khoản đối tác) nằm ở mục 4.

> Tên file và hàm trong tài liệu theo bản `reference-impl` đã gửi. Nếu repo của bạn đã đổi tên, Devin tìm theo chức năng.

---

## 1. Quy tắc chung (dán nguyên văn cho Devin)

```text
DỰ ÁN: phần mềm bán lẻ offline-first cho minimart Việt Nam (repo ban-le-hermes).
ĐỌC TRƯỚC MỖI PHIÊN: docs/00-tong-quan-va-quyet-dinh.md (8 nguyên tắc bất biến),
docs/12-giao-viec-cho-lap-trinh.md mục 1, và thẻ việc được giao trong docs/14-huong-dan-devin.md.

QUY TẮC VIẾT MÃ
1. Tiền là số nguyên đồng; số lượng là số nguyên phần nghìn (qty_milli). Không dùng số thực cho tiền.
   Nhân-chia tiền chỉ dùng mulDivRound / mulDivFloor (BigInt) trong util.ts.
2. Mọi lệnh ghi đi qua dịch vụ nghiệp vụ (PosStore, bộ áp dụng sự kiện). Không ghi bảng trực tiếp từ UI hay route.
3. Một chứng từ = MỘT giao dịch CSDL: chứng từ + dòng + thanh toán + sổ kho + outbox + nhật ký.
4. Không sửa/xóa chứng từ đã chốt. Không xóa hay nới trigger bất biến. Sai thì lập chứng từ đảo.
5. Tồn kho = tổng sổ biến động. Không ghi số dư tồn bằng giá trị tuyệt đối ở bất kỳ đâu.
6. Lỗi trả mã ổn định; mã mới phải thêm vào bảng ở docs/05 mục 6.
7. Quyền kiểm bằng authorize() trước giao dịch; quyền mới thêm vào specs/permissions/permissions.csv trước.
8. Migration chỉ đi tiến. Không viết migration xóa dữ liệu hay trigger bảo vệ.
9. Không log PIN, token, checksum key, khóa API, số điện thoại khách.

CÁCH LÀM MỖI THẺ
a. Tạo nhánh devin/<mã-thẻ>-<tên-ngắn>.
b. VIẾT TEST ĐỎ TRƯỚC theo mục "Test đỏ trước" của thẻ, commit riêng, chạy cho thấy nó đỏ.
c. Sửa mã cho test xanh. Không sửa giá trị kỳ vọng của test đã có để cho qua.
d. Chạy toàn bộ: typecheck, spec:validate, secrets, docs:stats, npm test (reference-impl).
e. Cập nhật tài liệu liên quan trong cùng PR (bảng mã lỗi, quyền, schema, API).
f. Mở PR theo mẫu ở docs/14 mục 6. Không tự merge.

KHÔNG ĐƯỢC
- Tắt, bỏ qua (skip/only) hay xóa test.
- Thêm thư viện vào packages/domain (giữ thuần, không I/O).
- Đổi file trong danh sách [Bảo vệ] ngoài phạm vi thẻ đang làm.
- Cào dữ liệu web/sàn TMĐT.
Nếu thẻ mâu thuẫn với docs/00 thì DỪNG và hỏi, không tự quyết.
```

---

## 2. Bảng tổng quan

Ước lượng là ngày công của Devin, chưa gồm thời gian bạn duyệt.

| Đợt | Mã | Việc | Phụ thuộc | [Bảo vệ] | Ước lượng | Xong khi |
|---|---|---|---|---|---|---|
| 1. Nền an toàn | **T01** | CI GitHub Actions (ubuntu + windows), CODEOWNERS, mẫu PR | — | | 1 | PR thử bị chặn khi test đỏ |
| | **T02** | P0-1: một intent chỉ trả một đơn | T01 | ✔ | 1 | Probe 2 đơn/1 intent bị chặn ở mã và CSDL |
| | **T03** | P0-3: quy tắc danh mục + thêm nhanh khi mất mạng | T01 | ✔ | 2 | Tài liệu hết mâu thuẫn; `quickAddProduct` có test |
| | **T04** | Sổ kho một cửa ghi + bất biến tồn = Σ sổ | T01 | ✔ | 2 | Mọi test kiểm bất biến sau khi chạy |
| | **T05** | P1-4: kiểm kê là mốc, bù sự kiện đến muộn | T04 | ✔ | 2 | Kịch bản đến muộn ra 19, không phải 18 |
| | **T06** | P1-5: câu trả lời Hermes điền số theo tham chiếu có nhãn | T01 | ✔ | 2 | "Doanh thu" không thể gắn với số tiền hoàn |
| | **T07** | P0-2: RLS đầy đủ trên Postgres + test phủ RLS trong CI | T01 | ✔ | 3 | Test liệt kê bảng thiếu RLS = 0; truy vấn chéo = 0 dòng |
| 2. Lõi vào sản phẩm | **T08** | Monorepo, `packages/domain`, `packages/pos-core` trên better-sqlite3 | T02–T05 | ✔ | 3 | 37+ test chạy trên better-sqlite3, Windows xanh |
| | **T09** | API đồng bộ Fastify + bộ áp dụng sự kiện trên Postgres | T07, T08 | ✔ | 5 | Test đồng bộ chạy trên Postgres thật |
| | **T10** | Ghép máy, token thiết bị, thu hồi | T09 | ✔ | 2 | Máy bị thu hồi không đẩy được nhưng vẫn bán |
| 3. Ứng dụng Windows | **T11** | Khung Electron: main sở hữu CSDL, IPC có kiểu, tiến trình đồng bộ | T08 | | 3 | Bán 1 đơn đầu-cuối, lên đám mây |
| | **T12** | Màn hình thu ngân + máy quét + in bill | T11 | | 5 | AT-04, AT-07, AT-08, AT-09 |
| | **T13** | Ca: mở, thu/chi, chốt ca đếm mù | T12 | | 2 | AT-19 |
| | **T14** | Mục Hàng hóa & tồn kho, thẻ kho | T11 | | 3 | Lọc âm/sắp hết/hết; thẻ kho khớp sổ |
| | **T15** | Mục Nhập hàng | T14 | | 3 | Ghi sổ → tồn và giá vốn BQ đúng |
| | **T16** | Mục Kiểm kê (đếm mù) | T14, T05 | | 3 | AT-15 trên giao diện |
| | **T17** | Mục Thống kê | T13–T16 | | 4 | Báo cáo khớp sổ lệch 0 đồng |
| | **T18** | E2E Playwright cho Electron trên runner Windows | T12–T17 | | 3 | 4 kịch bản E2E xanh trong CI |
| Sau | T19 | Sao lưu/khôi phục, epoch | T09 | ✔ | 3 | AT-30, AT-31 |
| | T20 | Cập nhật tự động có chữ ký, chặn khi mở ca | T11 | | 2 | AT-32 |
| | T21 | Chuẩn bị tìm kiếm sản phẩm: kiểm mã vạch, tọa độ cửa hàng, cờ đồng ý công khai | T14 | | 1 | Chỉ schema + kiểm tra, chưa có tính năng cho người mua |

---

## 3. Thẻ việc chi tiết

### T01 — CI trên GitHub

**Mục tiêu:** mọi PR chạy đủ cổng kiểm tra trên **cả Linux và Windows**. Quầy chạy Windows, và repo đã từng có lỗi đường dẫn chỉ xảy ra trên Windows.

**Làm**
- Tạo `.github/workflows/ci.yml`, chạy khi có pull request, push vào `main`, và hằng đêm lúc `0 19 * * *` (02:00 giờ Việt Nam).
- Ma trận `os: [ubuntu-latest, windows-latest]`, Node `22.x`.
- Các bước: checkout → setup-node → cài phụ thuộc → typecheck → spec:validate → secrets → docs:stats → `npm test` trong `reference-impl`.
- Test giết tiến trình: biến môi trường `CRASH_ROUNDS` = 8 khi chạy PR, 30 khi chạy đêm, đặt qua `env:` của workflow. **Không** dùng cú pháp `CRASH_ROUNDS=30 node ...` trong script npm, vì cú pháp này không chạy trên Windows.
- Tạo `.github/CODEOWNERS` cho các đường dẫn [Bảo vệ] ở mục 7.
- Tạo `.github/pull_request_template.md` theo mục 6.

**Xong khi:** CI xanh trên cả hai hệ điều hành. Trong mô tả PR có bằng chứng: một commit thử làm hỏng một test thì CI đỏ, rồi commit đó được bỏ đi.

---

### T02 — [Bảo vệ] P0-1: một yêu cầu thanh toán QR chỉ trả cho đúng một đơn

**Lỗi:** `commitSale` chỉ kiểm intent có `status = 'paid_verified'` và đúng số tiền. Nó không kiểm intent có thuộc giỏ hàng này không, cũng không kiểm intent đã được dùng chưa. Probe đã chứng minh: 1 intent 32.000đ trả được cho 2 đơn.

**Test đỏ trước** (thêm vào `test/sync-cloud.test.ts`)
1. Hai đơn khác `clientTxnId` dùng cùng một intent → đơn thứ hai ném `PAYMENT_INTENT_USED`. Kết quả: `orders = 1`, số dòng `payments` có intent đó = 1.
2. Intent có `client_txn_id` khác `cmd.clientTxnId` → ném `PAYMENT_INTENT_MISMATCH`.
3. Chèn SQL trực tiếp dòng `payments` thứ hai cùng `intent_id` → CSDL từ chối.
4. Đám mây nhận 2 sự kiện `order.completed` (giả mạo từ 2 máy) cùng `intent_id`:
   - **vẫn ghi nhận cả hai đơn** (nguyên tắc "quầy báo sự thật"),
   - tạo bất thường `intent_reused` mức `error`,
   - dòng thanh toán thứ hai bị gắn `verification_invalid = true` và không tính vào "chuyển khoản đã xác minh" trong báo cáo.

**Làm**
- `pos.ts`, nhánh `transfer_qr`: kiểm `it.client_txn_id === cmd.clientTxnId`, và `NOT EXISTS (SELECT 1 FROM payments WHERE intent_id = ?)`.
- `pos-sqlite.sql`:
  - thêm `CREATE UNIQUE INDEX IF NOT EXISTS ux_payments_intent ON payments(intent_id) WHERE intent_id IS NOT NULL;`
  - mở rộng `trg_payment_verified_requires_intent` để kiểm thêm intent chưa được dùng.
- `cloud-sim.sql` và `cloud-postgres.sql`: bảng `payments` trên Postgres chia partition nên **không thể** tạo chỉ mục duy nhất toàn cục. Thay vào đó:
  - thêm cột `payment_intents.used_by_order_id uuid UNIQUE`;
  - khi áp dụng đơn, chạy `UPDATE payment_intents SET used_by_order_id = $order WHERE id = $intent AND used_by_order_id IS NULL`;
  - nếu không có dòng nào được cập nhật → bất thường `intent_reused`.
- Thêm `PAYMENT_INTENT_MISMATCH`, `PAYMENT_INTENT_USED` vào bảng mã lỗi `docs/05` mục 6; cập nhật `docs/06` mục 1.

**Xong khi:** 4 test trên xanh; probe gốc của bản kiểm chứng được giữ làm test hồi quy.

---

### T03 — [Bảo vệ] P0-3: quy tắc danh mục thống nhất + thêm nhanh khi mất mạng

**Lỗi:** `docs/01` F-101 nói sửa hàng hóa trên ứng dụng Windows rồi "đẩy lên khi có mạng"; `docs/04` mục 1 nói danh mục chỉ ghi trên đám mây.

**Quy tắc chốt**
- Danh mục (hàng, mã vạch, giá, người dùng, cài đặt) **chỉ ghi qua API đám mây**.
- Màn hình quản trị trên ứng dụng Windows vẫn có, nhưng gọi API, nên cần mạng. Mất mạng thì trả lỗi `CATALOG_REQUIRES_ONLINE`.
- Ngoại lệ duy nhất khi mất mạng: **thêm nhanh** hàng khi quét gặp mã chưa có (quyền `product.quick_add`, thu ngân cần quản lý duyệt).

**Test đỏ trước**
1. `quickAddProduct` với thu ngân, không có người duyệt → `PERMISSION_REQUIRED`. Có PIN quản lý → hàng có `origin = 'quick_add'`, mã vạch tra được ngay, outbox có `product.quick_added`.
2. Mã vạch 13 số sai số kiểm tra → `INVALID_BARCODE`. Mã nội bộ bắt đầu bằng `2` (hàng cân, tự in tem) được chấp nhận.
3. Đám mây áp dụng `product.quick_added`:
   - mã vạch chưa có → tạo hàng với `needs_review = true` và gắn mã;
   - mã vạch đã thuộc hàng khác → **vẫn tạo hàng** (để các đơn bán món đó có chỗ ghi), **không** gắn mã, tạo bất thường `barcode_conflict` mức `warn`.
4. Bán món thêm nhanh khi mất mạng rồi đồng bộ → đơn ghi nhận đúng trên đám mây.

**Làm:** thêm `quickAddProduct` vào `pos.ts`; xử lý sự kiện trong `cloud.ts`; viết hàm `isValidGtin()` vào `util.ts`; sửa câu chữ `docs/01` F-101 và `docs/04` mục 1 cho khớp quy tắc trên; thêm mã lỗi vào `docs/05`.

---

### T04 — [Bảo vệ] Sổ kho một cửa ghi và bất biến

**Mục tiêu:** tồn kho trên đám mây luôn bằng tổng sổ — theo cấu tạo, không phụ thuộc kỷ luật người viết mã.

**Làm**
- `cloud.ts`: tạo hàm duy nhất `postMovement({pid, qtyDelta, valueDelta, kind, refType, refId, refLineId, occurredAt, deviceId, eventId})`. Hàm này ghi `ledger` và cập nhật `stock` **bằng cộng dồn** (`qty = qty + delta`, `value = value + delta`).
- Các hàm giá vốn (`issue`, `receive`, `putBack`, `addAtAverage`) chỉ **tính** `valueDelta` rồi gọi `postMovement`, không tự ghi `stock`.
- Xóa mọi chỗ ghi `stock` bằng giá trị tuyệt đối. Trường hợp kẹp "tồn ≤ 0 thì giá trị = 0" được thực hiện bằng một dòng sổ `cost_variance` có `qtyDelta = 0`, **không** ghi đè.
- `cloud-postgres.sql`:
  - trigger `AFTER INSERT ON stock_ledger` cập nhật `stock_balances` bằng `INSERT ... ON CONFLICT DO UPDATE SET qty_milli = stock_balances.qty_milli + EXCLUDED.qty_milli, inventory_value = ...`;
  - thu hồi quyền `UPDATE` trên `stock_balances` của mọi role ứng dụng.
- `test/helpers.ts`: thêm `expectLedgerConsistent(cloud)` kiểm, với mọi mặt hàng, `stock.qty = Σ ledger.qty_delta` và `stock.value = Σ ledger.value_delta`. Gọi trong `afterEach` ở mọi file test có dùng đám mây.

**Test đỏ trước:** tạm thời ghi đè `stock` trực tiếp trong một test → `expectLedgerConsistent` báo đỏ.

**Xong khi:** toàn bộ test cũ xanh và bất biến được kiểm sau mỗi test.

---

### T05 — [Bảo vệ] P1-4: kiểm kê là mốc, bù sự kiện đến muộn

**Lỗi:** kiểm kê tính chênh lệch theo tồn đám mây "tại lúc đếm". Nếu một đơn bán **xảy ra trước lúc đếm** nhưng **đến đám mây sau khi chốt kiểm kê**, đơn đó bị trừ thêm lần nữa. Kết quả: kho 18, thực tế 19.

**Quy tắc mới:** số đếm đã phản ánh mọi sự kiện có `occurred_at ≤ counted_at`.
- Lưu mốc vào bảng `stock_counts(product_id, counted_at, counted_qty, stocktake_id)`.
- Khi áp dụng bất kỳ biến động nào có `occurred_at ≤ counted_at` của **mốc gần nhất** của mặt hàng đó, gọi `postMovement` hai lần:
  1. ghi chính biến động đó (giữ nguyên doanh thu và giá vốn của đơn),
  2. ghi thêm một dòng bù `kind = 'stocktake_correction'`: `qtyDelta` ngược dấu, `valueDelta` ngược dấu, tham chiếu phiếu kiểm kê.
- Tạo bất thường `late_event_before_count` mức `info`.
- Nâng `stocktake_recomputed` từ `info` lên `warn`.

**Test đỏ trước** (đặt tên test như dưới, số liệu cụ thể)
- Món X tồn đám mây 20.
- Quầy A bán 1 lúc T1 nhưng **chưa đồng bộ**.
- Quầy B đếm X = 19 lúc T2 > T1, chốt kiểm kê và đồng bộ trước.
- Sau đó quầy A đồng bộ.
- Kỳ vọng:
  - tồn đám mây = **19**, cả hai quầy hiển thị 19 sau khi kéo;
  - sổ có: dòng kiểm kê −1, dòng bán −1, dòng bù +1;
  - tổng hao hụt thực của phiếu kiểm kê = 0;
  - `expectLedgerConsistent` xanh.
- Test phụ: sự kiện có `occurred_at > counted_at` thì **không** sinh dòng bù.

**Ghi chú:** `occurred_at` lấy theo đồng hồ máy quầy. Nếu máy đang có bất thường `clock_skew`, đánh dấu thêm `late_event_untrusted_clock` để người xem xét.

---

### T06 — [Bảo vệ] P1-5: câu trả lời Hermes điền số theo tham chiếu có nhãn

**Lỗi:** `checkGrounded` chỉ kiểm con số "có xuất hiện ở đâu đó" trong kết quả công cụ. Câu "Doanh thu 1.254.000đ" vẫn qua dù 1.254.000 là tiền hoàn.

**Thiết kế**
- Công cụ trả về danh sách **fact**: `{ id: 'refunds', label: 'tiền hoàn', value: 1254000, unit: 'vnd' | 'qty' | 'pct' | 'count' | 'days', period_label }`.
- Model **không được viết chữ số**. Model chỉ viết chỗ giữ `{{refunds}}`.
- Bộ dựng câu trả lời thay `{{refunds}}` bằng **cả nhãn lẫn giá trị**, ví dụ "tiền hoàn 1.254.000đ". Nhờ vậy nhãn không thể bị gắn nhầm vào số khác.
- Bộ kiểm duyệt văn bản thô của model, **trước khi** thay chỗ giữ. Câu trả lời bị từ chối nếu có:
  - chữ số ngoài danh sách cho phép (ngày, giờ, số chứng từ, số có trong câu hỏi), hoặc
  - chỗ giữ trỏ tới id không tồn tại.

  Bị từ chối thì cho model trả lời lại 1 lần; vẫn sai thì hiển thị bảng fact gốc.
- Giữ `checkGrounded` cũ làm lớp dự phòng.

**Làm:** thêm `reference-impl/src/answer-render.ts` (bộ dựng và kiểm). Cập nhật `docs/07` mục 3, 5, 7 và `specs/mcp/hermes-tools.json` (định dạng fact).

**Test đỏ trước**
1. Model viết "Doanh thu 1.254.000đ" → bị từ chối.
2. "Tháng 10: {{revenue}}, {{refunds}}." → "Tháng 10: doanh thu 128.450.000đ, tiền hoàn 1.254.000đ."
3. `{{khong_ton_tai}}` → bị từ chối.
4. "đơn HD-Q1-261031-0142 ngày 31/10" → được phép.
5. Định dạng đúng: tiền `1.250.000đ`, phần trăm `18,2%`, hàng cân `1,250 kg`.

---

### T07 — [Bảo vệ] P0-2: RLS đầy đủ trên Postgres

**Lỗi:** 38 bảng nhưng chỉ 4 bảng bật RLS. Các view `v_ai_*` không có `security_invoker`. Hai bảng `daily_*` không có RLS và không có `tenant_id`.

**Làm**
- Thêm job `db` vào CI: `services: postgres:16`, chờ health-check, chạy migration từ `specs/db/cloud-postgres.sql` (nên tách thành `migrations/0001_init.sql`...).
- **Mọi** bảng trong schema `app` có `tenant_id`. Bổ sung cho các bảng đang thiếu: `daily_product_sales`, `daily_store_summary`, `return_lines`, `purchase_receipt_lines`, `stocktake_lines`, `ai_messages`, `ai_tool_calls`...
- Mọi bảng: `ENABLE ROW LEVEL SECURITY` **và** `FORCE ROW LEVEL SECURITY`, với policy theo `tenant_id` (thêm `store_id` nếu bảng có).
- Policy dùng `NULLIF(current_setting('app.tenant_id', true), '')::uuid`. Chưa đặt biến thì ra NULL → 0 dòng (mặc định an toàn).
- View: `CREATE VIEW ... WITH (security_invoker = true)` (cần Postgres 15 trở lên).
- Bảng chia partition: chỉ GRANT trên bảng cha, **không** GRANT trên partition. Có test thử truy vấn thẳng một partition bằng role ứng dụng → bị từ chối.
- Tạo role `app_api`, `app_apply`, `app_ai_ro`, `app_report` trong migration riêng. Mật khẩu lấy từ biến môi trường, không ghi trong file.

**Test đỏ trước** (chạy trong job `db`)
1. **Phủ RLS:** truy vấn `pg_class` tìm mọi bảng thường hoặc bảng partition cha trong schema `app` có `relrowsecurity = false` hoặc `relforcerowsecurity = false` → phải trả 0 dòng. Test này tự bắt mọi bảng thêm về sau mà quên RLS.
2. **Truy vấn chéo:** tạo 2 tenant, mỗi tenant 1 cửa hàng, mỗi bảng ít nhất 1 dòng. Với role `app_api`, đặt `app.tenant_id` của tenant A rồi `SELECT` mọi bảng và mọi view → 0 dòng thuộc B.
3. **Không đặt biến tenant** → mọi bảng trả 0 dòng.
4. Role `app_ai_ro`: chỉ `SELECT` được view `v_ai_*` và `INSERT drafts`; mọi thao tác khác bị từ chối.

---

### T08 — [Bảo vệ] Monorepo và lõi trên better-sqlite3

Làm theo `docs/12` nhiệm vụ E1 + E2.
- Chuyển `reference-impl/src` thành `packages/domain` (tiền, phân bổ, hoàn, mã lỗi, kiểu sự kiện; không I/O) và `packages/pos-core` (schema, migration, `PosStore`).
- Thay `node:sqlite` bằng `better-sqlite3`, giữ đúng các PRAGMA: `WAL`, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout`.
- **Toàn bộ test hiện có chạy lại không sửa giá trị kỳ vọng**, kể cả test giết tiến trình, trên cả hai hệ điều hành.

### T09 — [Bảo vệ] API đồng bộ và bộ áp dụng sự kiện trên Postgres

Làm theo `docs/12` E3 + E4; giao thức theo `docs/04` và `specs/api/openapi.yaml`.
- Mỗi sự kiện áp dụng trong 1 giao dịch.
- Tuần tự theo cửa hàng bằng `pg_advisory_xact_lock(hash(store_id))`.
- Chống trùng bằng `event_id`; đúng thứ tự theo `device_seq`.
- Chuyển các test trong `sync-cloud.test.ts` sang chạy với API + Postgres thật.
- Thêm test cắt mạng chạy hằng đêm bằng toxiproxy (AT-03).

### T10 — [Bảo vệ] Ghép máy và token thiết bị

Theo `docs/08` mục 2:
- Mã ghép 8 ký tự, hiệu lực 15 phút, dùng 1 lần.
- Token thiết bị lưu bằng Windows DPAPI; đám mây chỉ lưu băm.
- Thu hồi máy → đẩy dữ liệu bị từ chối với `DEVICE_NOT_AUTHORIZED`, nhưng quầy **vẫn bán**.

### T11 — Khung Electron

Theo `docs/02` mục 2:
- Tiến trình main **sở hữu kết nối ghi CSDL**.
- Renderer chỉ gọi IPC có kiểu (`commitSale`, `createReturn`, ...).
- Đồng bộ chạy ở utility process với kết nối riêng.
- Bản cài đặt Windows (chứng thư ký mã do bạn cung cấp — xem mục 4).

### T12 — Màn hình thu ngân

- Chuyển từ `prototype/thu-ngan.html` sang React trong renderer; giữ bố cục, phím tắt, câu chữ.
- Máy quét dạng bàn phím: chuỗi phím < 50 ms/phím kết thúc bằng Enter.
- In ESC/POS qua hàng đợi `print_jobs`; lỗi in không ảnh hưởng đơn.
- **Khởi động lại:** nếu đơn cuối có lệnh in `queued` chưa in → hiện "Đơn HD-… đã được lưu trước khi tắt máy nhưng chưa in. In bill?" (AT-47).
- Đạt AT-04, AT-07, AT-08, AT-09.

### T13 — Ca và chốt ca

Theo `docs/05` mục 3:
- Đếm tiền theo mệnh giá.
- **Đếm mù:** chỉ hiện quỹ dự kiến sau khi thu ngân đã xác nhận số đếm.
- In phiếu chốt ca.
- Chênh lệch → bất thường `cash_discrepancy`.
- Thu/chi quỹ có lý do; thu ngân cần quản lý duyệt.

### T14 — Mục Hàng hóa & tồn kho

- **Danh sách:** tìm theo tên (gõ không dấu được), mã hàng, mã vạch. Lọc: Tất cả / Sắp hết (số ngày đủ bán < 3) / Hết / **Âm kho**.
- **Cột:** mã, tên, nhóm, giá bán, giá vốn bình quân (chỉ khi có quyền `product.view_cost`), tồn, số ngày đủ bán (tốc độ bán 28 ngày), trạng thái.
- **Bấm một dòng → Thẻ kho:** mọi biến động lấy từ sổ, gồm thời gian, số chứng từ, loại, thay đổi, tồn sau biến động, người làm, quầy. Tồn sau dòng cuối phải bằng tồn hiện tại (test).
- **Thêm/sửa hàng:** gọi API đám mây (quy tắc T03). Mất mạng → báo `CATALOG_REQUIRES_ONLINE` và gợi ý "Thêm nhanh". Mã vạch kiểm bằng `isValidGtin`.
- **Mọi con số** (tồn, giá vốn, số ngày đủ bán) do lõi hoặc API tính. Giao diện **không** tự tính.

### T15 — Mục Nhập hàng

- **Danh sách phiếu nhập:** số PN, ngày, nhà cung cấp, tổng tiền, trạng thái (nháp / đã ghi sổ / hủy), người lập, người duyệt.
- **Tạo phiếu:**
  - chọn nhà cung cấp; quét hoặc tìm để thêm dòng; quét mã thùng thì quy đổi số lượng;
  - giá nhập mặc định = giá nhập gần nhất;
  - cột xem trước "giá vốn BQ sau nhập" do lõi tính;
  - phiếu nháp tự lưu.
- **Ghi sổ:** quyền `receipt.post` (thủ kho cần quản lý nhập PIN). Phiếu đã ghi sổ bị khóa. Sửa sai bằng phiếu điều chỉnh, không sửa phiếu.
- **Test:** nhập 10 cái giá 10.000đ + 10 cái giá 13.000đ → giá vốn bình quân 11.500đ; bán hết → giá trị tồn = 0 (giống test lõi hiện có, chạy qua giao diện/IPC).

### T16 — Mục Kiểm kê

- **Tạo phiếu theo phạm vi:** tất cả, một nhóm hàng, hoặc danh sách món.
- **Đếm mù mặc định:** ẩn tồn hệ thống khi đếm. Mỗi lần nhập số đếm, lưu kèm tồn hệ thống **tại lúc đếm** và thời điểm đếm.
- **Quầy vẫn bán** trong lúc kiểm kê.
- **Chốt:** quyền `stocktake.post`. Trước khi chốt hiện bảng chênh lệch (số lượng; giá trị nếu có quyền xem giá vốn). Món chưa đếm không bị điều chỉnh và được cảnh báo.
- Cảnh báo nếu còn quầy chưa đồng bộ trước khi chốt.
- Đạt AT-15 qua giao diện; kịch bản đến muộn của T05 cho kết quả đúng.

### T17 — Mục Thống kê

**Kỳ:** Hôm nay / 7 ngày / 30 ngày / Tháng này / Tùy chọn, theo giờ Việt Nam, tuần bắt đầu thứ Hai. Có so sánh kỳ trước cùng độ dài.

**Năm thẻ:**

| Thẻ | Nội dung | Quyền |
|---|---|---|
| Tổng quan | Doanh thu, tiền hoàn, doanh thu thuần, số đơn, giá trị TB/đơn, lãi gộp và biên (ghi rõ "chưa trừ chi phí vận hành"); biểu đồ theo ngày (theo giờ nếu chọn Hôm nay); cơ cấu thanh toán, tách chuyển khoản đã xác minh và xác nhận tay | `report.sales`; lãi gộp cần `report.profit` |
| Mặt hàng | Xếp theo số lượng / doanh thu / lãi gộp; kèm tồn và số ngày đủ bán | `report.sales` |
| Nhập – xuất – tồn | Mỗi món: tồn đầu, nhập, bán, khách trả, hủy đơn, điều chỉnh/kiểm kê, tồn cuối; **cột kiểm "đầu + biến động = cuối"** | `report.inventory` |
| Ca | Đầu ca, tiền mặt bán, hoàn, thu/chi, dự kiến, đếm, chênh lệch | `report.sales` |
| Bất thường | Tồn âm, chênh quỹ, sửa giá, hủy đơn, trả vượt, chuyển khoản chưa xác minh, intent dùng lại, xung đột mã vạch | `report.sales` |

- Định nghĩa số liệu theo `docs/03` mục 6. **Mọi con số do API tính**; giao diện chỉ hiển thị.
- Xuất CSV/Excel từng thẻ. CSV có BOM UTF-8 để Excel đọc đúng tiếng Việt. File xuất cũng che cột theo quyền.

**Test bắt buộc**
- Doanh thu thuần = tổng đơn hoàn tất − tiền hoàn: lệch 0 đồng (AT-24).
- Nhập – xuất – tồn: mọi món có đầu + biến động = cuối = tồn hiện tại khi kỳ kết thúc lúc này.
- Quản lý không thấy cột lãi gộp ở cả màn hình lẫn file xuất.

### T18 — E2E cho Electron

Playwright cho Electron chạy trên runner `windows-latest`. Máy in giả lập bằng một cổng ghi ra file. Bốn kịch bản:
1. Quét 3 món → tiền mặt → bill được ghi ra → đồng bộ lên đám mây giả lập.
2. Lập phiếu nhập → ghi sổ có PIN quản lý → tồn và giá vốn đúng.
3. Kiểm kê một nhóm → chốt → tồn điều chỉnh đúng.
4. Thống kê ngày khớp tổng các đơn vừa bán.

### T19–T21

- **T19** sao lưu/khôi phục và epoch theo `docs/04` mục 6, `docs/08` mục 6.
- **T20** cập nhật tự động có chữ ký, không cập nhật khi đang mở ca.
- **T21** chuẩn bị cho tìm kiếm sản phẩm sau này. **Chỉ** thêm schema và kiểm tra, chưa có tính năng cho người mua:
  - kiểm số kiểm tra mã vạch khi nhập hàng hóa;
  - tọa độ cửa hàng;
  - cờ `publish_consent` theo cửa hàng và theo món, mặc định tắt.

---

## 4. Việc của bạn (Devin không làm được hoặc không nên làm)

| Việc | Khi nào |
|---|---|
| Bật branch protection cho `main`: bắt buộc CI xanh + 1 người duyệt, cấm force push | Ngay sau T01 |
| Điền tên GitHub của người duyệt vào `CODEOWNERS` | T01 |
| Đọc từng dòng các PR [Bảo vệ] (mục 7) | Mỗi PR |
| Mua chứng thư ký mã ứng dụng Windows | Trước T11 |
| Mua 1–2 máy in bill, 1 máy quét, 1 máy in tem để thử | Trước T12 |
| Mở tài khoản thử payOS, MISA meInvoice; hỏi giá hóa đơn theo số lượng | Trước G2 |
| Chọn cửa hàng thí điểm (ưu tiên các tiệm gần nhau) | Trước khi chạy song song |

---

## 5. Mẫu tin nhắn giao một thẻ cho Devin

```text
Làm thẻ T0X trong docs/14-huong-dan-devin.md của repo ban-le-hermes.
Tuân thủ mục 1 "Quy tắc chung" của tài liệu đó.
Bắt đầu bằng commit test đỏ theo mục "Test đỏ trước" của thẻ, chạy và dán kết quả đỏ vào mô tả PR.
Sau đó sửa cho xanh, chạy toàn bộ cổng kiểm tra, cập nhật tài liệu liên quan, mở PR theo mẫu.
Không merge. Nếu gặp điểm mâu thuẫn với docs/00 hoặc thẻ chưa rõ, dừng lại và hỏi.
```

---

## 6. Mẫu mô tả PR (đặt vào `.github/pull_request_template.md`)

```markdown
## Thẻ
T0X — <tên thẻ>

## Thay đổi
- ...

## Bằng chứng
- [ ] Commit test đỏ: <link> — kết quả đỏ: <dán>
- [ ] Toàn bộ test xanh trên ubuntu và windows (link CI)
- [ ] Tài liệu đã cập nhật: <file>

## Chạm vùng [Bảo vệ]?
- [ ] Không
- [ ] Có: <file> — người duyệt chính cần đọc từng dòng

## Rủi ro còn lại
- ...
```

**Danh sách người duyệt kiểm (với PR [Bảo vệ])**
- [ ] Có phép tính tiền nào không đi qua `money.ts` / `mulDiv*`?
- [ ] Mọi ghi chứng từ có nằm trong **một** giao dịch cùng outbox và nhật ký?
- [ ] Kiểm quyền và PIN có nằm **ngoài** giao dịch?
- [ ] Có đường nào tạo đơn không qua `client_txn_id`, hay ghi `provider_verified` không qua intent đã xác minh **và chưa dùng**?
- [ ] Có chỗ nào ghi số dư tồn bằng giá trị tuyệt đối thay vì qua `postMovement`?
- [ ] Bộ áp dụng sự kiện có chống trùng theo `event_id`, đúng thứ tự `device_seq`, và **gắn cờ** thay vì từ chối sự thật nghiệp vụ?
- [ ] Bảng/view mới có RLS (test phủ RLS có bắt được không)?
- [ ] Giá trị kỳ vọng trong test do người tính, hay chỉ chép từ kết quả mã chạy ra? Thử đảo ngược phần sửa: test có đỏ lại không?
- [ ] Có log lộ PIN/token/khóa?

---

## 7. Vùng [Bảo vệ] (đưa vào `.github/CODEOWNERS`)

```text
# Thay @nguoi-duyet bằng tên GitHub của người duyệt chính
/reference-impl/src/money.ts        @nguoi-duyet
/reference-impl/src/util.ts         @nguoi-duyet
/reference-impl/src/pos.ts          @nguoi-duyet
/reference-impl/src/cloud.ts        @nguoi-duyet
/reference-impl/src/sync.ts         @nguoi-duyet
/reference-impl/src/payos.ts        @nguoi-duyet
/reference-impl/src/permissions.ts  @nguoi-duyet
/reference-impl/src/audit.ts        @nguoi-duyet
/reference-impl/src/grounding.ts    @nguoi-duyet
/reference-impl/src/answer-render.ts @nguoi-duyet
/reference-impl/test/               @nguoi-duyet
/specs/db/                          @nguoi-duyet
/specs/permissions/                 @nguoi-duyet
/specs/mcp/                         @nguoi-duyet
/packages/domain/                   @nguoi-duyet
/packages/pos-core/                 @nguoi-duyet
/packages/db-cloud/                 @nguoi-duyet
/apps/api/src/sync/                 @nguoi-duyet
/apps/worker/src/apply/             @nguoi-duyet
/apps/ai-gateway/                   @nguoi-duyet
/apps/retail-mcp/                   @nguoi-duyet
/.github/                           @nguoi-duyet
```

Ngoài các vùng trên — giao diện, in ấn, xuất file, nhập file (phần đọc và ánh xạ cột), script, tài liệu, dữ liệu mẫu — Devin được làm chỉ cần CI xanh và bạn lướt diff.