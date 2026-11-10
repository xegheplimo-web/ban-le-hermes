# 09 · Giao diện

Mẫu bấm được: `prototype/thu-ngan.html` (mở bằng trình duyệt, không cần cài đặt; dữ liệu giả).

## 1. Sáu khu vực

| Khu vực | Màn hình bên trong | Người dùng chính | Có ở |
|---|---|---|---|
| **Bán hàng** | Thu ngân, đơn giữ, trả hàng, hủy đơn, mở/chốt ca, thu/chi quỹ | Thu ngân | Quầy |
| **Hàng hóa & Kho** | Hàng hóa và mã vạch, in tem, phiếu nhập, điều chỉnh, kiểm kê, thẻ kho, nhập file | Thủ kho, quản lý | Quầy (G1), web (G2+) |
| **Tài chính** | Thanh toán & đối soát, hóa đơn điện tử, (G3) thu chi, công nợ, số liệu thuế | Chủ, kế toán | Web |
| **Thống kê** | Doanh thu, mặt hàng, nhập xuất tồn, ca, bất thường | Chủ, quản lý | Quầy (G1), web |
| **Hermes** | Hỏi đáp, báo cáo đã xuất, (G3) việc chờ duyệt | Chủ, quản lý | Web |
| **Quản trị** | Nhân viên & quyền, máy quầy, cài đặt cửa hàng, sao lưu | Chủ | Web (+ một phần ở quầy) |

## 2. Màn hình thu ngân

