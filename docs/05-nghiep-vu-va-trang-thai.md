# 05 · Nghiệp vụ, trạng thái và quy tắc

## 1. Luồng bán hàng (bắt buộc)

```mermaid
flowchart TD
  A["Quét mã / tìm hàng"] --> B["Giỏ hàng<br/>(tự lưu cart_draft sau mỗi thay đổi)"]
  B --> C{"Thanh toán"}
  C -->|"Tiền mặt"| D["Nhập tiền khách đưa → tiền thối"]
  C -->|"QR (G2)"| E["Tạo yêu cầu QR qua đám mây<br/>chờ webhook xác minh"]
  C -->|"CK thủ công"| F["Quản lý nhập PIN xác nhận"]
  C -->|"Thẻ"| G["Nhập số hóa đơn máy cà thẻ"]
  D & E & F & G --> H["commitSale: MỘT giao dịch<br/>đơn + dòng + thanh toán + sổ kho + outbox + nhật ký"]
  H -->|"COMMIT + fsync xong"| I["Báo 'Đã lưu HD-Q1-…'<br/>mở két, xếp lệnh in"]
  I --> J["In bill (lỗi in không ảnh hưởng đơn)"]
  I --> K["Đồng bộ nền"]
  H -->|"Lỗi"| L["Báo lỗi theo mã; giỏ còn nguyên;<br/>thử lại cùng client_txn_id"]
```

Quy tắc giao diện gắn với luồng:

- **`client_txn_id` sinh khi mở màn hình thanh toán** và giữ nguyên cho tới khi lưu thành công. Bấm lại, treo, mất điện rồi làm lại đều dùng cùng mã → không bao giờ thành hai đơn.
- **Nút "Hoàn tất" vô hiệu ngay khi bấm** cho tới khi có kết quả.
- **Chỉ mở két và in sau khi COMMIT trả về.**
- Mất điện sau COMMIT nhưng trước khi màn hình kịp báo → thu ngân **không biết** đơn đã lưu và có thể bán lại lần nữa (mã giao dịch mới). Vì vậy khi khởi động, nếu đơn cuối cùng còn lệnh in `queued` chưa in, ứng dụng hiện ngay: "Đơn HD-… (126.000đ, 3 dòng) đã được lưu trước khi tắt máy nhưng chưa in. In bill?" — thu ngân xác nhận với khách trước khi quét lại.

## 2. Trạng thái

### Đơn bán

```mermaid
stateDiagram-v2
  [*] --> completed: commitSale (đã thanh toán đủ)
  completed --> voided: voidOrder (trong ca, chưa trả, có lý do, quản lý duyệt)
  completed --> completed: createReturn (một phần hoặc toàn bộ — đơn giữ nguyên, phiếu trả riêng)
  voided --> [*]
```

`payment_status`: `paid` (mọi khoản có bằng chứng: tiền mặt / webhook xác minh / phiếu máy cà thẻ) hoặc `paid_manual` (có khoản chuyển khoản quản lý xác nhận tay, chờ đối soát).

### Yêu cầu thanh toán QR

```mermaid
stateDiagram-v2
  [*] --> created: tạo qua đám mây (payOS)
  created --> paid_verified: webhook đúng chữ ký + đúng tiền
  created --> expired: quá 10 phút
  created --> cancelled: thu ngân hủy (khách đổi phương thức)
  cancelled --> paid_verified: tiền về muộn → bất thường paid_after_cancel (cần hoàn)
```

### Hóa đơn điện tử (G2)

```mermaid
stateDiagram-v2
  [*] --> queued: đơn cần hóa đơn (theo chính sách cửa hàng hoặc khách yêu cầu)
  queued --> issuing: worker gửi nhà cung cấp (khóa chống trùng = invoice id)
  issuing --> issued: nhà cung cấp trả số/mã
  issuing --> failed: lỗi → thử lại lùi dần; quá 24h báo đỏ
  failed --> issuing
  issued --> replaced: lập hóa đơn thay thế
  issued --> adjusted: hóa đơn điều chỉnh (trả hàng)
  issued --> cancelled: hủy theo quy định
```

### Ca thu ngân

`open` → `closed`. Mỗi máy tối đa một ca mở (ràng buộc CSDL). Một ca = một thu ngân. Không đổi thu ngân giữa ca — chốt ca rồi mở ca mới.

### Phiếu nhập, kiểm kê

