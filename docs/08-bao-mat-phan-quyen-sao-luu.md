# 08 · Bảo mật, phân quyền, sao lưu

## 1. Vai trò và ma trận quyền

Năm vai trò: **chủ** (owner), **quản lý** (manager), **thu ngân** (cashier), **thủ kho** (stockkeeper), **kế toán** (accountant). Ma trận đầy đủ 39 quyền: `specs/permissions/permissions.csv` — bản mẫu nạp thẳng file này, nên ma trận là **một nguồn duy nhất** cho code, test và tài liệu.

Ký hiệu: **Y** làm được · **P** làm được khi quản lý/chủ nhập PIN duyệt tại chỗ · **N** không.

Những ô đáng chú ý:

| Quyền | Chủ | QL | TN | Kho | KT | Ý đồ |
|---|---|---|---|---|---|---|
| `sale.discount_over_limit`, `sale.price_override`, `order.void` | Y | Y | P | N | N | Ba kẽ hở thất thoát phổ biến nhất tại quầy đều cần người thứ hai |
| `payment.manual_attest` | Y | Y | P | N | N | Xác nhận chuyển khoản tay luôn có người chịu trách nhiệm |
| `drawer.open_no_sale`, `cash.move` | Y | Y | P | N | N | Mở két không bán, thu/chi quỹ |
| `receipt.post`, `stock.adjust` | Y | Y | N | P | N | Thủ kho lập, người khác duyệt (tách nhiệm vụ) |
| `report.profit`, `hermes.ask_profit` | Y | **N** | N | N | Y | Mặc định chỉ chủ và kế toán thấy lãi gộp |
| `draft.approve` | Y | N | N | N | N | Chỉ chủ duyệt phiếu do Hermes soạn |

Quy tắc duyệt: người duyệt phải có quyền **Y** với đúng thao tác; **không tự duyệt cho mình**; mọi lần duyệt ghi `approved_by` trên chứng từ và nhật ký. G3 cho phép chủ tùy chỉnh ma trận theo cửa hàng.

## 2. Xác thực

| Ai | Ở đâu | Cách |
|---|---|---|
| Nhân viên | Quầy | PIN 4–6 số (băm scrypt + muối riêng). Sai 5 lần khóa 5 phút. Tự khóa màn hình sau 5 phút không thao tác. PIN đồng bộ xuống quầy dạng băm để đăng nhập khi mất mạng |
| Chủ, quản lý, kế toán | Web | Số điện thoại + mật khẩu hoặc OTP; JWT 15 phút + refresh 30 ngày xoay vòng; thao tác nhạy cảm (duyệt phiếu, đổi quyền, thu hồi máy) yêu cầu xác thực lại |
| Máy quầy | API | Ghép máy bằng mã 8 ký tự (15 phút, dùng 1 lần) do chủ tạo → token thiết bị dài hạn, lưu bằng **Windows DPAPI**; đám mây chỉ lưu băm; thu hồi được |
| AI gateway → MCP | Nội bộ | JWT 5 phút cho từng câu hỏi |
| payOS → API | Công khai | Xác minh chữ ký HMAC trên mọi webhook |

## 3. Bảo vệ dữ liệu tại quầy

- **CSDL**: SQLite với trigger bất biến (chặn sửa/xóa chứng từ). Trigger không chống được người có quyền quản trị máy — vì vậy có **nhật ký chuỗi băm** (mục 5) và **đám mây giữ bản gốc** của mọi sự kiện.
- **Mã hóa CSDL quầy (khuyến nghị từ G2)**: SQLCipher (ví dụ qua bản dựng `better-sqlite3` hỗ trợ mã hóa), khóa giữ bằng DPAPI. Đánh đổi: phức tạp hơn khi hỗ trợ khôi phục; lợi: nhân viên chép file CSDL về không đọc được.
- **Cấu hình máy quầy**: tài khoản Windows chuẩn (không quản trị) tự đăng nhập vào ứng dụng ở chế độ toàn màn hình; cập nhật Windows ngoài giờ bán; tắt chế độ ngủ khi đang mở ca.

## 4. Bảo vệ dữ liệu trên đám mây

