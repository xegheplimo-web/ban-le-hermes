# 06 · Thanh toán và hóa đơn điện tử

Hai việc **tách hẳn nhau**: in bill ≠ phát hành hóa đơn điện tử; hiện mã QR ≠ đã nhận tiền.

## 1. Phương thức thanh toán và mức bằng chứng

| Phương thức | `verification` | Bằng chứng | Khi mất mạng | Giai đoạn |
|---|---|---|---|---|
| Tiền mặt | `cash` | Tiền trong két, đối chiếu khi chốt ca | Được | G1 |
| Chuyển khoản QR | `provider_verified` | Webhook payOS đúng chữ ký, khớp `orderCode` và số tiền | **Không** (cần đám mây nhận webhook) | G2 |
| Chuyển khoản xác nhận tay | `manager_attested` | Quản lý nhập PIN, chịu trách nhiệm; vào danh sách đối soát | Được | G1 |
| Thẻ (máy cà thẻ riêng) | `card_slip` | Số hóa đơn trên phiếu máy cà thẻ | Được | G1 |

Bất biến (AT-20): **không dòng thanh toán nào có `provider_verified` nếu không có ý định thanh toán `paid_verified` đúng số tiền** — chặn ở mã nguồn và bằng trigger `trg_payment_verified_requires_intent` trong CSDL quầy. Xác nhận tay chỉ do quản lý/chủ (trigger `trg_payment_attest_requires_manager`) và đơn mang trạng thái `paid_manual` — không bao giờ lẫn với "đã xác minh".

## 2. Luồng QR qua payOS (G2)

```mermaid
sequenceDiagram
  participant Q as Quầy
  participant A as API
  participant P as payOS
  participant K as Ngân hàng khách
  Q->>A: POST /v1/payments/intents {client_txn_id, amount}
  A->>P: tạo link thanh toán (orderCode = số từ sequence)
  P-->>A: chuỗi QR, checkoutUrl
  A-->>Q: intent {id, qr_payload, expires_at}
  Q->>Q: hiện QR + số tiền + đếm ngược; lưu intent cục bộ
  K->>P: khách quét và chuyển khoản
  P->>A: webhook {code, data, signature}
  A->>A: xác minh chữ ký HMAC-SHA256 trên data; lưu nguyên văn payment_webhooks
  A->>A: khớp orderCode + số tiền → intent = paid_verified
  Q->>A: GET /v1/payments/intents/{id}?wait=25 (long-poll)
  A-->>Q: paid_verified, provider_ref
  Q->>Q: commitSale(payment transfer_qr, intent_id) — cùng client_txn_id
```

### Xác minh chữ ký (đã cài đặt mẫu: `reference-impl/src/payos.ts`)

Theo tài liệu payOS cho luồng thanh toán: chỉ ký object `data`; sắp khóa theo bảng chữ cái; nối `key=value` bằng `&`; giá trị null/undefined thành chuỗi rỗng; mảng thì sắp khóa từng phần tử rồi JSON hóa; HMAC-SHA256 với checksum key; so với `signature`. Luồng chi hộ (payouts) dùng cách ký khác — không dùng chung hàm. **Khi tích hợp thật phải đối chiếu lại tài liệu payOS phiên bản hiện hành** (`docs/13`).

### Các tình huống

| Tình huống | Xử lý |
|---|---|
| Webhook sai chữ ký | Không đổi trạng thái; lưu nguyên văn; bất thường `webhook_bad_signature` |
| Sai số tiền | Không xác minh; bất thường `payment_amount_mismatch` (lỗi) |
| Webhook gửi lặp | Trả kết quả cũ (`DUPLICATE`) |
| Quầy mất mạng sau khi khách đã chuyển | Khách đưa màn hình chuyển khoản → quản lý xác nhận tay (`paid_manual`); khi có mạng, đối soát khớp intent đã `paid_verified` với đơn |
| Khách chuyển rồi lại trả tiền mặt | Intent `paid_verified` không gắn đơn nào → đối soát liệt kê `payment_without_order` để hoàn tiền (test đã có) |
| Thu ngân hủy QR, tiền về muộn | `paid_after_cancel` → cần hoàn |
| Ứng dụng quầy tắt giữa lúc chờ | Mở lại thấy giỏ (`cart_draft`) + intent cùng `client_txn_id` → hỏi đám mây trạng thái → hoàn tất đơn |
| Quá thời gian chờ (mặc định 10 phút) | Intent `expired`; thu ngân chọn phương thức khác |

