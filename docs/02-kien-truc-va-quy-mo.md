# 02 · Kiến trúc, công nghệ và quy mô

## 1. Sơ đồ tổng thể

```mermaid
flowchart LR
  subgraph CH["Tại cửa hàng"]
    SC["Máy quét mã vạch (HID)"] --> POS
    POS["Ứng dụng quầy Windows<br/>Electron + React"] --> LDB[("SQLite WAL<br/>sổ cục bộ + outbox")]
    POS --> PR["Máy in bill / tem"]
  end
  subgraph CL["Đám mây"]
    API["API (Fastify)"] --> PG[("PostgreSQL")]
    WK["Worker: áp dụng sự kiện, hóa đơn,<br/>xuất file, đối soát, cảnh báo"] --> PG
    WEB["Web quản trị (React, PWA)"] --> API
    GW["AI gateway: phiên, quyền,<br/>hạn mức, kiểm số, nhật ký"] --> MCP["retail-mcp<br/>chỉ đọc view v_ai_*"]
    MCP --> PG
    OBJ[("Object storage: sao lưu,<br/>file xuất, kết quả công cụ")]
  end
  LDB <-->|"push / pull HTTPS"| API
  GW --> LLM["Model qua API kiểu OpenAI<br/>(Hermes 4 hoặc model khác)"]
  API -->|"tạo link QR"| PAYOS["payOS"]
  PAYOS -->|"webhook có chữ ký"| API
  WK --> MEI["MISA meInvoice"]
  OWNER["Chủ / quản lý (điện thoại)"] --> WEB
```

**Ba đường tách biệt** — đây là quyết định kiến trúc quan trọng nhất:

1. **Đường tính tiền** (quầy ↔ SQLite cục bộ): không mạng, không máy chủ, không AI.
2. **Đường đồng bộ** (outbox ↔ API): chạy nền, lỗi bao nhiêu lần cũng an toàn.
3. **Đường AI** (web ↔ gateway ↔ MCP ↔ view chỉ đọc): hỏng hoàn toàn thì quầy vẫn bán (AT-42).

## 2. Công nghệ

| Thành phần | Chọn | Vì sao | Phương án thay |
|---|---|---|---|
| Ứng dụng quầy | **Electron + React + TypeScript** | Một ngôn ngữ từ quầy tới máy chủ; tác tử AI viết TypeScript tốt; thư viện in ESC/POS, SQLite trưởng thành | Tauri (nhẹ hơn ~5 lần RAM nhưng phần gốc bằng Rust) |
| CSDL quầy | **SQLite, WAL, `synchronous=FULL`**, thư viện `better-sqlite3` | Giao dịch ACID, một file, sao lưu trực tuyến | — |
| Lõi nghiệp vụ | **Gói TypeScript thuần** dùng chung quầy + API | Cùng một hàm tính tiền, phân bổ, hoàn tiền ở mọi nơi | Bắt đầu từ `reference-impl/src` |
| API, worker | **Node.js 22 + Fastify** | Cùng ngôn ngữ; đủ nhanh cho tải ở mục 4 | Go nếu cần tối ưu sau 1.000 cửa hàng |
| CSDL đám mây | **PostgreSQL 16** + RLS + partition theo tháng | Ràng buộc mạnh, JSONB, hàng đợi bằng `SKIP LOCKED` (không cần Redis lúc đầu) | — |
| Web quản trị | **React (Vite), PWA** | Dùng trên điện thoại, cài như ứng dụng | — |
| AI | **AI gateway (Node) + MCP server (Node, MCP SDK)** + model qua API | Xem `docs/07` | Hermes Agent cho thí điểm |
| Hạ tầng | **Docker Compose trên VPS đặt tại Việt Nam**, Caddy (TLS), object storage tương thích S3 | Đơn giản, dữ liệu nằm trong nước | Kubernetes khi > 300 cửa hàng |

### Cấu trúc kho mã (monorepo)

