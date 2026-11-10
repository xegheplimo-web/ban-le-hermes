# 01 · Phạm vi chức năng theo giai đoạn

Bốn giai đoạn, ba mốc (giữ cấu trúc của PDF). **Không mở giai đoạn sau khi chưa qua mốc của giai đoạn trước.**
Mỗi chức năng có mã `F-xxx`; cột "Nghiệm thu" trỏ tới `specs/tests/acceptance-cases.csv`.

```
G1 Chạy thử ──Mốc 1──▶ G2 Ra mắt ──Mốc 2──▶ G3 Quản lý đầy đủ ──Mốc 3──▶ G4 Mở rộng
1 quầy, offline        hóa đơn, QR, Hermes      2–3 quầy, nháp, cảnh báo     chi nhánh, dự báo
```

| Mốc | Điều kiện qua |
|---|---|
| **Mốc 1** | Tất cả AT "Bắt buộc" của G1 đạt; chạy song song 14 ngày ở cửa hàng thí điểm, mọi chênh lệch tiền/tồn được giải thích (AT-45) |
| **Mốc 2** | AT bắt buộc của G2 đạt; có ít nhất 1 khách **trả tiền**; chi phí Hermes đo được ≤ trần (AT-44) |
| **Mốc 3** | Một cửa hàng 3 quầy chạy ổn định 30 ngày; 0 sự cố mất/trùng đơn |

---

## Giai đoạn 1 — Chạy thử: một quầy Windows, không phụ thuộc mạng

Mục tiêu: một quầy vận hành đủ nghiệp vụ cơ bản, **không mất dữ liệu, kiểm kê được, đối chiếu được** với phần mềm cũ. Chưa tuyên bố thay thế phần mềm cũ.

### Hàng hóa
| Mã | Chức năng | Ghi chú | Nghiệm thu |
|---|---|---|---|
| F-101 | Tạo/sửa hàng hóa: mã, tên, đơn vị, nhóm, giá bán, quản lý tồn hay không | Danh mục **chỉ ghi qua API đám mây** (`docs/04` mục 1): màn hình quản trị trên Windows gọi API nên cần mạng; mất mạng chỉ thêm nhanh (`quick_add`) | AT-34 |
| F-102 | Nhiều mã vạch cho một hàng; mã thùng/lốc quy đổi số lượng | Quét mã thùng = cộng 12/24/30 đơn vị | test `sale.test.ts` |
| F-103 | Hàng cân (kg): nhập trọng lượng tay | Đọc mã vạch cân điện tử để G4 | — |
| F-104 | Nhập hàng hóa + tồn đầu kỳ từ Excel/CSV theo file mẫu | Xem trước, chỉ ra dòng lỗi, không ghi nửa chừng | AT-34 |
| F-105 | In tem giá có mã vạch (một mẫu, một dòng máy in tem đã thử) | Cho hàng tự đóng gói, hàng không mã | Thủ công |

### Bán hàng tại quầy
| Mã | Chức năng | Ghi chú | Nghiệm thu |
|---|---|---|---|
| F-111 | Quét mã / tìm theo tên (không dấu) / mã hàng | p95 ≤ 300 ms với 10.000 SKU | AT-09 |
| F-112 | Giỏ hàng: tăng giảm số lượng, xóa dòng, tự lưu giỏ | Mất điện mở lại còn giỏ | AT-08 |
| F-113 | Giảm giá dòng và giảm giá đơn; vượt hạn mức (mặc định 5%) cần quản lý nhập PIN | Phân bổ giảm giá đơn xuống dòng không lệch đồng | AT-26 |
| F-114 | Sửa giá bán tại quầy (cần quản lý), gắn cờ trên đám mây | | AT-26 |
| F-115 | Giữ đơn / gọi lại đơn giữ | Đơn giữ không trừ kho | — |
| F-116 | Thanh toán: tiền mặt (gợi ý mệnh giá, tiền thối), thẻ ghi tay (số hóa đơn máy cà thẻ), chuyển khoản **xác nhận thủ công bởi quản lý**, kết hợp nhiều phương thức | QR có xác minh ở G2 | AT-04, AT-22 |
| F-117 | In bill (ESC/POS 58/80 mm), in lại theo số HD | Lỗi in không ảnh hưởng đơn | AT-07 |
| F-118 | Số chứng từ dạng `HD-Q1-261110-0042` | Theo quầy và ngày giờ Việt Nam | — |