### Đối soát (job hằng giờ và cuối ngày)

1. Chuyển khoản xác nhận tay (`manager_attested`) chưa khớp giao dịch ngân hàng nào → danh sách cho chủ.
2. Tiền về không gắn đơn → danh sách hoàn tiền.
3. Đơn hủy có thanh toán không phải tiền mặt → danh sách hoàn tiền ngân hàng.
4. Tổng `provider_verified` trong ngày khớp tổng giao dịch payOS báo (khi có API đối soát).

## 3. Hóa đơn điện tử (G2)

### Bối cảnh pháp lý (cần kế toán xác nhận trước khi chốt)

Theo bài tóm tắt của MISA về Nghị định 70/2025/NĐ-CP (sửa đổi Nghị định 123/2020): **hộ, cá nhân kinh doanh có doanh thu từ 1 tỷ đồng/năm trở lên** dùng hóa đơn điện tử **khởi tạo từ máy tính tiền** có kết nối chuyển dữ liệu với cơ quan thuế; áp dụng từ **01/06/2025**. Nhiều minimart trong nhóm khách mục tiêu thuộc diện này.

Những điểm **chưa xác minh được** và phải hỏi nhà cung cấp hóa đơn + kế toán trước khi viết code: cách sinh mã hóa đơn khi quầy mất mạng, thời hạn chuyển dữ liệu lên cơ quan thuế, có bắt buộc phát hành cho mọi đơn không, cách xử lý hóa đơn khi khách trả một phần hàng (xem `docs/13`).

### Thiết kế không phụ thuộc vào các chi tiết còn mở

```mermaid
flowchart LR
  O["Đơn completed"] --> D{"invoice_policy<br/>hoặc khách yêu cầu"}
  D -->|"cần"| R["invoice_requests (quầy)<br/>status = queued"]
  R -->|"có mạng"| W["Worker đám mây<br/>khóa chống trùng = invoice id"]
  W --> M["MISA meInvoice API"]
  M -->|"thành công"| I["issued: số HĐ, mã, mã tra cứu"]
  M -->|"lỗi"| F["failed → thử lại lùi dần<br/>quá 24h: báo đỏ cho chủ/kế toán"]
  I --> B["Quầy kéo về; in lại bill có mã tra cứu nếu khách cần"]
```

- **Lớp tích hợp tách riêng** (`InvoiceProvider` interface: `issue`, `getStatus`, `cancel`, `replace`, `adjust`) — đổi nhà cung cấp không sửa nghiệp vụ.
- **Chống phát hành trùng**: mỗi đơn tối đa một hóa đơn đang hiệu lực (chỉ mục duy nhất có điều kiện trong Postgres) + gửi khóa chống trùng sang nhà cung cấp; trước khi thử lại luôn hỏi trạng thái theo khóa đó.
- **Bill in ngay** không chờ hóa đơn. Bill ghi "Hóa đơn điện tử: tra cứu tại … mã …" nếu đã có, hoặc "đang phát hành" nếu chưa.
- **Trả hàng sau khi đã có hóa đơn**: tạo yêu cầu điều chỉnh/thay thế, **không tự động** — kế toán hoặc chủ xác nhận (AT-37).
- **Môi trường thử của nhà cung cấp** là điều kiện để bắt đầu G2.

### Trường dữ liệu cần cho hóa đơn

Đã có sẵn trong mô hình: tên hàng tại thời điểm bán (`name_snapshot`), đơn vị, số lượng, đơn giá thực bán, chiết khấu từng dòng, tổng; thông tin người mua (nếu khách yêu cầu) lưu ở `invoice_requests.buyer_json`. Thuế suất theo mặt hàng (nếu cần) thêm vào `products` ở G2 sau khi kế toán xác nhận.

## 4. In bill

- ESC/POS, khổ 58/80 mm; mẫu: tên cửa hàng, địa chỉ, số HD, giờ, thu ngân, dòng hàng, giảm giá, tổng, tiền khách đưa, tiền thối, phương thức, dòng hóa đơn điện tử (nếu có), "Cảm ơn quý khách".
- In lại có chữ "BẢN IN LẠI" và lần in thứ mấy (chống dùng bill in lại để trả hàng hai lần — trả hàng luôn kiểm theo số HD trong CSDL, không theo tờ bill).