```
apps/
  pos-desktop/     Electron: main (sở hữu CSDL, in, đồng bộ) + renderer React (chỉ giao diện)
  web-admin/       React PWA cho chủ/quản lý/kế toán
  api/             sync, catalog, reports, payments, invoices, imports
  worker/          áp dụng sự kiện, hóa đơn, xuất file, đối soát, cảnh báo
  ai-gateway/      phiên hội thoại, hạn mức, lời nhắc hệ thống, vòng gọi công cụ, kiểm số
  retail-mcp/      MCP server (streamable HTTP), công cụ chỉ đọc + tạo phiếu nháp
packages/
  domain/          tiền, phân bổ, hoàn tiền, mã lỗi, kiểu sự kiện (TS thuần, không I/O)
  pos-core/        schema SQLite + migration + PosStore  ← từ reference-impl
  db-cloud/        migration Postgres                   ← từ specs/db/cloud-postgres.sql
  printing/        ESC/POS (bill), TSPL (tem)
  ui-kit/          thành phần giao diện dùng chung
  test-fixtures/   dữ liệu cố định cho test và bộ đánh giá Hermes
```

### Bên trong ứng dụng quầy

- **Tiến trình main** giữ kết nối CSDL duy nhất để ghi; renderer gọi qua IPC với lệnh có kiểu (`commitSale`, `createReturn`...). Renderer **không bao giờ** chạm CSDL.
- **Đồng bộ** chạy ở utility process riêng với kết nối riêng (WAL cho phép đọc song song); ghi kết quả kéo về qua một giao dịch.
- **Máy quét** dạng bàn phím (HID): nhận diện chuỗi phím nhanh (< 50 ms/phím) kết thúc bằng Enter là mã quét, khác người gõ tay; màn hình thu ngân luôn nhận mã quét dù con trỏ đang ở đâu.
- **In** bất đồng bộ qua hàng đợi `print_jobs`; lỗi in không chặn bán.
- **Nhịp đồng bộ**: đẩy ngay sau mỗi chứng từ; kéo mỗi 15 giây khi có mạng; lùi dần tới 2 phút khi lỗi liên tiếp.

### Phần cứng tối thiểu tại quầy

| Hạng mục | Tối thiểu | Ghi chú |
|---|---|---|
| Hệ điều hành | Windows 10/11 64-bit | |
| CPU / RAM | 2 nhân / 4 GB (khuyến nghị 8 GB) | Electron dùng ~250–400 MB |
| Ổ đĩa | **SSD bắt buộc** | HDD làm mỗi lần fsync chậm hàng chục ms |
| Nguồn | **UPS khuyến nghị mạnh** | Một số SSD giá rẻ không có bảo vệ mất điện, có thể báo đã ghi khi chưa ghi — AT-02 phải chạy trên đúng loại máy sẽ bán kèm |
| Máy in | ESC/POS 58/80 mm | Danh sách máy đã thử nghiệm công bố cho khách |

## 3. Áp dụng sự kiện trên đám mây

- Mỗi sự kiện áp dụng trong **một giao dịch Postgres**: ghi `events_inbox` (khóa `event_id`), ghi chứng từ, sổ kho, số dư, bảng tổng hợp ngày, `change_log`, bất thường.
- Các sự kiện **cùng cửa hàng** áp dụng tuần tự (khóa `pg_advisory_xact_lock(hash(store_id))`) vì giá vốn bình quân phụ thuộc thứ tự. Các cửa hàng khác nhau chạy song song.
- Tải mỗi cửa hàng rất nhỏ (vài đơn/phút), nên tuần tự theo cửa hàng không phải điểm nghẽn.

## 4. Quy mô: ước lượng tải và hạ tầng

**Giả định** (cần đo lại ở thí điểm): 500 đơn/cửa hàng/ngày, 5 dòng/đơn, giờ cao điểm chiếm 12% đơn trong ngày, ~7 KB lưu trữ cho mỗi đơn (đơn, dòng, sổ kho, thanh toán, sự kiện gốc, nhật ký, kèm chỉ mục), 1,5 máy quầy/cửa hàng, 10 câu hỏi Hermes/cửa hàng/ngày.

