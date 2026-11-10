# Phần mềm bán lẻ có Hermes AI — bộ thiết kế triển khai

Bộ này biến tài liệu định hướng 10 trang và bản nhận xét thành đặc tả mà đội lập trình (người hoặc tác tử AI) làm theo được: quyết định đã chốt, kiến trúc và quy mô, mô hình dữ liệu, giao thức đồng bộ offline, trạng thái nghiệp vụ, thanh toán và hóa đơn, thiết kế Hermes, bảo mật, giao diện, tiêu chí nghiệm thu đo được, lộ trình — kèm **phần lõi đã cài đặt mẫu, 37 bài test đều đạt**.

**Hướng duy nhất:** Windows POS offline-first cho một quầy · quản trị qua web · Hermes trên đám mây, chỉ đọc qua công cụ · AI làm sau khi sổ bán hàng và sổ kho đã đúng.

## Cấu trúc

```
docs/
  00-tong-quan-va-quyet-dinh.md   6 quyết định, 8 nguyên tắc bất biến, điểm khác PDF/bản nhận xét
  01-pham-vi-chuc-nang.md         Chức năng theo G1–G4, mốc chuyển giai đoạn
  02-kien-truc-va-quy-mo.md       Sơ đồ, công nghệ, monorepo, ước lượng tải 3 → 1.000 cửa hàng
  03-mo-hinh-du-lieu.md           Quy ước tiền/số lượng, phân bổ giảm giá, hoàn tiền, giá vốn bình quân
  04-dong-bo-offline.md           Outbox, 3 lớp chống trùng, giao thức đẩy/kéo, hai quầy mất mạng, khôi phục
  05-nghiep-vu-va-trang-thai.md   Luồng bán, máy trạng thái, công thức chốt ca, bảng mã lỗi
  06-thanh-toan-va-hoa-don.md     payOS (webhook có chữ ký), xác nhận tay, đối soát, hóa đơn máy tính tiền
  07-hermes-ai.md                 AI gateway + MCP, lời nhắc hệ thống, kiểm số, chi phí, chọn model
  08-bao-mat-phan-quyen-sao-luu.md Quyền, xác thực, RLS, nhật ký chuỗi băm, sao lưu
  09-giao-dien.md                 6 khu vực, màn hình thu ngân, phím tắt, web cho chủ, hội thoại Hermes
  10-nghiem-thu-va-kiem-thu.md    Bất biến vs ngưỡng, kế hoạch test, thử rút điện, chạy song song
  11-lo-trinh-doi-ngu-chi-phi.md  Ước lượng công, đội tối thiểu, chọn cửa hàng thí điểm, kinh tế đơn vị, rủi ro
  12-giao-viec-cho-lap-trinh.md   Quy tắc viết mã, 17 nhiệm vụ G1, mẫu giao việc cho tác tử AI, danh sách duyệt mã
  13-viec-can-xac-minh.md         Pháp lý, đối tác, AI, vận hành — cái gì phải đóng trước giai đoạn nào

specs/
  db/pos-sqlite.sql               CSDL quầy (trigger bất biến, outbox, view tồn) — bản mẫu nạp trực tiếp
  db/cloud-postgres.sql           CSDL đám mây (RLS, partition, view cho Hermes) — đã kiểm cú pháp
  api/openapi.yaml                31 đường dẫn, 33 thao tác — đã kiểm hợp lệ OpenAPI 3.1
  mcp/hermes-tools.json           17 công cụ cho Hermes (quyền, che dữ liệu, giai đoạn)
  permissions/permissions.csv     Ma trận 39 quyền × 5 vai trò — một nguồn cho mã, test, tài liệu
  tests/acceptance-cases.csv      47 tiêu chí nghiệm thu AT-01…AT-47
  hermes-eval/questions.jsonl     100 câu đánh giá Hermes, 10 nhóm (gồm vượt quyền, tiêm lệnh, không dấu)
  import/                         File mẫu nhập hàng hóa + hướng dẫn ánh xạ cột

reference-impl/                   Phần lõi TypeScript chạy được + 37 test (không cần cài thư viện)
prototype/thu-ngan.html           Màn hình thu ngân bấm được (mở bằng trình duyệt)
```

## Chạy bản mẫu

```bash
cd reference-impl
npm test          # Node.js ≥ 22.18
```

## Bắt đầu từ đâu

1. Đọc `docs/00` và `docs/13` — chốt những gì còn mở.
2. Mở `prototype/thu-ngan.html` để thấy màn hình quan trọng nhất.
3. Giao `docs/12` cho đội lập trình: nhiệm vụ E1–E17, theo thứ tự.
