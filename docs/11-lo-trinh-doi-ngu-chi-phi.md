# 11 · Lộ trình, đội ngũ, chi phí, rủi ro

## 1. Lộ trình theo việc (chưa gắn ngày)

PDF để lộ trình không ngày vì phụ thuộc quy mô đội — giữ nguyên tinh thần đó, nhưng có **ước lượng công** để lập kế hoạch. Ước lượng thô, sai số ±50%, giả định đội ở mục 2 và dùng tác tử AI viết phần lớn mã lặp lại.

| Giai đoạn | Khối việc chính (theo thứ tự) | Công ước lượng | Thời gian với đội tối thiểu |
|---|---|---|---|
| **G1 Chạy thử** | (1) Lõi nghiệp vụ + CSDL quầy từ `reference-impl` → (2) API đồng bộ + Postgres + áp dụng sự kiện → (3) Ứng dụng Electron: thu ngân, in, quét → (4) Kho, ca, trả/hủy → (5) Sao lưu, cập nhật, nhật ký → (6) Web tối thiểu → (7) Thử rút điện, hỗn loạn, hiệu năng → (8) Chạy song song 14 ngày | 30–45 tuần-người | 12–16 tuần |
| **G2 Ra mắt** | payOS + đối soát · hóa đơn điện tử · trình nhập dữ liệu cũ · web quản trị trên điện thoại · AI gateway + `retail-mcp` + bộ đánh giá + chọn model · hạn mức | 25–35 tuần-người | 10–12 tuần |
| **G3 Quản lý đầy đủ** | 2–3 quầy · khách hàng/ghi nợ · công nợ NCC · cảnh báo chủ động · phiếu nháp + duyệt · kiểm kê trên điện thoại · khuyến mãi · sổ thu chi hộ kinh doanh | 30–40 tuần-người | 12–14 tuần |
| **G4 Mở rộng** | Chi nhánh, chuyển kho · dự báo · Android POS · API mở | theo nhu cầu | — |

**Thứ tự trong G1 là cố ý**: lưu dữ liệu và đồng bộ trước, giao diện đẹp sau, AI sau cùng. Không làm song song phần đồng bộ với phần giao diện khi phần đồng bộ chưa qua test hỗn loạn.

## 2. Đội ngũ tối thiểu

| Vai trò | Số người | Trách nhiệm không giao cho AI |
|---|---|---|
| Lập trình viên chính (full-stack, có kinh nghiệm hệ thống giao dịch) | 1 | Duyệt **từng dòng** mã đồng bộ, sổ kho, tiền, quyền, migration; viết test bất biến |
| Lập trình viên | 1 | Giao diện quầy, web, in ấn, tích hợp |
| Tác tử AI viết mã (Devin hoặc tương tự) | — | Viết mã theo nhiệm vụ ở `docs/12`, luôn kèm test; không tự gộp vào nhánh chính |
| Kiểm thử nghiệp vụ (biết bán lẻ) | 1 (bán thời gian ở G1) | Kịch bản thu ngân thật, biên bản đối chiếu, chấm bộ đánh giá Hermes |
| Hỗ trợ tại cửa hàng | 1 | Cài máy, đào tạo thu ngân, có mặt ngày đầu chạy song song, nhận phản hồi hằng tuần |
| Kế toán tư vấn (thuê ngoài) | theo giờ | Xác nhận hóa đơn điện tử, giá vốn, số liệu kê khai thuế hộ kinh doanh |

**Không chạy thử thật** khi chưa có lập trình viên chính và người hỗ trợ tại cửa hàng (giữ đúng điều kiện của bản nhận xét).

## 3. Ra thị trường (giữ từ PDF)

1. Chạy thử miễn phí ở vài cửa hàng có thể đến tận nơi hỗ trợ, đổi lấy phản hồi hằng tuần.
2. Tự tay chuyển dữ liệu cho từng khách đầu tiên để biết file của mỗi phần mềm cũ trông ra sao (dữ liệu đầu vào cho trình nhập F-204).
3. Bán qua người đã có khách: dịch vụ kế toán cho hộ kinh doanh, cửa hàng bán máy quét/máy in.
4. Bù lại việc đối thủ có đội tư vấn lớn bằng hỗ trợ trực tiếp, nhanh, cho từng cửa hàng.

## 4. Chọn cửa hàng thí điểm