### Hủy, trả hàng
| Mã | Chức năng | Ghi chú | Nghiệm thu |
|---|---|---|---|
| F-121 | Hủy đơn — chỉ trong ca đang mở, chưa có phiếu trả, có lý do, cần quản lý | Đảo tồn, loại khỏi quỹ | AT-18 |
| F-122 | Trả hàng có đơn gốc, trả từng phần, hoàn tiền mặt | Không trả vượt, tổng hoàn = tiền đã trả | AT-17 |
| F-123 | Trả hàng không nhập lại kho (hàng hỏng) | Cần quản lý | AT-17 |

### Ca thu ngân
| Mã | Chức năng | Ghi chú | Nghiệm thu |
|---|---|---|---|
| F-131 | Mở ca với tiền đầu ca | Mỗi máy tối đa 1 ca mở; 1 ca = 1 thu ngân | — |
| F-132 | Thu/chi quỹ trong ca có lý do (thu ngân cần quản lý duyệt) | | AT-19 |
| F-133 | Chốt ca: đếm tiền theo mệnh giá, quỹ dự kiến, chênh lệch, in phiếu chốt ca | Chênh lệch gửi lên đám mây và gắn cờ | AT-19 |

### Kho
| Mã | Chức năng | Ghi chú | Nghiệm thu |
|---|---|---|---|
| F-141 | Phiếu nhập hàng (nháp → ghi sổ); thủ kho lập, quản lý duyệt | Giá nhập dùng cho giá vốn bình quân | AT-16 |
| F-142 | Điều chỉnh tồn có lý do bắt buộc | | AT-12 |
| F-143 | Kiểm kê: đếm từng phần, vẫn bán trong lúc đếm, chốt ra chênh lệch | | AT-15 |
| F-144 | Thẻ kho: mọi biến động với chứng từ, người làm, tồn sau biến động | | AT-12 |

### Người dùng và quyền
| Mã | Chức năng | Ghi chú | Nghiệm thu |
|---|---|---|---|
| F-151 | 5 vai trò: chủ, quản lý, thu ngân, thủ kho, kế toán; ma trận `specs/permissions/permissions.csv` | | AT-26 |
| F-152 | Đăng nhập quầy bằng PIN 4–6 số; khóa 5 phút sau 5 lần sai | | AT-27 |
| F-153 | Quản lý duyệt tại chỗ bằng PIN (P trong ma trận); không tự duyệt cho mình | | AT-26 |

### Báo cáo tại máy (G1)
| Mã | Chức năng |
|---|---|
| F-161 | Doanh thu theo ngày/kỳ, theo phương thức thanh toán |
| F-162 | Bán theo mặt hàng |
| F-163 | Nhập – xuất – tồn |
| F-164 | Báo cáo ca |
| F-165 | Xuất Excel các báo cáo trên |

### Dữ liệu, đồng bộ, vận hành
| Mã | Chức năng | Nghiệm thu |
|---|---|---|
| F-171 | Đồng bộ nền với đám mây (đẩy sự kiện, kéo danh mục/tồn) | AT-03, AT-46 |
| F-172 | Sao lưu tự động mỗi giờ và khi chốt ca (ổ đĩa thứ hai/USB) + bản mã hóa lên đám mây hằng ngày | AT-30 |
| F-173 | Khôi phục từ bản sao lưu (ghép lại máy với epoch mới) | AT-31 |
| F-174 | Nhật ký kiểm toán có chuỗi băm | AT-28 |
| F-175 | Cập nhật tự động có chữ ký, không cập nhật khi đang mở ca | AT-32 |
| F-181 | Đám mây tối thiểu: API đồng bộ, ghép máy, quản lý người dùng, danh sách bất thường (web đơn giản) | AT-29 |

