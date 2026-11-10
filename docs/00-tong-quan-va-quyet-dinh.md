# 00 · Tổng quan và các quyết định đã chốt

Bộ thiết kế này biến tài liệu định hướng "Thiết kế phần mềm bán lẻ có Hermes AI" (10 trang) và bản nhận xét kèm theo thành **đặc tả triển khai được**: có kiến trúc, mô hình dữ liệu, giao thức đồng bộ, trạng thái nghiệp vụ, quyền, tiêu chí nghiệm thu đo được, và một phần lõi đã cài đặt mẫu chạy được kèm 37 bài test.

## 1. Sản phẩm là gì

**Một câu:** phần mềm bán hàng có sẵn một trợ lý làm sổ sách, kiểm kê và báo cáo thay chủ cửa hàng.

**Khách hàng đầu tiên:** siêu thị mini, cửa hàng tiện lợi độc lập, tạp hóa lớn — 1 đến 3 quầy, có thuê thu ngân hoặc thủ kho, chủ không đứng quầy cả ngày.

**Cửa thắng:** không thắng bằng giá hay số chức năng. Thắng bằng ba thứ, theo thứ tự ưu tiên:

1. **Kiểm soát khi chủ vắng mặt** — mọi con số truy ra chứng từ và người làm; chênh quỹ, tồn âm, sửa giá, hủy đơn được gắn cờ ngay.
2. **Hermes làm việc quản lý** — hỏi bằng tiếng Việt, nhận số liệu thật kèm kỳ thống kê và chứng từ; soạn phiếu nháp để chủ duyệt.
3. **Chuyển sang trong một buổi** — nhập file xuất từ phần mềm cũ, xem trước, sửa lỗi, rồi mới ghi.

Bán hàng, kho, hóa đơn phải **ngang** đối thủ — đó là điều kiện để được xét, không phải lý do để được chọn.

## 2. Sáu quyết định (trả lời 6 câu hỏi ở trang 10 của PDF)

| # | Câu hỏi | Quyết định trong bộ thiết kế này | Điều kiện xem lại |
|---|---|---|---|
| 1 | Khách hàng đầu tiên | Minimart/tạp hóa lớn có thuê nhân viên. **Chạy thử 1 quầy**, mở 2–3 quầy ở giai đoạn 3. | Nếu 2 trong 3 cửa hàng thử nghiệm không có nhân viên thu ngân riêng |
| 2 | Windows hay Android | **Windows trước.** Chủ dùng web trên điện thoại. Android POS ở giai đoạn 4, tái dùng giao diện React và lõi nghiệp vụ TypeScript. | Nếu >50% cửa hàng mục tiêu dùng máy POS Android |
| 3 | Hermes chạy ở đâu | **Trên máy chủ đám mây, gọi model qua API kiểu OpenAI.** Không bao giờ nằm trên đường tính tiền. Máy khách không cần GPU. | Khi chi phí API vượt trần ở `docs/07` |
| 4 | Ai lập trình, ai hỗ trợ | Có thể dùng tác tử AI viết code (Devin hoặc tương tự) **nhưng bắt buộc** 1 lập trình viên chính đọc duyệt phần đồng bộ/tiền/sổ kho, 1 người kiểm thử nghiệp vụ, 1 đầu mối hỗ trợ tại cửa hàng. **Thiếu người nào thì chưa chạy thử thật.** | — |
| 5 | Hóa đơn, chuyển khoản | Ưu tiên **MISA meInvoice** (hóa đơn từ máy tính tiền) và **payOS** (xác nhận chuyển khoản bằng webhook có chữ ký). Chỉ ký hợp đồng sau khi chạy được môi trường thử. | Nếu điều kiện thương mại/kỹ thuật không đạt, đổi nhà cung cấp — mã nguồn đã tách lớp tích hợp |
| 6 | Cửa hàng chạy thử | Tiêu chí chọn ở `docs/11` mục 4. Chưa có tên cửa hàng cụ thể. | — |

## 3. Tám nguyên tắc bất biến (không đánh đổi vì tiến độ)

Mỗi nguyên tắc có bài test tương ứng trong `reference-impl/test` hoặc tiêu chí trong `specs/tests/acceptance-cases.csv`.

