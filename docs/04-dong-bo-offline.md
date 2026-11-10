# 04 · Đồng bộ và vận hành khi mất mạng

Cài đặt mẫu: `reference-impl/src/pos.ts` (phía quầy), `cloud.ts` (phía đám mây), `sync.ts` (vòng đồng bộ). Test: `test/sync-cloud.test.ts`, `test/crash.test.ts`.

## 1. Nguyên tắc

> **Quầy báo sự thật. Đám mây ghi nhận và gắn cờ, không từ chối.**

Khi quầy đã thu tiền và khách đã mang hàng ra khỏi cửa, đó là sự thật. Nếu đám mây "từ chối" đơn đó (vì tồn không đủ, vì giá đã đổi), sổ sách sẽ lệch với thực tế. Vì vậy đám mây chỉ từ chối sự kiện **sai định dạng** hoặc **từ máy không được phép**; mọi điều bất thường khác thành một dòng `anomalies` cho chủ xử lý.

Ba loại dữ liệu, ba chủ sở hữu:

| Loại | Nơi được ghi | Quầy làm gì khi mất mạng |
|---|---|---|
| Giao dịch (đơn, trả, ca, nhập, kiểm kê, điều chỉnh) | **Quầy** tạo, đám mây áp dụng | Ghi bình thường vào outbox |
| Danh mục (hàng, mã vạch, giá, người dùng, cài đặt) | **Đám mây** (web quản trị) | Dùng bản đã kéo gần nhất |
| Số dư tồn, giá vốn | **Đám mây** tính | Hiển thị số dư gần nhất + biến động cục bộ chưa áp dụng |

Ngoại lệ có kiểm soát: "thêm nhanh hàng khi quét mã chưa có" (quyền `product.quick_add`, thu ngân cần quản lý duyệt) — quầy tạo hàng tạm `origin=quick_add`; nếu mã vạch trùng với hàng tạo trên web trong lúc mất mạng, đám mây gắn cờ `barcode_conflict` để chủ gộp.

## 2. Outbox và ba lớp chống trùng

Mỗi chứng từ ghi **trong cùng giao dịch SQLite** với một dòng `outbox` có `device_seq` tăng liên tục (không nhảy cóc — giao dịch lỗi thì seq cũng không bị dùng).

| Lớp | Khóa | Chặn được |
|---|---|---|
| 1. Lệnh từ giao diện | `client_txn_id` (sinh khi bắt đầu thanh toán) + băm nội dung | Bấm thanh toán nhiều lần; gửi lại sau khi treo; mất điện giữa lúc thanh toán rồi làm lại |
| 2. Sự kiện | `event_id` (UUID) | Đẩy lại sau khi mất phản hồi |
| 3. Thứ tự | `(device_id, epoch, device_seq)` liên tục | Sự kiện bị thiếu, gửi lộn thứ tự, máy bị khôi phục từ bản sao cũ |

## 3. Giao thức

```mermaid
sequenceDiagram
  participant Q as Quầy (SQLite)
  participant A as API đám mây
  participant P as PostgreSQL
  Note over Q: Bán hàng: 1 giao dịch = đơn + dòng + tiền + sổ kho + outbox(seq=n)
  Q->>A: POST /v1/sync/push {events seq n..m}
  loop từng sự kiện theo seq
    A->>P: BEGIN; INSERT events_inbox (event_id) — trùng thì bỏ qua
    A->>P: áp dụng: chứng từ, sổ kho, giá vốn, tổng hợp ngày, bất thường, change_log
    A->>P: devices.last_applied_seq = seq; COMMIT
  end
  A-->>Q: applied_through_seq, expected_next_seq, kết quả từng sự kiện
  Q->>Q: đánh dấu outbox đã gửi tới applied_through_seq
  loop đến khi has_more = false
    Q->>A: GET /v1/sync/pull?cursor=c
    A-->>Q: thay đổi (hàng, mã, giá, người dùng, số dư tồn), device_applied_seq
  end
  Q->>Q: MỘT giao dịch: áp dụng mọi trang, server_applied_seq = device_applied_seq
```

**Luôn đẩy trước, kéo sau.** Kéo xong mới cập nhật `server_applied_seq`.

**Tồn hiển thị tại quầy**

```
tồn_hiển_thị = số_dư_đám_mây (lần kéo gần nhất)
             + tổng biến động cục bộ có device_seq > server_applied_seq
```

Vì số dư đám mây đã bao gồm mọi sự kiện của máy này tới `device_applied_seq`, công thức không bao giờ cộng trùng — kể cả khi phản hồi của lần đẩy bị mất (test "mất phản hồi khi đẩy").

**Áp dụng mọi trang trong một giao dịch**: nếu áp dụng từng trang, giữa hai trang số dư có thể đã gồm sự kiện mới mà `server_applied_seq` chưa tăng → hiển thị cộng trùng tạm thời.

## 4. Hai quầy cùng mất mạng

