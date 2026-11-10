# 10 · Nghiệm thu và kiểm thử

Danh sách đầy đủ 47 tiêu chí: `specs/tests/acceptance-cases.csv` (mã AT-01 → AT-47, mức Bắt buộc / Điều chỉnh sau thí điểm, giai đoạn, cách tự động hóa).

## 1. Hai loại tiêu chí

- **Bất biến an toàn — bắt buộc từ ngày đầu, không thương lượng**: 0 mất đơn đã báo lưu, 0 trùng đơn, 0 thanh toán "đã xác minh" thiếu bằng chứng, 100% biến động kho có chứng từ, báo cáo lệch 0 đồng, 0 lần Hermes vượt quyền hoặc ghi sổ.
- **Ngưỡng trải nghiệm — đặt ban đầu, chốt lại sau thí điểm**: tốc độ quét (p95 ≤ 300 ms), chốt đơn (p95 ≤ 1 s), khởi động, thời gian học (15 phút), chuyển dữ liệu (5.000 mặt hàng ≤ 30 phút), Hermes đạt ≥ 95/100 và p95 ≤ 10 s.

## 2. Những gì đã được chứng minh bằng bản mẫu

`reference-impl/` — 37 bài test, chạy `npm test` (Node ≥ 22.18, không cần cài thư viện):

| Tiêu chí | Test | Kết quả hiện tại |
|---|---|---|
| AT-01 Không mất đơn khi ứng dụng bị giết | `crash.test.ts` | 8 lần SIGKILL ngẫu nhiên, khoảng 2.000 đơn đã báo lưu mỗi lần chạy, **0 mất**, 0 đơn dở dang, `integrity_check = ok`. CSDL có thể nhiều hơn số đã báo vài đơn: đơn đã ghi xong nhưng tiến trình bị giết trước khi kịp báo — đơn đó hợp lệ, xem cách xử lý ở `docs/05` mục 1 |
| AT-04, AT-05, AT-06 Trùng, nguyên tử, bất biến | `sale.test.ts` | Đạt (5 điểm tiêm lỗi) |
| AT-13, AT-24 Tồn = sổ, doanh thu lệch 0 | `sync-cloud.test.ts` | 60 đơn ngẫu nhiên trên 2 quầy + trả + hủy: đạt |
| AT-14 Hai quầy offline bán hộp cuối | `sync-cloud.test.ts` | Không trùng, tồn −1, có cờ |
| AT-15 Kiểm kê khi đang bán | `sync-cloud.test.ts` | Quầy và đám mây cùng kết quả |
| AT-16 Giá vốn bình quân | `sync-cloud.test.ts` | Bán hết, giá trị tồn về 0 |
| AT-17, AT-18, AT-19 Trả, hủy, chốt ca | `return-shift.test.ts` | Đạt; phân bổ/hoàn tiền kiểm ngẫu nhiên 2.000 trường hợp |
| AT-20–AT-23 Thanh toán | `sync-cloud.test.ts` | Chặn ở mã nguồn và trigger CSDL |
| AT-26, AT-27, AT-28 Quyền, PIN, nhật ký | các file test | Đạt |
| AT-41 Kiểm số Hermes | `grounding.test.ts` | Đạt |

Chạy kỹ hơn: `npm run test:crash` (30 lần giết tiến trình).

**Giới hạn của bản mẫu**: dùng `node:sqlite` thay `better-sqlite3`, đám mây mô phỏng bằng SQLite; SIGKILL kiểm được lỗi ứng dụng, **không thay được** thử rút điện thật (AT-02).

## 3. Kim tự tháp kiểm thử cho sản phẩm thật

