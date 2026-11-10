# Bản mẫu tham chiếu phần lõi

Cài đặt chạy được của những phần **khó và dễ sai nhất**: bán hàng nguyên tử, chống trùng, trả/hủy, ca, sổ kho, giá vốn bình quân, đồng bộ quầy ⇄ đám mây, xác minh webhook payOS, kiểm số câu trả lời Hermes.

Không có giao diện. Mục đích: là **chuẩn hành vi** để đội lập trình (hoặc tác tử AI) chuyển vào sản phẩm thật mà không đổi hành vi — 37 bài test đi theo.

## Chạy

Cần Node.js ≥ 22.18 (dùng `node:sqlite` và chạy TypeScript trực tiếp). **Không cần cài thư viện nào.**

```bash
cd reference-impl
npm test              # 61 test, ~15 giây
npm run test:crash    # thử giết tiến trình giữa lúc bán (mặc định 8 vòng; CRASH_ROUNDS=30 cho đợt đêm)
```

## Cấu trúc

| File | Nội dung |
|---|---|
| `src/pos.ts` | `PosStore` — mọi lệnh tại quầy: ca, bán, hủy, trả, nhập, điều chỉnh, kiểm kê, outbox, áp dụng dữ liệu kéo về |
| `src/cloud.ts` | `CloudSim` — áp dụng sự kiện, giá vốn bình quân, bất thường, kéo thay đổi, payOS, đối soát, báo cáo |
| `src/sync.ts` | Một vòng đồng bộ: đẩy rồi kéo |
| `src/money.ts` | Thành tiền, phân bổ giảm giá (phần dư lớn nhất), hoàn tiền trả từng phần |
| `src/permissions.ts` | Nạp ma trận quyền từ `../specs/permissions/permissions.csv` |
| `src/audit.ts` | Nhật ký chuỗi băm |
| `src/payos.ts` | Ký/xác minh webhook payOS |
| `src/grounding.ts` | Kiểm số câu trả lời Hermes: `bindFacts` điền số theo mã `{{code}}`, `checkGrounded` lớp dự phòng |
| `src/facts.ts` | Danh mục mã chỉ tiêu: nhãn → mã qua `fact_catalog`, cổng xuất bản `publishFactCatalog` |
| `src/fact_numbers.ts` | Cổng điền số: đọc giá trị theo `code` từ cơ sở fact đã kiểm, format tiếng Việt |
| `src/db.ts` | Mở CSDL với PRAGMA bắt buộc; nạp `../specs/db/pos-sqlite.sql` |
| `test/*.test.ts` | Test theo tiêu chí nghiệm thu (AT-xx) |

Schema quầy **không chép lại** ở đây — `db.ts` nạp thẳng `specs/db/pos-sqlite.sql`, nên đặc tả và mã không thể lệch nhau.

## Khác gì với sản phẩm thật

| Ở đây | Sản phẩm |
|---|---|
| `node:sqlite` | `better-sqlite3` trong tiến trình main của Electron |
| `CloudSim` trên SQLite trong bộ nhớ | API Fastify + PostgreSQL (`specs/db/cloud-postgres.sql`) |
| Gọi hàm trực tiếp | HTTP theo `specs/api/openapi.yaml` |
| Không có phiên đăng nhập | Phiên PIN tại quầy; `authorize()` dùng người đang đăng nhập |
| SIGKILL | Cần thêm thử rút điện thật (AT-02) |
