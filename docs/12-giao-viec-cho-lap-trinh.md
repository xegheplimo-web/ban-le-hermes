# 12 · Giao việc cho lập trình (người và tác tử AI)

## 1. Quy tắc viết mã (đưa nguyên văn vào mọi nhiệm vụ)

1. **Tiền là số nguyên đồng; số lượng là số nguyên phần nghìn.** Không `float`, không `Number` có phần lẻ cho tiền. Nhân-chia dùng `mulDivRound`/`mulDivFloor` (BigInt).
2. **Mọi lệnh ghi đi qua dịch vụ nghiệp vụ** (`PosStore` / dịch vụ API), không ghi thẳng bảng từ giao diện hay route.
3. **Một chứng từ = một giao dịch CSDL** gồm chứng từ + dòng + thanh toán + sổ kho + outbox + nhật ký.
4. **Không sửa/xóa chứng từ đã chốt.** Không viết migration xóa trigger bất biến.
5. **Lỗi trả mã ổn định** từ bảng ở `docs/05` mục 6; thêm mã mới thì thêm vào bảng.
6. **Kiểm tra quyền trước giao dịch** qua `authorize()`; quyền mới thêm vào `permissions.csv` trước.
7. **Migration chỉ đi tiến**, có test chạy trên bản sao CSDL thật.
8. **Mỗi thay đổi kèm test**; thay đổi đụng tiền/sổ kho/đồng bộ kèm test thuộc tính hoặc tiêm lỗi.
9. Không thêm thư viện mới vào `packages/domain` (giữ thuần, không I/O).
10. Không ghi log dữ liệu nhạy cảm (PIN, token, checksum key, SĐT khách).

## 2. Danh sách nhiệm vụ G1 (theo thứ tự phụ thuộc)

| Mã | Nhiệm vụ | Phụ thuộc | Đầu vào | Xong khi |
|---|---|---|---|---|
| E1 | Dựng monorepo, CI chạy test, lint, kiểm kiểu | — | `docs/02` mục 2 | CI xanh với `reference-impl` chuyển vào `packages/domain` + `packages/pos-core` |
| E2 | `pos-core` trên `better-sqlite3` (thay `node:sqlite`), migration v1 = `pos-sqlite.sql` | E1 | `specs/db/pos-sqlite.sql`, `reference-impl` | 37 test cũ xanh trên `better-sqlite3`; test giết tiến trình 30 lần |
| E3 | `db-cloud`: migration Postgres, role, RLS, partition | E1 | `specs/db/cloud-postgres.sql` | Test RLS chéo cửa hàng = 0 dòng (AT-29) |
| E4 | API đồng bộ `push`/`pull`/`audit` + bộ áp dụng sự kiện (khóa theo cửa hàng) | E2, E3 | `docs/04`, `openapi.yaml`, `reference-impl/src/cloud.ts` | Test `sync-cloud` chạy lại trên Postgres thật; toxiproxy 100 lần cắt mạng (AT-03) |
| E5 | Ghép máy, token thiết bị (DPAPI), thu hồi | E4 | `docs/08` mục 2 | Máy bị thu hồi không đẩy được, vẫn bán |
| E6 | Electron: tiến trình main sở hữu CSDL, IPC có kiểu, utility process đồng bộ | E2, E4 | `docs/02` mục 2 | Bán được 1 đơn đầu-cuối, đồng bộ lên đám mây |
| E7 | Màn hình thu ngân + phím tắt + máy quét HID | E6 | `docs/09`, `prototype/thu-ngan.html` | AT-04, AT-08, AT-09 |
| E8 | In bill ESC/POS + hàng đợi in + in lại | E6 | `docs/06` mục 4 | AT-07 |
| E9 | Ca: mở, thu/chi, chốt mù, in phiếu chốt | E7 | `docs/05` mục 3 | AT-19 |
| E10 | Trả hàng, hủy đơn | E7 | `docs/05` mục 4 | AT-17, AT-18 |
| E11 | Hàng hóa, mã vạch, nhập file, in tem | E6 | `specs/import/` | AT-34 |
| E12 | Phiếu nhập, điều chỉnh, kiểm kê, thẻ kho | E6 | `docs/05` mục 5 | AT-12, AT-15 |
| E13 | Báo cáo tại máy + xuất Excel | E7, E12 | `docs/03` mục 6 | AT-24, AT-25 |
| E14 | Sao lưu/khôi phục, epoch | E4 | `docs/04` mục 6, `docs/08` mục 6 | AT-30, AT-31 |
| E15 | Cập nhật tự động có chữ ký, chặn khi mở ca | E6 | `docs/08` | AT-32 |
| E16 | Web tối thiểu: người dùng, máy quầy, bất thường | E3, E4 | `openapi.yaml` | — |
| E17 | Script hiệu năng 10.000 SKU, thử rút điện | E7 | `docs/10` mục 4 | AT-02, AT-09, AT-10 |