| Tiêu chí | Bắt buộc |
|---|---|
| Minimart/tạp hóa lớn độc lập, 1 quầy, có ít nhất 1 thu ngân không phải chủ | Có |
| Đang dùng một phần mềm bán hàng và **xuất được file** hàng hóa | Có |
| Chủ đồng ý chạy song song 14 ngày và ký biên bản đối chiếu hằng ngày | Có |
| Trong phạm vi người hỗ trợ đến được trong 1 giờ | Có |
| 1.000–5.000 mặt hàng, có hàng cân | Nên |
| Máy tính quầy đạt cấu hình tối thiểu (`docs/02`) hoặc chấp nhận dùng máy mình cung cấp | Có |
| Có UPS hoặc đồng ý lắp | Nên |

## 5. Giá bán và kinh tế đơn vị

**Giả thuyết giá** (giữ từ PDF và bản nhận xét): một gói chính khoảng **249.000–330.000đ/tháng**, lấy 299.000đ để tính; đã gồm hóa đơn điện tử theo hạn mức và Hermes 300 câu/tháng. **Chưa công bố giá** cho tới khi đo được chi phí thật ở G2.

Đối chiếu đối thủ: gói **bán tại cửa hàng** của MISA eShop theo báo giá hiệu lực 21/04/2025 là 2.388.000 / 3.588.000 / 4.788.000đ/năm (≈ 199–399k/tháng); MISA còn miễn phí cho hộ kinh doanh nhóm doanh thu thấp nhất. Kiểm lại bảng giá hiện hành của KiotViet, Sapo, MISA trước khi đưa vào tài liệu bán hàng (`docs/13`).

### Bảng tính chi phí/cửa hàng/tháng (điền số thật khi có)

| Khoản | Công thức | Giả định để thử | Ước tính |
|---|---|---|---|
| Hạ tầng đám mây | chi phí máy chủ tháng / số cửa hàng | ? | ? |
| Hermes | `docs/07` mục 8 | model nhỏ, 300 câu | ≈ 11.000đ |
| Hóa đơn điện tử | giá gói số hóa đơn / số hóa đơn dùng | 500 đơn/ngày nếu phát hành mọi đơn ≈ 15.000 hóa đơn/tháng | **cần báo giá nhà cung cấp — có thể là khoản lớn nhất** |
| Phí payOS | theo hợp đồng | ? | cần xác minh |
| Hỗ trợ | giờ hỗ trợ × chi phí giờ / số cửa hàng | 1 giờ/cửa hàng/tháng sau tháng đầu | ? |
| Sao lưu, lưu trữ | ~1,3 GB/cửa hàng/năm (`docs/02`) | | nhỏ |

**Cảnh báo quan trọng**: nếu cửa hàng thuộc diện phải phát hành hóa đơn máy tính tiền cho **mọi đơn**, số lượng hóa đơn mỗi tháng rất lớn (hàng nghìn tới hàng chục nghìn). Gói 299.000đ "đã gồm hóa đơn điện tử" chỉ đứng được nếu giá mỗi hóa đơn từ nhà cung cấp đủ thấp hoặc có gói không giới hạn. Đây là câu hỏi số 1 cần hỏi MISA.

## 6. Rủi ro

| Rủi ro | Mức | Cách giảm |
|---|---|---|
| Đồng bộ lỗi làm mất/trùng đơn | Cao | Làm và thử đồng bộ đầu tiên; 3 lớp chống trùng; test hỗn loạn hằng đêm; người duyệt mã bắt buộc |
| Mã do tác tử AI viết sai ở phần tiền/sổ kho | Cao | Lõi lấy từ bản mẫu đã có test; test bất biến chặn gộp mã; người duyệt từng dòng phần lõi |
| Chi phí hóa đơn điện tử phá giá gói | Cao | Hỏi báo giá trước G2; tách giá hóa đơn nếu cần |
| Hermes trả lời sai số | Trung bình | Công cụ tính sẵn, kiểm số, bộ đánh giá 100 câu, chạy lại mỗi lần đổi |
| Chi phí Hermes vượt thu | Trung bình | Model nhỏ, hạn mức, trần chi phí tự ngắt |
| Đối thủ thêm AI tương tự | Trung bình | Ra sớm, bám một nhóm khách, làm sâu truy vết chứng từ và kiểm soát khi chủ vắng mặt |
| Khách nhỏ chọn bản miễn phí | Trung bình | Không bán cho hộ một người; chứng minh bằng giờ công và thất thoát giảm |
| Quy định hóa đơn/thuế thay đổi | Trung bình | Lớp tích hợp nhà cung cấp tách riêng; kế toán xác nhận trước mỗi giai đoạn |
| SSD giá rẻ báo ghi xong khi chưa ghi | Thấp–Trung bình | Thử rút điện trên đúng loại máy; UPS |
| Đội nhỏ, phạm vi lớn | Cao | Không mở giai đoạn sau khi chưa qua mốc |