Ba vùng (theo PDF): **ô quét mã · giỏ hàng · tổng tiền + nút thanh toán**. Màn hình này **không có Hermes** và không có gì phụ thuộc mạng.

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Minimart Lan · Quầy 1 · Ca: Hà (07:58)        ● Đã đồng bộ   🖨 Sẵn sàng  15:42 │
├───────────────────────────────────────────────┬──────────────────────────────┤
│ [ Quét mã hoặc gõ tên hàng (F2)            ]  │  Tiền hàng          127.500đ │
│ ┌──┬──────────────────────┬──────┬─────────┐  │  Giảm giá            −1.500đ │
│ │# │ Hàng                 │  SL  │ Thành tiền│ │ ─────────────────────────── │
│ │1 │ Sữa tươi 1L          │  2   │  64.000 │  │  KHÁCH TRẢ                   │
│ │2 │ Bánh mì gối          │  1   │  18.500 │  │        126.000đ              │
│ │3 │ Gạo ST25 (kg)        │ 1,250│  45.000 │  │                              │
│ │  │ ...                  │      │         │  │  [F9] TIỀN MẶT               │
│ └──┴──────────────────────┴──────┴─────────┘  │  [F10] CHUYỂN KHOẢN QR       │
│ +/- đổi SL · F3 nhập SL · Del xóa dòng         │  [F11] KHÁC (thẻ, CK tay)    │
│ F4 giảm giá dòng · F5 giảm giá đơn             │                              │
│ F6 giữ đơn · F7 đơn đang giữ (2) · F8 trả hàng │  3 dòng hàng, 2 đơn đang giữ │
└───────────────────────────────────────────────┴──────────────────────────────┘
```

### Phím tắt (mọi thao tác thường gặp)

| Phím | Việc |
|---|---|
| (quét) / Enter | Thêm hàng; quét lại cùng mã = +1 |
| F2 | Tìm theo tên (gõ không dấu được) |
| F3 | Nhập số lượng / khối lượng cho dòng đang chọn |
| + / − | Tăng / giảm số lượng dòng đang chọn |
| ↑ / ↓ | Chọn dòng |
| Del | Xóa dòng |
| F4 / F5 | Giảm giá dòng / giảm giá đơn (vượt hạn mức → ô PIN quản lý) |
| F6 / F7 | Giữ đơn / mở danh sách đơn giữ |
| F8 | Trả hàng (nhập số HD hoặc quét mã trên bill) |
| F9 | Thanh toán tiền mặt |
| F10 | Chuyển khoản QR (G2) |
| F11 | Phương thức khác |
| F12 | Khóa màn hình |
| Ctrl+P | In lại bill gần nhất |
| Esc | Đóng hộp thoại / hủy thao tác đang dở |

### Hộp thanh toán tiền mặt

```
┌─────────────── THANH TOÁN TIỀN MẶT ───────────────┐
│ Khách trả:                              126.000đ  │
│ Khách đưa: [ 200.000 ]                            │
│ [Đủ tiền] [130.000] [150.000] [200.000] [500.000] │
│ Tiền thối:                               74.000đ  │
│                                                   │
│             [ Enter: HOÀN TẤT ]   [ Esc: Quay lại ] │
└───────────────────────────────────────────────────┘
```

- Gợi ý mệnh giá tính theo số phải trả (làm tròn lên các mốc 10.000 / 50.000 / 100.000 / 200.000 / 500.000).
- Bấm **Hoàn tất** → nút khóa lại → chỉ khi CSDL trả về mới hiện "Đã lưu HD-Q1-261110-0042", mở két, in. Mục tiêu p95 ≤ 1 giây (AT-10).

### Trạng thái luôn hiển thị

| Chỉ báo | Ý nghĩa |
|---|---|
| ● Đã đồng bộ (xanh) | Không còn sự kiện chờ |
| ● Chưa đồng bộ: 12 (vàng) | Mất mạng hoặc đang gửi — **vẫn bán bình thường** |
| ● Không đồng bộ được (đỏ) | Máy bị thu hồi / sự kiện bị từ chối — gọi hỗ trợ, vẫn bán |
| 🖨 Lỗi máy in | Đơn vẫn được lưu; in lại khi máy in sẵn sàng |

### Các luồng phụ

- **Quét mã chưa có**: âm báo + "Mã 893… chưa có trong danh mục" → [Tìm theo tên] [Thêm nhanh (cần quản lý)] [Bỏ qua].
- **Cần quản lý duyệt**: lớp phủ nhập PIN, ghi rõ việc cần duyệt ("Giảm 10.000đ (8%) vượt hạn mức 5%"); quản lý chọn tên + nhập PIN; không cần đăng xuất thu ngân.
- **Mở lại sau mất điện**: "Khôi phục giỏ hàng đang bán (3 món, 127.500đ)?" [Khôi phục] [Bỏ].
- **Chốt ca**: nhập số tờ theo mệnh giá → ứng dụng cộng → **sau khi xác nhận số đếm** mới hiện quỹ dự kiến và chênh lệch → in phiếu chốt ca.

## 3. Nguyên tắc chữ và thông báo

- Tiếng Việt có dấu, ngắn, nói **việc cần làm tiếp**: "Khách đưa chưa đủ tiền — còn thiếu 5.000đ", không "Lỗi 422".
- Tiền: `125.000đ`; số lượng hàng cân: `1,250 kg`.
- Cỡ chữ tối thiểu 16 px ở quầy; tổng tiền ≥ 40 px; vùng bấm ≥ 44 px (màn hình cảm ứng).
- Màu không phải kênh duy nhất truyền trạng thái (luôn kèm chữ).
- Âm báo khác nhau cho: quét thành công, mã không có, lỗi.

## 4. Web quản trị trên điện thoại (G2)

Trang đầu cho chủ, thứ tự theo tần suất dùng:

1. **Hôm nay**: doanh thu, số đơn, tiền mặt/chuyển khoản, so với cùng giờ hôm qua.
2. **Cần xem** (bất thường chưa xử lý): chênh quỹ, tồn âm, sửa giá, hủy đơn, chuyển khoản xác nhận tay chưa đối soát.
3. **Hỏi Hermes** (ô nhập luôn ở đáy màn hình).
4. **Sắp hết hàng**.
5. Tình trạng quầy (đồng bộ lần cuối, phiên bản).

## 5. Hội thoại Hermes

```
Bạn: tháng này lãi bnhieu
Hermes: Lãi gộp tháng 11/2026 (1/11 – 10/11) là 7.412.000đ, biên 18,2%.
        So với cùng 10 ngày đầu tháng 10: tăng 6,4%.
        Lãi gộp = doanh thu thuần − giá vốn, chưa trừ chi phí vận hành.
        [Nguồn: Tổng hợp bán hàng · dữ liệu đến 15:40]   [Xuất Excel]
        Đã dùng 37/300 câu tháng này.
```

- Mỗi câu trả lời có **thẻ nguồn** (công cụ, kỳ, thời điểm dữ liệu); bấm vào số chứng từ mở chi tiết.
- Câu trả lời không qua kiểm số hiển thị **bảng số liệu gốc** thay vì văn bản.
- Gợi ý câu hỏi nhanh theo vai trò ("Hôm nay bán được bao nhiêu?", "Ca nào thiếu tiền tuần này?", "Món nào sắp hết?").