1. **Đã báo "lưu thành công" thì không mất** — kể cả mất điện, ứng dụng bị tắt ngang. (COMMIT có fsync trước khi báo; test giết tiến trình.)
2. **Không trùng** — bấm lặp, gửi lại, đồng bộ lặp đều không tạo chứng từ thứ hai. (Ba lớp khóa: `client_txn_id`, `event_id`, `device_seq`.)
3. **Không ghi "đã nhận chuyển khoản" khi chưa có bằng chứng hợp lệ** — chặn ở cả mã nguồn lẫn trigger CSDL.
4. **Tồn kho = tổng sổ biến động**, mọi biến động có chứng từ và người làm. Không có ô "số lượng tồn" bị ghi đè.
5. **Chứng từ đã chốt không sửa, không xóa** — sai thì lập chứng từ đảo (hủy, trả, điều chỉnh).
6. **Quầy không phụ thuộc mạng, máy chủ, hay Hermes** để bán hàng.
7. **Hermes không ghi sổ** — chỉ đọc qua công cụ, và (từ giai đoạn 3) soạn phiếu nháp chờ người duyệt.
8. **Tiền là số nguyên đồng, số lượng là số nguyên phần nghìn** — không dùng số thực, phân bổ và hoàn tiền không lệch đồng nào.

## 4. Những điểm thiết kế này khác PDF và bản nhận xét

| Chủ đề | PDF / bản nhận xét | Bộ thiết kế này | Lý do |
|---|---|---|---|
| Hai quầy mất mạng bán cùng món | Bản nhận xét: "nghiêm trọng nhất", cần máy điều phối LAN | **Không cần.** Tồn lưu dạng sổ biến động; các dòng trừ kho cộng theo thứ tự nào cũng ra cùng kết quả. Tồn âm = sổ đã sai từ trước → gắn cờ, đề nghị kiểm kê. | Ở quầy, khách cầm hàng thật tới; hai quầy cùng bán "hộp cuối" nghĩa là trên kệ có hai hộp. Test `sync-cloud.test.ts` chứng minh. |
| Xung đột dữ liệu | Chưa nói | Danh mục, giá, người dùng **chỉ sửa trên đám mây**, quầy chỉ nhận. Giao dịch tại quầy là sự thật, đám mây không từ chối mà gắn cờ. | Bỏ hẳn loại xung đột "hai nơi cùng sửa một bản ghi". |
| Giá vốn | Bản nhận xét: "cần quy tắc" | **Bình quân gia quyền di động, tính tại đám mây** theo thứ tự sự kiện; bán hết thì giá trị tồn về đúng 0. Quy tắc bán âm có ghi rõ. | Một nơi tính, không lệch giữa các quầy. |
| Kiểm kê khi đang bán | Chưa nói | Lưu **tồn tại lúc đếm** cho từng dòng; chênh = đếm − tồn lúc đếm. Đám mây tính lại theo sổ của nó. | Không phải đóng cửa để kiểm kê. |
| Chuyển khoản khi mất mạng | Chưa nói | Không có QR xác minh khi quầy mất mạng. Lựa chọn: tiền mặt, hoặc **quản lý nhập PIN xác nhận thủ công** → đơn mang trạng thái `paid_manual`, vào danh sách đối soát. | Giữ nguyên tắc 3 mà không chặn bán hàng. |
| Camera quét mã | PDF kéo lên bản ra mắt (vì Android) | **Bỏ khỏi giai đoạn 1–2** (đã chọn Windows). | Giảm phạm vi. |
| Tiêu chí chuyển dữ liệu | Bản nhận xét làm rơi mất | **Giữ** (AT-33): 5.000 mặt hàng < 30 phút. | Là một trong ba điểm khác biệt. |
| "Ngắt điện 100 lần" | Bản nhận xét bỏ con số | **Giữ con số** (AT-02) và thêm test tự động giết tiến trình (AT-01). | Con số cụ thể mới nghiệm thu được. |
| Hermes Agent đa khách thuê | Chưa nói | **Lớp AI gateway riêng** giữ phiên, quyền, hạn mức, kiểm số; Hermes Agent dùng được cho thí điểm ≤ 3 cửa hàng (xem `docs/07` mục 2). | Tài liệu Hermes Agent mô tả cấu hình MCP tĩnh theo hồ sơ, hợp với tác tử cá nhân hơn là dịch vụ nhiều khách thuê. |
| Bảng giá MISA | Bản nhận xét ghép nhầm bảng | So với **gói bán tại cửa hàng** trong báo giá MISA (hiệu lực 21/04/2025): 2.388.000 / 3.588.000 / 4.788.000đ/năm (≈199–399k/tháng). Phải kiểm lại trước khi đưa vào tài liệu bán hàng. | Xem `docs/13`. |

## 5. Cách đọc bộ tài liệu

| Bạn là | Đọc |
|---|---|
| Chủ dự án | 00 → 01 → 11 → 13 |
| Lập trình viên chính | 00 → 02 → 03 → 04 → 05 → 06 → `reference-impl/` → 12 |
| Người kiểm thử | 05 → 10 → `specs/tests/acceptance-cases.csv` |
| Người làm Hermes | 07 → `specs/mcp/hermes-tools.json` → `specs/hermes-eval/questions.jsonl` |
| Người thiết kế giao diện | 09 → `prototype/thu-ngan.html` |