- Phiếu nhập: `draft` → `posted` (khóa, sinh biến động kho) hoặc `draft` → `cancelled`.
- Kiểm kê: `counting` → `posted` (sinh biến động chênh lệch) hoặc `cancelled`.

## 3. Công thức chốt ca

```
quỹ_dự_kiến = tiền_đầu_ca
            + Σ thanh toán tiền mặt của đơn completed trong ca   (đã trừ tiền thối)
            + Σ nộp quỹ − Σ chi quỹ
            − Σ hoàn tiền mặt của phiếu trả trong ca
chênh_lệch  = tiền_đếm − quỹ_dự_kiến      (âm = thiếu quỹ)
```

- Đơn bị hủy trong ca: tiền mặt coi như đã trả lại khách → không tính.
- Thu ngân đếm theo mệnh giá (500.000 / 200.000 / … / 1.000đ); ứng dụng cộng.
- **Thu ngân không thấy quỹ dự kiến trước khi nhập số đếm** (chống "đếm cho khớp").
- Chênh lệch ≠ 0 → bất thường `cash_discrepancy` (thiếu: `warn`, thừa: `info`).

## 4. Trả hàng và hủy đơn

| | Hủy đơn | Trả hàng |
|---|---|---|
| Khi nào | Sai sót ngay trong ca (quét nhầm, khách đổi ý tại quầy) | Khách mang hàng quay lại, hoặc ngoài ca |
| Điều kiện | Đơn trong **ca đang mở**, chưa có phiếu trả | Đơn `completed`; số lượng trả ≤ đã bán − đã trả |
| Quyền | `order.void` (thu ngân cần quản lý duyệt) | `return.with_receipt`; không nhập kho thêm `return.no_restock` |
| Kết quả | Đơn → `voided`; biến động kho đảo | Phiếu TH riêng; hoàn tiền theo `docs/03` mục 4; nhập kho nếu `restock` |
| Thanh toán không phải tiền mặt | Bất thường `void_needs_bank_refund` | Hoàn tiền mặt hoặc chuyển khoản tay (ghi nhận) |

Trả hàng **không có đơn gốc**: không hỗ trợ ở G1–G2 (là kẽ hở thất thoát phổ biến). G3 có thể cho phép với quyền chủ và giới hạn số tiền.

## 5. Kho

- **Nhập hàng**: thủ kho lập phiếu, quản lý/chủ ghi sổ (thủ kho cần duyệt). Giá nhập dùng cho bình quân.
- **Điều chỉnh**: bắt buộc lý do (hỏng, hết hạn, mất, nhập sai); quyền `stock.adjust`.
- **Kiểm kê**:
  1. Tạo phiếu kiểm kê (có thể theo nhóm hàng / kệ).
  2. Đếm từng món: lưu **số đếm + tồn hệ thống tại lúc đếm + thời điểm đếm**. Quầy vẫn bán.
  3. Chốt: chênh = đếm − tồn lúc đếm. Đám mây tính lại "tồn lúc đếm" theo sổ của mình (gồm cả phiếu làm trên web) và dùng số của đám mây; khác số quầy thì ghi `stocktake_recomputed` (mức `warn`).
  4. Biến động có `occurred_at` ≤ `counted_at` đến đám mây **sau khi** mốc kiểm kê đã chốt là sự kiện "đến muộn" — số đếm đã phản ánh nó. Đám mây vẫn ghi biến động (doanh thu, giá vốn của chứng từ gốc không đổi), kèm một dòng sổ bù `stocktake_correction` ngược dấu tham chiếu phiếu kiểm kê, và tạo bất thường `late_event_after_stocktake` mức `warn`.
  5. Khuyến nghị: đồng bộ mọi quầy trước khi chốt (giao diện cảnh báo nếu có quầy còn sự kiện chưa gửi).

## 6. Bảng mã lỗi (ổn định — giao diện và test bắt theo mã)

