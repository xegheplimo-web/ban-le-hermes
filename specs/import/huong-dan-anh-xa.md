# Nhập dữ liệu từ phần mềm cũ

Mục tiêu (AT-33): nhập 5.000 mặt hàng từ file xuất của phần mềm cũ trong dưới 30 phút, kể cả xem trước và sửa lỗi.

## Quy trình 3 bước (không bao giờ ghi nửa chừng)

1. **Tải file** (`POST /v1/imports`): nhận `.xlsx`/`.csv`, tự nhận dạng nguồn (KiotViet, Sapo, MISA eShop, Excel chung) theo tên cột.
2. **Xem trước** (`GET /v1/imports/{id}`): bảng ánh xạ cột (sửa được), 50 dòng đầu, danh sách lỗi theo dòng/cột.
3. **Xác nhận** (`POST /v1/imports/{id}/commit`): ghi trong MỘT giao dịch. Có lỗi mà không chọn "bỏ qua dòng lỗi" thì không ghi gì.

## Cột chuẩn (file mẫu: `mau-nhap-hang-hoa.csv`)

| Cột | Bắt buộc | Kiểm tra |
|---|---|---|
| `ma_hang` | Không (tự sinh nếu trống) | Không trùng trong file và trong hệ thống |
| `ten_hang` | Có | 2–200 ký tự; cảnh báo nếu trùng tên khác mã |
| `don_vi` | Có | |
| `nhom_hang` | Không | Tạo nhóm mới nếu chưa có |
| `gia_ban` | Có | Số nguyên ≥ 0; chấp nhận "32.000", "32,000", "32000đ" |
| `gia_von` | Không | Dùng làm đơn giá cho tồn đầu kỳ |
| `ton_dau_ky` | Không | Số lượng; hàng cân cho phép thập phân (tối đa 3 chữ số) |
| `ma_vach` | Không | Không trùng; cảnh báo nếu sai số kiểm tra EAN-13/EAN-8 |
| `ma_vach_thung` + `so_luong_thung` | Không | Đi cùng nhau; `so_luong_thung` > 1 |
| `hang_can` | Không | 0/1 |
| `quan_ly_ton` | Không | 0/1, mặc định 1 |

## Ánh xạ tên cột thường gặp (cần xác minh bằng file thật của khách đầu tiên)

Tên cột dưới đây là **giả định ban đầu** để viết bộ nhận dạng; phải đối chiếu với file xuất thật ở cửa hàng thí điểm (đúng như PDF gốc đề xuất: tự tay chuyển dữ liệu cho khách đầu tiên để biết file mỗi phần mềm trông ra sao).

| Cột chuẩn | Các tên có thể gặp |
|---|---|
| `ma_hang` | Mã hàng, Mã SKU, Mã sản phẩm, SKU |
| `ten_hang` | Tên hàng, Tên sản phẩm, Tên hàng hóa |
| `don_vi` | ĐVT, Đơn vị tính, Đơn vị |
| `gia_ban` | Giá bán, Giá bán lẻ |
| `gia_von` | Giá vốn, Giá nhập |
| `ton_dau_ky` | Tồn kho, Tồn, Số lượng tồn |
| `ma_vach` | Mã vạch, Barcode |

## Tồn đầu kỳ

- Ghi thành biến động `opening` với đơn giá = `gia_von` (bình quân bắt đầu từ đây).
- Chỉ nhập tồn đầu kỳ **một lần**, ngay trước ngày chạy song song; sau đó mọi thay đổi phải qua chứng từ.
- Khuyến nghị: kiểm kê nhanh 30–50 mặt hàng bán chạy nhất trước khi nhập để biết file cũ lệch bao nhiêu.