- **TLS** mọi kết nối; HSTS cho web.
- **RLS** theo `tenant_id` + `store_ids` trên mọi bảng nghiệp vụ; API kết nối bằng role **không phải chủ bảng** để RLS có hiệu lực. Test tự động: người dùng cửa hàng A gọi mọi endpoint với id của cửa hàng B → 0 dòng (AT-29).
- **Role CSDL tối thiểu**: `app_api`, `app_apply`, `app_ai_ro` (chỉ SELECT view `v_ai_*` + INSERT `drafts`), `app_report`.
- **Bí mật** (checksum key payOS, khóa API hóa đơn, khóa model) trong biến môi trường do trình quản lý bí mật cấp; không nằm trong mã nguồn hay CSDL.
- **Cổng điền số Hermes**: `fact_catalog` (bản sao `catalog.fact_labels`) chỉ xuất bản khi mọi mã trong `mcp.grounding.contracts` đã có nhãn — thiếu mã thì không ghi. Cổng điền số chỉ đọc giá trị theo `code` từ cơ sở fact đã kiểm; mẫu trả lời của model không chứa chữ số tự do cho các nhãn chỉ tiêu.
- **Nhật ký truy cập** web và API giữ 90 ngày.

## 5. Nhật ký kiểm toán chuỗi băm

Mỗi dòng: `hash = sha256(prev_hash | at | user | action | entity | entity_id | details)`.

- Ghi **trong cùng giao dịch** với chứng từ — chứng từ thành công thì nhật ký thành công.
- Sửa lén một dòng (kể cả sau khi vô hiệu trigger) → `verifyAuditChain` chỉ ra đúng dòng hỏng (test đã có).
- Xóa các dòng **cuối** không làm hỏng chuỗi → đám mây nhận nhật ký liên tục (`/v1/sync/audit`) và lưu `device_audit_seq`; thiếu đoạn cuối so với số đã nhận là dấu hiệu bị xóa.
- Những hành động luôn ghi: đăng nhập/sai PIN, bán, hủy, trả, sửa giá, giảm giá vượt mức, mở két không bán, thu/chi quỹ, chốt ca, nhập/điều chỉnh/kiểm kê, đổi giá/hàng hóa, đổi quyền, ghép/thu hồi máy, khôi phục bản sao, duyệt phiếu, xuất dữ liệu.

## 6. Sao lưu và khôi phục

| Nơi | Cách | Tần suất | Giữ |
|---|---|---|---|
| Quầy → ổ thứ hai/USB | SQLite online backup API (không cần dừng bán) | Mỗi giờ + khi chốt ca | 7 ngày theo giờ, 30 ngày theo ca |
| Quầy → đám mây | Bản sao mã hóa (khóa theo cửa hàng) | Hằng ngày khi chốt ca cuối | 30 ngày |
| Đám mây (Postgres) | Base backup + lưu trữ WAL liên tục | Base hằng ngày, WAL liên tục | Khôi phục theo thời điểm 30 ngày; bản tháng giữ 12 tháng |
| Object storage | Bật versioning, khóa xóa | — | Theo chính sách trên |

- **Diễn tập khôi phục hằng tháng** (AT-30) cho cả quầy và đám mây; ghi biên bản thời gian khôi phục.
- Khôi phục quầy từ bản sao → quy trình epoch mới ở `docs/04` mục 6 (AT-31).
- Cập nhật ứng dụng: luôn sao lưu trước khi chạy migration; migration chỉ đi tiến; lỗi thì giữ bản cũ và báo về (AT-32).

## 7. Dữ liệu cá nhân

- Dữ liệu cá nhân trong hệ thống: tên, SĐT nhân viên; (G3) tên, SĐT khách ghi nợ.
- Thu thập tối thiểu; che SĐT khi hiển thị cho vai trò không cần (`09•••••123`).
- Hợp đồng/điều khoản với chủ cửa hàng: ai là bên kiểm soát dữ liệu, mục đích, thời hạn lưu, chuyển dữ liệu ra nước ngoài (nếu dùng model nước ngoài), quyền xóa.
- **Cần luật sư xác nhận** nghĩa vụ theo quy định bảo vệ dữ liệu cá nhân hiện hành trước khi thu thập dữ liệu khách hàng ở G3 (`docs/13`).

## 8. Ứng phó sự cố (tối thiểu cho thí điểm)

| Sự cố | Việc làm ngay |
|---|---|
| Nghi lộ token thiết bị | Thu hồi máy trên web, ghép lại; xem nhật ký đồng bộ của máy |
| Nghi lộ checksum key payOS | Đổi khóa trên payOS, cập nhật bí mật; rà webhook trong khoảng nghi ngờ |
| Bất thường `device_seq_reused` hoặc sự kiện bị từ chối | Dừng phát hành bản mới; điều tra trong 24 giờ |
| Mất dữ liệu đám mây | Khôi phục theo thời điểm; quầy tự đẩy lại sự kiện còn trong outbox (outbox chỉ xóa sau 30 ngày kể từ khi đã gửi) |
