# 13 · Việc cần xác minh và quyết định còn mở

Những điểm dưới đây **chưa được xác nhận** trong bộ thiết kế. Thiết kế đã tách lớp để các câu trả lời không làm đổ kiến trúc, nhưng mỗi điểm phải đóng **trước** giai đoạn ghi ở cột cuối.

## 1. Pháp lý và thuế

| # | Câu hỏi | Hỏi ai | Trước |
|---|---|---|---|
| L1 | Hóa đơn khởi tạo từ máy tính tiền theo Nghị định 70/2025/NĐ-CP: cửa hàng thí điểm có thuộc diện bắt buộc (doanh thu từ 1 tỷ/năm)? Có phải phát hành cho **mọi** đơn hay chỉ khi khách yêu cầu? | Kế toán + cơ quan thuế quản lý | G2 |
| L2 | Khi quầy mất mạng: mã hóa đơn sinh thế nào, được phát hành bù sau bao lâu, thời hạn chuyển dữ liệu lên cơ quan thuế | MISA meInvoice + kế toán | G2 |
| L3 | Xử lý hóa đơn khi khách trả một phần hàng (điều chỉnh hay thay thế) | Kế toán | G2 |
| L4 | Mẫu sổ và số liệu kê khai cho hộ kinh doanh sau khi bỏ thuế khoán từ 01/01/2026 | Kế toán | G3 |
| L5 | Nghĩa vụ bảo vệ dữ liệu cá nhân (nhân viên, khách ghi nợ) và việc gửi dữ liệu cho model AI đặt ở nước ngoài | Luật sư | G2 (Hermes), G3 (khách hàng) |
| L6 | Điều khoản dịch vụ với chủ cửa hàng: trách nhiệm khi mất dữ liệu, thời hạn lưu, xuất dữ liệu khi chấm dứt | Luật sư | Trước khi thu tiền (Mốc 2) |

## 2. Đối tác tích hợp

| # | Câu hỏi | Trước |
|---|---|---|
| P1 | **Giá hóa đơn điện tử** theo số lượng (nếu phát hành mọi đơn: hàng nghìn–hàng chục nghìn hóa đơn/tháng/cửa hàng). Có gói cho đối tác phần mềm? | G2 — ảnh hưởng trực tiếp giá gói |
| P2 | MISA meInvoice: cách đăng ký làm đối tác tích hợp, môi trường thử, API cho hóa đơn máy tính tiền, khóa chống trùng, giới hạn tốc độ | G2 |
| P3 | payOS: điều kiện mở tài khoản cho **hộ kinh doanh** (không phải doanh nghiệp), phí giao dịch, thời gian webhook, API đối soát; đối chiếu lại cách ký webhook với tài liệu hiện hành | G2 |
| P4 | Phương án thay thế nếu P1–P3 không đạt (nhà cung cấp hóa đơn khác; VietQR tĩnh + đối soát sao kê) | G2 |

## 3. AI

| # | Câu hỏi | Trước |
|---|---|---|
| A1 | Chất lượng tiếng Việt (có dấu/không dấu) và gọi công cụ của Hermes 4 14B và 2 model khác — chạy bộ đánh giá 100 câu | G2 |
| A2 | Giá token thật, có bộ nhớ đệm lời nhắc không, nhà cung cấp có cam kết không dùng dữ liệu để huấn luyện | G2 |
| A3 | Hermes Agent có phù hợp chạy nhiều khách thuê không (hiện thiết kế coi là chỉ dùng cho thí điểm) | Trước khi chọn phương án B |
| A4 | Hạn mức 300 câu/tháng có đủ/thừa — đo ở thí điểm | Mốc 2 |

## 4. Kỹ thuật và vận hành

| # | Câu hỏi | Trước |
|---|---|---|
| T1 | Nhà cung cấp VPS/object storage đặt tại Việt Nam, có sao lưu ngoài vùng | G1 |
| T2 | Danh sách máy in bill, máy in tem, máy quét sẽ hỗ trợ chính thức (mua về thử) | G1 |
| T3 | Cấu hình máy quầy bán kèm (nếu có) + UPS; kết quả thử rút điện 100 lần | Mốc 1 |
| T4 | File xuất thật từ KiotViet/Sapo/MISA của cửa hàng thí điểm (để viết bộ nhận dạng cột) | G2 (trình nhập) |
| T5 | Chứng thư ký mã ứng dụng Windows (để cài đặt và cập nhật không bị cảnh báo) | G1 |

## 5. Thị trường và giá

| # | Câu hỏi | Trước |
|---|---|---|
| M1 | Kiểm lại bảng giá hiện hành của KiotViet, Sapo, MISA eShop. Với MISA, so đúng **gói bán tại cửa hàng** (báo giá hiệu lực 21/04/2025: 2.388.000 / 3.588.000 / 4.788.000đ/năm) — báo giá ghi có thể thay đổi bất cứ lúc nào | Trước khi công bố giá |
| M2 | Giá gói cuối cùng sau khi có P1, A2 và chi phí hỗ trợ đo được | Mốc 2 |
| M3 | Tên và cam kết của cửa hàng thí điểm (tiêu chí ở `docs/11` mục 4) | G1 |

## 6. Quyết định của chủ dự án

| # | Quyết định | Mặc định trong thiết kế |
|---|---|---|
| D1 | Có dùng tác tử AI viết mã không, và ai là người duyệt mã chính | Có dùng; bắt buộc 1 người duyệt chính |
| D2 | Mặc định quản lý có được xem lãi gộp không | Không (chủ bật được ở G3) |
| D3 | Có chặn bán khi tồn ≤ 0 không | Không chặn, gắn cờ |
| D4 | Hạn mức giảm giá thu ngân tự làm | 5% |
| D5 | Có bán kèm phần cứng (máy quầy, máy in) không | Chưa quyết — ảnh hưởng hỗ trợ và AT-02 |
| D6 | Có mã hóa CSDL quầy ngay từ G1 không | Từ G2 |