---

## Giai đoạn 2 — Ra mắt (thay được phần mềm cũ ở cửa hàng một quầy)

| Mã | Chức năng | Nghiệm thu |
|---|---|---|
| F-201 | Chuyển khoản QR đúng số tiền qua payOS; chỉ ghi nhận khi webhook có chữ ký hợp lệ | AT-20, AT-21 |
| F-202 | Đối soát chuyển khoản: xác nhận tay chưa khớp, tiền về không gắn đơn, hủy đơn cần hoàn tiền ngân hàng | AT-23 |
| F-203 | Hóa đơn điện tử khởi tạo từ máy tính tiền qua MISA meInvoice; xếp hàng khi mất mạng; chống phát hành trùng | AT-36, AT-37 |
| F-204 | Trình nhập dữ liệu từ KiotViet/Sapo/MISA (ánh xạ cột, xem trước) | AT-33 |
| F-205 | Web quản trị dùng tốt trên điện thoại: báo cáo, bất thường, hàng hóa, giá, người dùng, máy quầy | — |
| F-206 | Hermes hỏi đáp số liệu thật bằng tiếng Việt (có dấu và không dấu), trích kỳ và chứng từ | AT-38–AT-43 |
| F-207 | Hermes xuất báo cáo Excel/CSV qua hội thoại | AT-38 |
| F-208 | Hạn mức câu hỏi Hermes theo gói; đo chi phí | AT-44 |
| F-209 | Làm tròn tiền mặt (500đ/1.000đ) theo cài đặt, ghi khoản làm tròn riêng | — |

## Giai đoạn 3 — Quản lý đầy đủ

| Mã | Chức năng |
|---|---|
| F-301 | 2–3 quầy cùng cửa hàng (giao thức đồng bộ không đổi; thêm màn hình tình trạng từng quầy) — AT-14 |
| F-302 | Khách hàng: danh sách, ghi nợ, thu nợ (ghi nợ trước tích điểm) |
| F-303 | Nhà cung cấp: công nợ, trả hàng nhà cung cấp |
| F-304 | Hermes cảnh báo chủ động (sắp hết hàng, chênh quỹ, hủy/sửa giá bất thường) qua thông báo đẩy |
| F-305 | Hermes soạn phiếu nháp (nhập hàng, điều chỉnh) → chủ duyệt trên màn hình "Việc chờ duyệt" với xác thực lại |
| F-306 | Kiểm kê trên điện thoại (quét bằng camera điện thoại) |
| F-307 | Khuyến mãi đơn giản (giảm theo món, mua X tặng Y) |
| F-308 | Sổ thu chi, số liệu kê khai thuế cho hộ kinh doanh (cần kế toán xác nhận mẫu biểu) |
| F-309 | Hermes đối chiếu kiểm kê: chỉ ra món lệch và chứng từ liên quan |

## Giai đoạn 4 — Mở rộng

Nhiều chi nhánh và chuyển kho, giá theo chi nhánh · Hermes dự báo nhập hàng · hỏi bằng giọng nói · API mở và kênh online · **Android POS** · cân điện tử, màn hình phụ cho khách.

## Ngoài phạm vi (có chủ đích)

- **Sổ sách kế toán doanh nghiệp** — xuất dữ liệu sang phần mềm kế toán.
- **Bán đa kênh** (Shopee, TikTok, Facebook) — thế mạnh của đối thủ, không đấu.
- **Camera AI** chống trộm/đếm khách.
- **Thanh toán thẻ tích hợp máy cà thẻ** — G1–G3 chỉ ghi tay số hóa đơn máy cà thẻ.

## So với con số "51 chức năng" của PDF

G1 + G2 ở đây ≈ 45 mục chức năng, nhưng con số không quan trọng bằng việc **mỗi mục có tiêu chí nghiệm thu**. Những mục PDF đưa vào bản ra mắt mà bộ này lùi lại: camera quét mã (vì chọn Windows), khuyến mãi, khách hàng/ghi nợ.
