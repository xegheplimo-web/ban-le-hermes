## Thẻ
T0X — <tên thẻ>

## Thay đổi
- ...

## Bằng chứng
- [ ] Commit test đỏ: <link> — kết quả đỏ: <dán>
- [ ] Toàn bộ test xanh trên ubuntu và windows (link CI)
- [ ] Tài liệu đã cập nhật: <file>
- [ ] PR chạm vùng [Bảo vệ] đã có kết quả **verify độc lập** (đảo ngược phần sửa → test đỏ lại): <link/kết quả>

## Chạm vùng [Bảo vệ]?
- [ ] Không
- [ ] Có: <file> — người duyệt chính cần đọc từng dòng

## Checklist người duyệt (11 mục — nguồn chuẩn duy nhất)

**Tiền**
- [ ] 1. Mọi phép tính tiền đi qua `money.ts` / `mulDiv*` (không số thực)?

**Giao dịch**
- [ ] 2. Mọi ghi chứng từ nằm trong **MỘT** giao dịch cùng outbox và nhật ký?
- [ ] 3. Kiểm quyền và PIN nằm **ngoài** giao dịch (số lần sai PIN không bị rollback)?

**Chống trùng & intent**
- [ ] 4. Mọi đường tạo đơn đi qua `client_txn_id`?
- [ ] 5. `provider_verified` chỉ ghi qua intent đã xác minh **và chưa dùng**?

**Kho**
- [ ] 6. Không ghi số dư tồn bằng giá trị tuyệt đối — chỉ qua `postMovement`?
- [ ] 7. Bộ áp dụng sự kiện: chống trùng theo `event_id`, đúng `device_seq`, **gắn cờ** thay vì
      từ chối sự thật nghiệp vụ?
- [ ] 8. Bảng/view mới có RLS + policy (test phủ RLS bắt được)?

**Migration**
- [ ] 9. Migration chỉ đi tiến, giữ trigger bất biến, có test trên bản sao CSDL thật?

**Test**
- [ ] 10. Giá trị kỳ vọng do người tính (không chép output mã)? Thử đảo ngược phần sửa → test đỏ lại?

**Bảo mật**
- [ ] 11. Không log lộ PIN/token/khóa/checksum?

## Rủi ro còn lại
- ...