Ví dụ của bản nhận xét: còn 1 hộp sữa, hai quầy mất liên lạc với nhau, mỗi quầy bán 1 hộp.

- Ở quầy, khách phải cầm hộp sữa tới. Hai quầy cùng bán được "hộp cuối cùng" nghĩa là **trên kệ thực ra có 2 hộp** — sổ đã sai từ trước (quên nhập phiếu, đếm sai, hàng về chưa ghi).
- Mỗi lần bán là một dòng trừ kho (−1). Cộng theo thứ tự nào cũng ra −1. Không có gì "xung đột".
- Đám mây ghi nhận cả hai đơn, tồn thành −1, gắn cờ `negative_stock` → chủ biết cần kiểm kê món này.
- Giá vốn đơn thứ hai ước theo giá nhập gần nhất (`docs/03` mục 5).

Kết luận: **không cần máy điều phối trong mạng LAN** và không cần chặn bán khi tồn ≤ 0. Cài đặt `block_sale_when_out_of_stock` mặc định **tắt** (bật thì quầy cảnh báo, quản lý xác nhận để bán tiếp).

Điều duy nhất quầy không thấy khi mất mạng là **đơn của quầy kia** — tồn hiển thị ở mỗi quầy sẽ khớp lại sau lần kéo kế tiếp (test "báo cáo khớp sổ gốc" phải đồng bộ quầy A lần nữa sau quầy B).

## 5. Bảng xử lý tình huống

| Tình huống | Hành vi |
|---|---|
| Đẩy được nhưng mất phản hồi | Gửi lại: đám mây trả `duplicate`; kéo về thấy `device_applied_seq` đã tăng → tự đánh dấu đã gửi |
| Đám mây nhận seq bị thiếu (có 5, nhận 7) | Dừng ở 5, trả `expected_next_seq = 6`; quầy gửi lại từ 6 |
| Seq đã dùng nhưng `event_id` khác | `rejected: SEQ_REUSED` + bất thường `device_seq_reused` (lỗi nghiêm trọng: máy bị khôi phục từ bản sao cũ mà không ghép lại) |
| Sự kiện sai định dạng | `rejected` + dừng; quầy hiện cảnh báo "cần hỗ trợ", **vẫn bán bình thường** |
| Máy bị thu hồi | `DEVICE_NOT_AUTHORIZED`; quầy vẫn bán, hiện cảnh báo đỏ "máy chưa được phép đồng bộ" |
| Giá đổi trên web khi quầy mất mạng | Quầy bán giá cũ (sự thật); đám mây ghi đúng giá đã bán; có mạng thì nhận giá mới |
| Trả hàng một đơn bán ở quầy khác khi mất mạng | Chỉ trả được nếu đơn gốc đã có trong CSDL quầy (đã kéo về). Không có → cần mạng (G3 hiển thị rõ lý do) |
| Hai quầy cùng trả một dòng khi mất mạng | Đám mây ghi nhận cả hai, gắn cờ `over_return` (lỗi) cho chủ xử lý |
| Đồng hồ máy quầy sai | Giữ thời gian máy làm `occurred_at` (chứng từ khớp bill đã in), lưu `received_at` của đám mây; lệch > 5 phút → bất thường `clock_skew`, quầy hiện cảnh báo |
| Mất mạng 8 giờ | Bán bình thường; có mạng đẩy theo lô 200 sự kiện; mục tiêu xong ≤ 2 phút cho 500 đơn (AT-46) |

## 6. Khôi phục máy quầy từ bản sao lưu

Nguy cơ: bản sao cũ hơn những gì đã đồng bộ → seq trên máy nhỏ hơn seq đám mây đã áp dụng, đơn mới sẽ dùng lại seq cũ.

Quy trình bắt buộc:
1. Khôi phục CSDL → ứng dụng phát hiện (cờ trong `meta`) và **chặn bán** cho tới khi ghép lại.
2. Ghép lại (`/v1/devices/pair` với `restore_from_backup = true`) → đám mây cấp **epoch mới**, seq đếm lại từ 1 trong epoch mới.
3. Kéo toàn bộ danh mục và số dư; đơn có trong bản sao mà đám mây đã có → bỏ qua theo `event_id`; đơn có trên đám mây mà bản sao không có → vẫn nằm trên đám mây (đã an toàn).
4. Ghi nhật ký `device.restored` và bất thường để chủ biết.

## 7. Nhịp và lô

| Thông số | Giá trị đề xuất |
|---|---|
| Đẩy | Ngay sau mỗi chứng từ; lô tối đa 200 sự kiện |
| Kéo | Mỗi 15 giây khi rảnh; ngay sau khi đẩy xong |
| Khi lỗi | Lùi dần 5s → 15s → 30s → 60s → 120s |
| Trang kéo | 500 thay đổi |
| Hiển thị cho thu ngân | Biểu tượng mạng + "Chưa đồng bộ: N" khi N > 0 hoặc lần đồng bộ cuối > 5 phút |
