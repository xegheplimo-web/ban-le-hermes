# 03 · Mô hình dữ liệu và quy tắc tính toán

Schema đầy đủ: `specs/db/pos-sqlite.sql` (quầy — được bản mẫu nạp trực tiếp) và `specs/db/cloud-postgres.sql` (đám mây — đã kiểm cú pháp PostgreSQL).

## 1. Quy ước bắt buộc

| Quy ước | Quy định | Lý do |
|---|---|---|
| Tiền | `INTEGER` đồng (Postgres `bigint`) | Không sai số làm tròn của số thực |
| Số lượng | `qty_milli` = số lượng × 1.000 (1 hộp = 1000; 0,25 kg = 250) | Hàng cân và hàng đếm dùng chung một kiểu |
| Thành tiền dòng | `round_half_up(đơn_giá × qty_milli / 1000)` | Một quy tắc ở mọi nơi (`money.ts`) |
| Khóa chính | UUIDv7 sinh tại máy | Không cần mạng; có thứ tự thời gian |
| Thời gian | ISO-8601 UTC trong CSDL; hiển thị và chốt ngày theo Asia/Ho_Chi_Minh | Báo cáo "hôm nay" khớp giờ cửa hàng |
| Số chứng từ | `{Loại}-{Quầy}-{yymmdd}-{số 4 chữ}`: `HD-Q1-261110-0042` | Đọc được, duy nhất theo quầy, không cần mạng |
| Loại chứng từ | HD bán · TH trả · PN nhập · KK kiểm kê · DC điều chỉnh | |
| Bất biến | Đơn, dòng đơn, thanh toán, phiếu trả, sổ kho, nhật ký: trigger chặn UPDATE/DELETE | Sai thì lập chứng từ đảo |

## 2. Thực thể chính

```mermaid
erDiagram
  SHIFT ||--o{ ORDER : "trong ca"
  SHIFT ||--o{ CASH_MOVEMENT : "thu/chi quỹ"
  ORDER ||--|{ ORDER_LINE : gồm
  ORDER ||--|{ PAYMENT : "trả bằng"
  PAYMENT }o--o| PAYMENT_INTENT : "QR xác minh"
  ORDER ||--o{ RETURN : "trả hàng"
  RETURN ||--|{ RETURN_LINE : gồm
  ORDER_LINE ||--o{ RETURN_LINE : "trả từ dòng"
  PRODUCT ||--o{ BARCODE : "nhiều mã"
  PRODUCT ||--o{ STOCK_MOVEMENT : "sổ kho"
  ORDER ||--o{ STOCK_MOVEMENT : "xuất bán / hủy"
  RETURN ||--o{ STOCK_MOVEMENT : "nhập lại"
  PURCHASE_RECEIPT ||--|{ RECEIPT_LINE : gồm
  PURCHASE_RECEIPT ||--o{ STOCK_MOVEMENT : "nhập kho"
  STOCKTAKE ||--|{ STOCKTAKE_LINE : gồm
  STOCKTAKE ||--o{ STOCK_MOVEMENT : "chênh lệch"
  ORDER ||--o| INVOICE : "hóa đơn điện tử"
  OUTBOX }o--|| ORDER : "sự kiện"
```

**Điểm thiết kế quan trọng**

- **Không có "đơn nháp" trong bảng đơn.** Giỏ hàng nằm ở `cart_draft` (tự lưu) và `held_carts` (giữ đơn). Đơn chỉ được tạo khi đã thanh toán đủ, trong một giao dịch cùng sổ kho.
- **Thanh toán và hóa đơn là hai trạng thái riêng.** `orders.payment_status ∈ {paid, paid_manual}` — không bao giờ có đơn "chưa trả tiền" trong bảng đơn. `orders.invoice_status` đi riêng.
- **Tồn kho không phải một ô số.** Tồn = tổng `stock_movements.qty_delta_milli`. Ở quầy hiển thị theo công thức ở `docs/04` mục 3.

## 3. Phân bổ giảm giá đơn

Giảm giá cả đơn được chia xuống từng dòng theo tỷ lệ `(thành tiền − giảm dòng)`, bằng **phương pháp phần dư lớn nhất**: chia nguyên, phần dư còn lại cộng lần lượt 1 đồng cho các dòng có phần lẻ lớn nhất. Tổng phân bổ **luôn đúng bằng** số giảm (test kiểm ngẫu nhiên 2.000 trường hợp).

Ví dụ: tiền hàng 32.000 + 18.500 + 11.988 = 62.488, giảm đơn 3.000 → 1.536 + 888 + 576 = 3.000.