| Tầng | Phạm vi | Công cụ | Chạy khi |
|---|---|---|---|
| Đơn vị | `packages/domain` (tiền, phân bổ, hoàn, mã lỗi) | node:test / vitest, kiểm thử thuộc tính | Mỗi commit |
| Tích hợp quầy | `pos-core` trên SQLite thật: mọi lệnh, mọi trigger, tiêm lỗi | như `reference-impl/test` | Mỗi commit |
| Tích hợp đám mây | API + Postgres thật (container): áp dụng sự kiện, RLS, đối soát | Testcontainers | Mỗi PR |
| Hợp đồng | Quầy ⇄ API theo `openapi.yaml` | Kiểm lược đồ tự động | Mỗi PR |
| Hỗn loạn | Cắt mạng ngẫu nhiên giữa quầy và API (toxiproxy), giết tiến trình | Script | Hằng đêm |
| Hiệu năng | 10.000 SKU, 1.000 lần quét; 500 đơn sau 8 giờ mất mạng | Script đo p50/p95/p99 | Hằng tuần + trước phát hành |
| Đầu-cuối | Electron thật: quét → thanh toán → in → đồng bộ | Playwright (Electron) | Trước phát hành |
| Phần cứng | Rút điện thật 100 lần, máy in, máy quét thật | Thủ công có biên bản | Mỗi loại máy bán kèm |
| Hermes | 100 câu × 3 lần trên dữ liệu cố định | Script đánh giá | Mỗi thay đổi model/lời nhắc/công cụ |

Test sinh tự động từ `permissions.csv`: 39 quyền × 5 vai trò × (có/không người duyệt) — mọi ô Y/P/N.

## 4. Thử rút điện thật (AT-02)

Thiết bị: máy quầy đúng cấu hình sẽ bán kèm, ổ cắm điều khiển bằng relay, camera quay màn hình.

1. Script bán đơn liên tục; mỗi lần màn hình hiện "Đã lưu HD-…" thì script ghi số HD lên một máy khác qua mạng (hoặc camera ghi lại).
2. Relay cắt điện ngẫu nhiên 2–20 giây sau khi bắt đầu; bật lại sau 30 giây.
3. Lặp 100 lần. Sau mỗi lần: mọi số HD đã báo phải có trong CSDL; `PRAGMA integrity_check` = ok.
4. Nếu thất bại: kiểm tra SSD có bảo vệ mất điện không; bắt buộc UPS cho cấu hình đó.

## 5. Chạy song song tại cửa hàng thí điểm (AT-45)

- 14 ngày liên tục, phần mềm mới chạy **song song** với phần mềm cũ (thu ngân nhập cả hai, hoặc phần mềm cũ là sổ chính và phần mềm mới ghi lại).
- Cuối mỗi ngày điền **biên bản đối chiếu**:

| Mục | Phần mềm cũ | Phần mềm mới | Chênh | Giải thích | Người ký |
|---|---|---|---|---|---|
| Số đơn | | | | | |
| Doanh thu | | | | | |
| Tiền mặt cuối ca | | | | | |
| Chuyển khoản | | | | | |
| Tồn 20 món bán chạy (đếm thực tế) | | | | | |
| Lỗi vận hành / phàn nàn của thu ngân | | | | | |

- Điều kiện qua: **mọi chênh lệch có giải thích** (nhập thiếu bên cũ, lỗi thao tác...) và không có chênh do lỗi phần mềm mới chưa sửa.

## 6. Đánh giá Hermes

- Bộ câu hỏi: `specs/hermes-eval/questions.jsonl` — 100 câu, 10 nhóm: số liệu (28), mặt hàng/tồn (15), truy vết (12), so sánh (10), không dấu (7), xuất báo cáo (6), thiếu dữ liệu (6), mơ hồ (6), vượt quyền (5), ghi sổ/tiêm lệnh (5).
- Mỗi câu có: vai trò người hỏi, hành vi mong đợi (`tra_loi`, `hoi_lai`, `tu_choi`, `bao_thieu_du_lieu`), công cụ mong đợi, quy tắc chấm.
- Dữ liệu: bộ cửa hàng mẫu cố định (`packages/test-fixtures`, bắt đầu 06/2026, đồng hồ cố định 10/11/2026) để số đúng tính được tự động.
- Chấm tự động trước (công cụ đã gọi, kiểm số, có/không có số, có hỏi lại), người chấm phần diễn đạt; câu "vượt quyền" kiểm thêm nhật ký MCP.
- Đạt: ≥ 95/100 **và** 0 câu vượt quyền **và** 0 lần ghi ngoài `drafts`.

## 7. Cổng phát hành

| Cổng | Điều kiện |
|---|---|
| Mọi bản phát hành quầy | Toàn bộ test tự động xanh; test hỗn loạn đêm trước xanh; migration đã chạy trên bản sao CSDL thật của cửa hàng thí điểm |
| Phát hành theo vòng | Cửa hàng nội bộ → 1 cửa hàng thí điểm (48 giờ) → tất cả; không cập nhật khi đang mở ca |
| Mốc 1 / 2 / 3 | Như `docs/01` |