| Quy mô | Đơn/ngày | Đơn/giây giờ cao điểm | Lưu trữ/năm | Hạ tầng gợi ý |
|---|---|---|---|---|
| Thí điểm (≤ 3) | 1.500 | < 0,1 | ~4 GB | 1 VPS 2 vCPU / 4 GB / 80 GB SSD, chạy tất cả bằng Docker Compose |
| 50 cửa hàng | 25.000 | ~0,8 | ~65 GB | VPS ứng dụng 4/8 + VPS CSDL 4/16 (hoặc Postgres dịch vụ), WAL lưu trữ liên tục |
| 300 cửa hàng | 150.000 | ~5 | ~380 GB | 2 nút ứng dụng sau cân bằng tải; Postgres 8/32 + 1 bản sao chỉ đọc cho báo cáo và Hermes |
| 1.000 cửa hàng | 500.000 | ~17 | ~1,3 TB (≈ 0,8 TB nếu chuyển `events_inbox` > 90 ngày sang lưu trữ lạnh) | Tự co giãn nút ứng dụng; Postgres 16–32 vCPU, partition tháng, giữ nóng 13 tháng, cũ hơn xuất Parquet sang object storage |
| > 3.000 | | | | Chia shard theo tenant (Citus hoặc nhiều cụm) |

Cách tính để cập nhật khi có số thật: `lưu trữ/năm ≈ số cửa hàng × đơn/ngày × 7 KB × 365`; `đơn/giây cao điểm ≈ số cửa hàng × đơn/ngày × 12% / 3.600`.

**Điểm cần theo dõi khi lớn dần**

| Dấu hiệu | Đòn bẩy |
|---|---|
| Truy vấn báo cáo làm chậm áp dụng sự kiện | Đọc báo cáo và Hermes từ bản sao chỉ đọc; dùng bảng tổng hợp ngày |
| Bảng giao dịch quá lớn | Partition tháng đã có; chuyển dữ liệu cũ sang lưu trữ lạnh |
| Nhiều máy quầy hỏi thăm liên tục | Long-poll / WebSocket thay cho hỏi 15 giây; lùi dần khi rảnh |
| Một khách hỏi Hermes quá nhiều | Hạn mức theo cửa hàng + giới hạn tốc độ ở gateway |

## 5. Độ sẵn sàng và khôi phục

| Mục | Mục tiêu |
|---|---|
| Quầy bán hàng | Không phụ thuộc đám mây. Đơn đã báo lưu: mất 0 (RPO = 0 tại máy) |
| Đám mây | Sẵn sàng 99,5%/tháng lúc đầu; RPO ≤ 5 phút (WAL lưu trữ liên tục); RTO ≤ 4 giờ |
| Hermes | Không cam kết sẵn sàng; hỏng thì web báo "trợ lý tạm ngừng", báo cáo thường vẫn dùng được |

## 6. Giám sát

Chỉ số bắt buộc từ ngày đầu thí điểm:

- **Độ trễ đồng bộ từng máy** (thời điểm sự kiện cũ nhất chưa áp dụng) — cảnh báo nếu > 1 giờ trong giờ mở cửa.
- **Số sự kiện bị từ chối** (phải luôn = 0; khác 0 là lỗi nghiêm trọng).
- **Bất thường mới theo loại** (tồn âm, chênh quỹ, sửa giá...).
- **Webhook payOS**: tỷ lệ sai chữ ký, tiền về không gắn đơn.
- **Hóa đơn**: số đang chờ, thất bại, thời gian từ bán tới phát hành.
- **Hermes**: số câu/ngày, tỷ lệ không qua kiểm số, độ trễ p95, chi phí lũy kế tháng.
- **Phiên bản ứng dụng quầy** đang chạy ở từng cửa hàng.