Vì sao cần: trả hàng một dòng phải hoàn đúng phần khách đã thực trả cho dòng đó; giá vốn và lãi gộp theo mặt hàng phải cộng lại khớp tổng.

## 4. Hoàn tiền khi trả từng phần

```
lần trả chưa hết dòng : hoàn = floor(net_amount × qty_trả / qty_bán)
lần trả hết phần còn  : hoàn = net_amount − tổng đã hoàn trước đó
```

Ví dụ: 3 hộp, net 95.000 (sau giảm đơn 1.000). Trả 1 → 31.666; trả 1 → 31.666; trả nốt → 31.668. Tổng 95.000.

## 5. Giá vốn: bình quân gia quyền di động (tính tại đám mây)

Lưu cho mỗi mặt hàng: `qty_milli`, `inventory_value` (đồng), `last_unit_cost`.

| Biến động | Quy tắc |
|---|---|
| Nhập (receipt/opening) | `value += round(đơn_giá × q / 1000)`; `last_unit_cost = đơn_giá` |
| Xuất bán, đủ tồn | `cogs = round(value × q / qty)`; `value −= cogs` → **bán hết thì cogs = toàn bộ value, value về đúng 0** |
| Xuất bán, thiếu tồn (bán âm) | Phần có tồn lấy hết `value`; phần thiếu ước theo `last_unit_cost`; `value = 0` |
| Nhập khi đang âm | Phần bù âm không tạo giá trị; chênh giữa giá ước và giá nhập thật ghi bất thường `cost_variance` cho kế toán |
| Hủy đơn | Nhận lại đúng `cogs` của dòng |
| Trả hàng nhập kho | Nhận lại phần giá vốn tương ứng (cùng quy tắc phần dư như hoàn tiền) |
| Trả hàng không nhập kho | Giá vốn giữ nguyên trong giá vốn hàng bán (hàng hỏng là chi phí) |
| Điều chỉnh/kiểm kê thừa | Ghi theo giá bình quân hiện tại |
| Điều chỉnh/kiểm kê thiếu | Như xuất bán |
| Bất biến | `qty ≤ 0 ⇒ value = 0` (ràng buộc CHECK trên `stock_balances`) |

Vì sao tính ở đám mây: quầy có thể mất mạng và không thấy phiếu nhập làm trên web; một nơi tính theo đúng thứ tự sự kiện thì các quầy không lệch nhau. Quầy chỉ giữ `cost_hint` để hiển thị.

**Lãi gộp** = (doanh thu − tiền hoàn) − (giá vốn bán − giá vốn nhận lại khi trả). Đây là **lãi gộp**, chưa trừ chi phí vận hành — Hermes và báo cáo phải ghi rõ.

## 6. Doanh thu và các con số báo cáo

| Chỉ số | Định nghĩa |
|---|---|
| Doanh thu | Tổng `total` của đơn `completed` (không gồm đơn hủy), theo ngày tạo đơn giờ Việt Nam |
| Tiền hoàn | Tổng `refund_total` của phiếu trả, theo ngày lập phiếu |
| Doanh thu thuần | Doanh thu − tiền hoàn |
| Thu theo phương thức | Tổng `payments.amount` theo `method`; chuyển khoản tách `provider_verified` và `manager_attested` |
| Số đơn | Số đơn `completed` |
| Giá trị TB/đơn | Doanh thu / số đơn (máy chủ tính, làm tròn đồng) |

Bất biến kiểm tra hằng đêm và trong test: **doanh thu thuần trên báo cáo = tổng đơn hoàn tất − tiền hoàn ở các quầy, lệch 0 đồng** (AT-24).

## 7. Hàng cân, mã thùng, hàng không quản lý tồn

- **Hàng cân** (`is_weighed = 1`): đơn vị kg, thu ngân nhập khối lượng (G1) hoặc đọc mã vạch cân có nhúng khối lượng/giá (G4).
- **Mã thùng**: `barcodes.qty_milli = 24000` → quét một lần cộng 24 đơn vị gốc. Báo cáo luôn theo đơn vị gốc; Hermes chỉ quy ra thùng khi công cụ trả hệ số.
- **Không quản lý tồn** (`track_stock = 0`): túi nilon, dịch vụ — có doanh thu, không có biến động kho.

## 8. Chế độ thuế của cửa hàng

`stores.tax_mode ∈ {household, vat_deduction}`. Giai đoạn 1–2 chỉ hỗ trợ **hộ kinh doanh** (giá bán đã gồm thuế, hóa đơn bán hàng). Doanh nghiệp khấu trừ VAT để sau và phải có kế toán duyệt mẫu biểu.