G2 (sau Mốc 1): E20 payOS + đối soát · E21 hóa đơn điện tử · E22 trình nhập dữ liệu cũ · E23 web trên điện thoại · E24 `retail-mcp` · E25 AI gateway · E26 bộ đánh giá Hermes + dữ liệu cố định · E27 hạn mức và đo chi phí.

## 3. Mẫu giao nhiệm vụ cho tác tử AI

```text
NHIỆM VỤ: {mã} — {tên}

BỐI CẢNH: Phần mềm bán lẻ offline-first cho minimart Việt Nam. Đọc trước:
- docs/00-tong-quan-va-quyet-dinh.md (8 nguyên tắc bất biến)
- {các tài liệu đầu vào trong bảng}
- reference-impl/src/{file liên quan} — đây là cài đặt tham chiếu ĐÃ CÓ TEST, giữ nguyên hành vi.

PHẠM VI: {liệt kê file/được phép sửa}
KHÔNG ĐƯỢC: sửa specs/permissions/permissions.csv, xóa trigger bất biến, dùng số thực cho tiền,
            ghi bảng trực tiếp ngoài dịch vụ nghiệp vụ, tắt/bỏ qua test.

XONG KHI:
1. {tiêu chí AT-xx}
2. Toàn bộ test cũ vẫn xanh; thêm test cho hành vi mới (kể cả trường hợp lỗi).
3. Mô tả PR: thay đổi gì, test nào chứng minh, rủi ro còn lại.

QUY TẮC VIẾT MÃ: (dán mục 1 của docs/12)
```

## 4. Danh sách duyệt mã của người duyệt chính

Áp dụng cho mọi PR chạm `pos-core`, bộ áp dụng sự kiện, thanh toán, quyền, migration:

- [ ] Có phép tính tiền nào không qua hàm trong `money.ts`/`util.ts`?
- [ ] Mọi ghi chứng từ có nằm trong **một** `tx()` cùng outbox và nhật ký?
- [ ] Kiểm tra quyền và PIN có nằm **ngoài** giao dịch (để số lần sai PIN không bị rollback)?
- [ ] Có đường nào tạo đơn mà không qua chống trùng `client_txn_id`?
- [ ] Có đường nào ghi `provider_verified` mà không qua intent đã xác minh?
- [ ] Áp dụng sự kiện có idempotent theo `event_id` và đúng thứ tự `device_seq`?
- [ ] Có chỗ nào **từ chối** sự thật nghiệp vụ thay vì gắn cờ bất thường?
- [ ] Migration có giữ trigger bất biến và có test trên bản sao CSDL thật?
- [ ] Có log lộ PIN/token/khóa?
- [ ] Test mới có thật sự thất bại nếu bỏ phần sửa? (chạy thử đảo ngược)

## 5. Định nghĩa "xong" chung

Một nhiệm vụ chỉ xong khi: mã đã duyệt · test xanh trên CI · tài liệu liên quan đã cập nhật (bảng mã lỗi, quyền, API) · người kiểm thử nghiệp vụ đã chạy kịch bản tay (nếu có giao diện).