| Mã | Thông báo cho người dùng | Hướng xử lý trên giao diện |
|---|---|---|
| `NO_OPEN_SHIFT` | Chưa mở ca. | Mở màn hình mở ca |
| `SHIFT_ALREADY_OPEN` | Máy đang có ca mở. | Chốt ca hiện tại trước |
| `SHIFT_OWNER_MISMATCH` | Ca đang mở thuộc thu ngân khác. | Đăng nhập đúng người hoặc chốt ca |
| `EMPTY_CART` | Giỏ hàng trống. | — |
| `PRODUCT_NOT_FOUND` | Không tìm thấy hàng hoặc hàng đã ngừng bán. | Gợi ý thêm nhanh (cần quản lý) |
| `INVALID_BARCODE` | Mã vạch không đúng định dạng hoặc sai số kiểm tra. | Kiểm tra lại mã; mã tem tự in bắt đầu bằng 2 |
| `BARCODE_TAKEN` | Mã vạch này đã gắn với một hàng khác. | Tra hàng đang dùng mã đó |
| `INVALID_NAME` | Thiếu tên hàng khi thêm nhanh. | Nhập tên hàng |
| `INVALID_QTY` / `INVALID_PRICE` / `INVALID_DISCOUNT` | Số lượng/giá/giảm giá không hợp lệ. | Đánh dấu ô lỗi |
| `DISCOUNT_TOO_LARGE` | Giảm giá lớn hơn tiền hàng. | — |
| `PERMISSION_REQUIRED` | Cần quản lý duyệt. | Mở ô nhập PIN quản lý |
| `PERMISSION_DENIED` | Bạn không có quyền làm việc này. | — |
| `PIN_INVALID` | Sai mã PIN. | Đếm số lần còn lại |
| `PIN_LOCKED` | Tạm khóa 5 phút do nhập sai nhiều lần. | — |
| `PAYMENT_MISMATCH` | Số tiền thanh toán chưa khớp số phải trả. | Hiện số còn thiếu/thừa |
| `INSUFFICIENT_CASH` | Khách đưa chưa đủ tiền. | — |
| `PAYMENT_NOT_VERIFIED` | Chưa nhận được xác nhận chuyển khoản. | Chờ tiếp / đổi phương thức / quản lý xác nhận tay |
| `PAYMENT_INTENT_USED` | Mã thanh toán này đã gắn với một đơn khác. | Không dùng lại — tạo mã QR mới hoặc đổi phương thức |
| `PAYMENT_INTENT_MISMATCH` | Mã QR không thuộc giỏ hàng đang thanh toán. | Tạo mã QR cho giỏ này / chọn phương thức khác |
| `SLIP_REQUIRED` | Nhập số hóa đơn máy cà thẻ. | — |
| `IDEMPOTENCY_CONFLICT` | Giao dịch này đã được lưu với nội dung khác. | Lỗi lập trình — ghi nhật ký, báo hỗ trợ |
| `VOID_OUTSIDE_SHIFT` | Chỉ hủy được đơn trong ca đang mở. Hãy dùng Trả hàng. | Chuyển sang màn hình trả hàng |
| `ORDER_HAS_RETURNS` | Đơn đã có phiếu trả, không hủy được. | — |
| `ORDER_NOT_RETURNABLE` | Đơn đã hủy, không trả được. | — |
| `RETURN_EXCEEDS_SOLD` | Số lượng trả vượt số đã bán. | Hiện số còn được trả |
| `REASON_REQUIRED` | Vui lòng nhập lý do. | — |
| `STOCKTAKE_NOT_OPEN` | Phiếu kiểm kê đã chốt hoặc hủy. | — |
| `IMMUTABLE` | (Không hiện cho người dùng) | Lỗi lập trình — có test chặn |
| `DEVICE_MISMATCH` / `DEVICE_NOT_AUTHORIZED` | Máy này chưa được phép đồng bộ. | Liên hệ chủ cửa hàng ghép lại máy |
| `CATALOG_REQUIRES_ONLINE` | Danh mục chỉ sửa được khi có mạng. | Thử lại khi có mạng; quét mã lạ thì dùng "Thêm nhanh" |

## 7. Quy tắc nghiệp vụ có thể cấu hình (theo cửa hàng)

| Khóa | Mặc định | Ý nghĩa |
|---|---|---|
| `discount_limit_pct` | 5 | Thu ngân tự giảm tới % này của tiền hàng |
| `block_sale_when_out_of_stock` | false | true: cảnh báo, cần quản lý xác nhận để bán khi tồn ≤ 0 |
| `cash_rounding` | 0 | 0 / 500 / 1000 — làm tròn tiền mặt (G2), ghi khoản làm tròn riêng |
| `return_window_days` | 7 | Quá hạn cần chủ duyệt |
| `invoice_policy` | `on_request` | `every_order` / `on_request` / `off` — cần kế toán xác nhận theo diện của cửa hàng |
| `qr_timeout_seconds` | 600 | Hết hạn yêu cầu QR |
| `shift_blind_count` | true | Thu ngân không thấy quỹ dự kiến trước khi đếm |
