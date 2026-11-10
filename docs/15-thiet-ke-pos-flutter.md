# 15 · Thiết kế POS Flutter trên điện thoại + súng quét mã

> Nguồn: bản thiết kế do Claude viết ngày 11/11/2026 (artifact `73BxwU8eVr1UwCfu17qvC3`).
> Tài liệu này chép lại **phần thi hành được** — quyết định, kiến trúc, lộ trình thẻ, tiêu chí
> nghiệm thu. Bản đầy đủ (21.029 ký tự, có sơ đồ) nằm ở artifact gốc.

## 1. Quyết định

Quầy chạy **hoàn toàn trên một điện thoại Android**: app Flutter, dữ liệu SQLite nằm trên máy,
quét bằng **camera điện thoại là mặc định**, súng Bluetooth HID là **nâng cấp tùy chọn**.
Bán hàng, in hóa đơn và kiểm kê chạy được khi **không có mạng và không cần PC**.

Làm **Android trước, iOS sau** — chế độ SPP và máy PDA chỉ chạy Android, máy Android rẻ hơn.

**Hệ quả**: Electron (`shell/`, 375 dòng, 9 test), T11, T18 trên Windows và `pos-core` trên
`better-sqlite3` **không còn lý do để làm**.

## 2. Kiến trúc

```
Điện thoại Android
┌──────────────────────────────────────────────────┐
│ Ứng dụng Flutter — một APK, bán được khi mất mạng │
│  Màn hình: thu ngân · ca · hàng hóa · nhập hàng   │
│            · kiểm kê · báo cáo                    │
│  Cổng thiết bị: ScanInput (camera + súng)         │
│                 Printer · Backup ra tệp           │
├──────────────────────────────────────────────────┤
│ Ca sử dụng: bán · trả · nhập · kiểm kê            │
│             1 chứng từ = 1 giao dịch              │
├──────────────────────────────────────────────────┤
│ packages/domain — Dart thuần, không I/O           │
│   tiền int · qty_milli · mã lỗi ổn định           │
├──────────────────────────────────────────────────┤
│ SQLite (drift) — trigger chép từ reference-impl   │
│   sổ sự kiện · outbox                             │
└──────────────────────────────────────────────────┘
        │ outbox (giai đoạn 2)
        ▼
   Postgres + RLS · API đồng bộ · Hermes (chỉ đọc)
```

Quy tắc:
- `packages/domain` **không import Flutter hay drift** → chạy `dart test` không cần emulator.
- **Ca sử dụng là nơi duy nhất mở giao dịch CSDL**.
- Cổng thiết bị là **interface**; mỗi nguồn quét và máy in có bản giả để test → CI không cần phần cứng.

## 3. Nối súng quét mã

App chạy **cả hai cơ chế cùng lúc**. Camera mặc định; súng Bluetooth HID hoặc USB OTG là nâng cấp.

| Cách nối | Chạy trên | Ưu | Nhược | Dùng khi |
|---|---|---|---|---|
| Bluetooth HID | Android, iOS | Không cần SDK, súng rẻ đều có | Android ẩn bàn phím ảo; phải cài layout US + hậu tố Enter | Đã mua súng |
| USB OTG | Android, iPhone USB-C | Không ghép đôi, không cần pin | Tốn pin, chiếm cổng sạc, vướng dây | Quầy cố định |
| Bluetooth SPP | Chỉ Android | Không đụng bàn phím, bàn phím ảo vẫn hiện | Phải tự viết nối lại; gói Flutter ít bảo trì | Chỉ khi HID lỗi nhập liệu |
| **Camera** (`mobile_scanner`) | Android, iOS | Không cần phần cứng | Chậm hơn súng, cần đủ sáng | **Mặc định** |
| Máy PDA (Zebra, Honeywell, Sunmi) | Android | Đầu quét liền máy, gửi qua broadcast intent | Phụ thuộc hãng | Giai đoạn 2 |

### Tách mã quét khỏi phím gõ tay

1. `HardwareKeyboard.instance.addHandler` toàn cục — không phụ thuộc ô nhập nào đang focus.
2. Mỗi ký tự in được vào bộ đệm, kèm thời điểm nhận.
3. Hai phím cách nhau **quá ngưỡng (mặc định 50 ms)** → xóa bộ đệm, đó là người gõ.
4. Gặp **Enter** mà bộ đệm đủ dài (**mặc định ≥ 8**, chỉnh được cho mã nội bộ) → phát `scanned(code)`.
   Mã 8/12/13/14 số phải qua `isValidGtin` (đã có từ T03b).
5. Màn **"Quét thử 3 lần"** đo khoảng cách lớn nhất giữa các phím của súng thật, đặt ngưỡng = 2× giá trị đó.

`ScanDetector` là **Dart thuần**, nhận thời điểm từ ngoài → test chạy với đồng hồ giả, không cần súng.

```dart
class ScanDetector {
  ScanDetector({this.maxGap = const Duration(milliseconds: 50), this.minLength = 8});
  final Duration maxGap;
  final int minLength;
  final _buf = StringBuffer();
  DateTime? _last;

  /// Trả về mã khi gặp Enter và đủ dài; null nếu chưa xong.
  String? feed(String? char, {required bool isEnter, required DateTime at}) {
    if (_last != null && at.difference(_last!) > maxGap) _buf.clear();
    _last = at;
    if (isEnter) {
      final code = _buf.toString();
      _buf.clear();
      return code.length >= minLength ? code : null;
    }
    if (char != null && char.isNotEmpty) _buf.write(char);
    return null;
  }
}
```

### Lỗi thường gặp và cách chặn

- **Ô nhập đang focus**: màn thu ngân **không để ô nhập nào focus mặc định**; ô tìm kiếm mở trong sheet riêng.
- **Bàn phím ảo biến mất**: Android coi súng là bàn phím vật lý → app hướng dẫn bằng ảnh cách bật lại.
- **Sai ký tự**: súng phải để layout US. EAN-13 toàn số an toàn; Code 128 có chữ dễ sai.
- **Không có Enter**: cài súng gửi hậu tố CR bằng mã vạch cấu hình; app hiện sẵn mã theo hãng.
- **Không biết súng còn nối**: đọc `InputDevice` của Android qua platform channel → hiện trạng thái.
- **Quét trùng**: không chặn (mua 2 chai là hợp lệ) — **gộp vào một dòng, hiện "×2" chữ to**.

### Chỉ dùng camera

Chậm hơn súng rõ rệt; mã cong/bóng/nhàu/EAN-8 nhỏ đọc hụt nhiều hơn. Tư thế: đặt điện thoại trên giá,
**camera sau chĩa xuống mặt quầy**, màn hình ngửa lên như máy quét để bàn.

**Chống đếm trùng (ngược với súng)**: cùng một mã hiện ở nhiều khung hình liền nhau → mỗi mã chỉ được
tính lại khi **đã ra khỏi khung**, hoặc sau **1,5 giây** nghỉ. Muốn thêm món thứ hai thì bấm "+".

Chạy khi mất mạng: dùng **ML Kit bundled** (mặc định của `mobile_scanner`, nặng thêm 3–10 MB).
**Không** bật `useUnbundled` (tải qua Google Play Services lần đầu).
Chỉ nhận EAN-13, EAN-8, UPC-A/E, Code 128; dùng `scanWindow` giữa màn hình; bật flash khi thiếu sáng.

### Dùng cả hai cùng lúc

Một luồng `ScanInput` gom cả súng và camera → phát `ScanEvent(code, source, at)`; phần bán hàng
không cần biết mã đến từ đâu.

| Tình huống | App làm gì |
|---|---|
| Chưa có súng | Nút Quét lớn; camera mở thành dải nửa trên màn hình, danh sách hàng vẫn thấy |
| Súng vừa nối | Tắt camera cho đỡ pin/nóng máy; thanh trạng thái hiện "Súng: đã nối" |
| Súng mất nối giữa ca | Hiện lại nút camera, bán tiếp không gián đoạn |
| Kiểm kê, nhận hàng trong kho | Dùng camera ngay cả khi quầy có súng |

Quy tắc chống trùng theo nguồn:
- **Súng**: không bao giờ bỏ lượt, mỗi lần bóp cò là một món.
- **Camera**: cùng mã chỉ tính lại khi ra khỏi khung hoặc sau 1,5 giây.
- **Giữa hai nguồn**: súng ưu tiên — camera đọc được mã mà súng vừa gửi trong 1,5 giây thì bỏ lượt camera.

**Ba test bắt buộc của F05:**
1. Camera thấy một mã ở 10 khung hình liền nhau → ra 1 dòng.
2. Súng gửi cùng một mã 2 lần → ra số lượng 2.
3. Súng và camera cùng đọc một mã cách nhau 0,5 giây → chỉ tính 1 lần.

## 4. Dữ liệu và bất biến trên máy

Toàn bộ dữ liệu trong **một tệp SQLite** trên điện thoại. Phần lớn SQL của `reference-impl` **chép sang
được** — `node:sqlite` và `drift` cùng chạy trên SQLite.

- **Chép nguyên, không viết lại**: schema, các `UNIQUE`, trigger `consumed_at` (P0-1), checkpoint
  `stock_counts` + trigger cộng dồn (P1-4) → đưa thẳng vào migration của drift.
  Chỉ phần JS gọi SQL phải viết lại bằng Dart.
- **Tiền nguyên đồng**: `int` Dart là 64 bit trên Android/iOS. **Không build bản web** (trên web `int`
  là số thực của JS).
- **`qty_milli` nguyên**: giữ như cũ. Mã cân điện tử (tiền tố 20–29, kiểu `2 PPPPP WWWWW C`) mang
  trọng lượng gram → với hàng bán theo kg, số gram **chính là** `qty_milli`. Mỗi hãng cân mã hóa khác
  nhau (trọng lượng hoặc giá) → định dạng phải **cấu hình được**, mỗi mẫu một test.
- **Tồn = Σ sổ**: không có cột "tồn hiện tại" nào ghi tay.
- **Một chứng từ = một giao dịch**: mỗi ca sử dụng mở `db.transaction`, ghi chứng từ + dòng + sổ kho +
  outbox trong **cùng** giao dịch. `journal_mode=WAL`, `synchronous=FULL`.
- **Mã lỗi ổn định**: domain trả **cùng bộ mã lỗi** với `reference-impl`; fixture (F02) kiểm cả mã lỗi.
- **Sẵn cho đồng bộ**: mỗi sự kiện có UUIDv7 sinh trên máy + `device_id` + `seq` tăng dần.
- **Sao lưu là P0**: cuối mỗi ca tạo bản sao bằng `VACUUM INTO`, mã hóa, chia sẻ qua share sheet /
  Google Drive. **Khôi phục phải có test.**
- **Tra mã vạch**: cột `barcode` có `UNIQUE` index. 10.000 SKU là bảng nhỏ với SQLite.

## 5. Màn hình

Giai đoạn 1 chỉ **một** màn hình phải hoàn hảo: **màn thu ngân** — để dọc, dùng một tay,
**không có ô nhập nào focus sẵn**.

Màn thu ngân từ trên xuống:
1. **Thanh trạng thái**: súng đã nối/mất nối, máy in, ca đang mở.
2. **Danh sách dòng hàng**: tên, số lượng chữ to, thành tiền. Vuốt trái để xóa, chạm để sửa số lượng.
3. **Tổng tiền ghim ở đáy**, chữ lớn.
4. **Nút Thanh toán** rộng hết chiều ngang → tiền mặt (gợi ý mệnh giá) hoặc VietQR (hiện QR kèm số tiền;
   tạo được khi mất mạng, **xác nhận đã nhận tiền cần mạng**, không có mạng thì thu ngân tự bấm).
5. **Quét phải mã chưa có** → mở sheet **Thêm nhanh** (dùng lại `quickAddProduct` của T03b).

| Màn | Việc chính | Giai đoạn |
|---|---|---|
| Thu ngân | Quét, sửa dòng, thanh toán, in hóa đơn | 1 |
| Kiểm kê | Quét liên tục và đếm, chốt theo checkpoint P1-4 | 1 |
| Ca | Mở/đóng ca, đếm tiền két, **sao lưu cuối ca** | 1 |
| Hàng hóa và tồn | Tìm hàng, sửa giá, xem tồn | 2 |
| Nhập hàng | Quét từng món theo phiếu nhập | 2 |
| Báo cáo | Doanh thu ngày, tiền hoàn, hàng bán chạy | 2 |

**Báo cáo trên máy phải gắn nhãn theo cùng quy tắc P1-5**: con số nào cũng đi kèm **nhãn của chính nó**.

## 6. Phần cứng đi kèm

- **Máy in**: khổ 58 mm, Bluetooth, lệnh ESC/POS. Nhiều máy rẻ **không đủ bảng mã tiếng Việt** →
  app **vẽ hóa đơn thành ảnh** trong Flutter rồi in raster bằng lệnh `GS v 0`. Chậm hơn in chữ nhưng
  ra đúng dấu trên mọi máy.
- **Gói in**: chỉ chọn ở **F07**, sau khi thử máy in thật — các gói in Bluetooth cho Flutter bảo trì không đều.
- **Két tiền**: két điện tử thường mở qua cổng trên máy in, mà nhiều máy 58 mm Bluetooth không có cổng
  → giai đoạn 1 dùng **két cơ**.
- **Điện thoại**: Android 10+, có Google Play. Giữ màn hình sáng suốt ca (wakelock), cắm sạc tại quầy.
- **Giá đỡ**: cần giá để máy đứng yên khi dùng súng, và giá chĩa camera xuống khi chỉ dùng camera.
- **Thử trước khi viết mã**: mua 1 súng HID + 1 máy in 58 mm, thử trên **3 điện thoại Android của 3 hãng**;
  danh sách thiết bị đã thử ghi vào `docs/`.

## 7. Hóa đơn điện tử từ máy tính tiền

- **Ai phải dùng**: hộ/cá nhân kinh doanh bán lẻ trực tiếp cho người tiêu dùng, doanh thu
  **≥ 1 tỷ đồng/năm**, áp dụng từ **01/06/2025** theo **NĐ 70/2025/NĐ-CP**. Doanh thu online và tại
  cửa hàng **cộng chung** khi xét ngưỡng.
- **Khi nào lập**: ngay khi giao dịch xong, dù khách có lấy hóa đơn hay không.
- **Khi nào gửi**: ⚠️ nguồn đọc được **không khớp nhau** (cuối ngày vs ngay sau mỗi lần lập) và không nói
  gì về mất mạng → **câu hỏi mở**, phải hỏi nhà cung cấp hóa đơn điện tử.
- **App không tự nối với thuế**: dữ liệu đi qua nhà cung cấp được cấp phép. Mất mạng → xếp hàng trong
  outbox, gửi khi có mạng.
- **Làm ngay dù chưa tích hợp**: schema giữ sẵn cột số hóa đơn, mã cơ quan thuế, trạng thái gửi.

⚠️ **Không phải tư vấn pháp lý.** Ngưỡng, thời hạn gửi và cách xử lý khi mất mạng cần xác nhận với
nhà cung cấp hóa đơn hoặc cơ quan thuế.

## 8. Kế hoạch cũ: bỏ gì, giữ gì

| Hạng mục | Quyết định | Lý do |
|---|---|---|
| `shell/` Electron (4 file, 375 dòng, 9 test) | **Bỏ** | Quầy không còn PC |
| T11 Electron thật | **Bỏ** | Như trên |
| T18 Playwright trên runner Windows | **Bỏ** | Thay bằng widget test + `integration_test` trên emulator Android mỗi đêm |
| CI matrix Windows | **Bỏ job Windows** | Không còn đích Windows; giữ ubuntu + 2 check bắt buộc |
| T08 `pos-core` trên `better-sqlite3` | **Bỏ** | Thay bằng `packages/domain` (Dart) + drift |
| `reference-impl` (2.237 dòng, 65 test) | **Giữ, đổi vai** | Làm **thước đo**: xuất fixture JSON, bản Dart phải qua đúng bộ đó |
| `specs` (9 file, 3.290 dòng) | **Giữ** | Bất biến không đổi theo nền tảng |
| `prototype/thu-ngan.html` (871 dòng) | **Giữ làm tài liệu luồng** | Bố cục desktop không dùng lại được cho màn dọc |
| P0-2 RLS (đã xong, 38/39 bảng) | **Dừng** | Giai đoạn 1 không có dữ liệu lên đám mây |
| T09 API đồng bộ, T10 ghép máy | **Hoãn giai đoạn 2** | Mỗi cửa hàng một máy thì chưa cần |
| Ràng buộc "không thêm dependency" | **Chỉ áp cho `reference-impl`** | App Flutter cần `drift`, `mobile_scanner`, gói in; khoá trong `pubspec.lock` |
| E17 thử 10.000 SKU + rút điện | **Giữ**, chuyển sang máy Android thật | Xem §9 |
| Hermes hoàn nguyên mã để test đỏ lại | **Giữ** | Áp cho cả mã Dart; vẫn là kiểm soát thay Code-Owner review |

**P0-3 phải đổi**: "danh mục chỉ ghi qua API đám mây" không còn đúng — giai đoạn 1 **không có đám mây**,
danh mục được ghi **ngay trên máy** qua `product.quick_added`; giai đoạn 2 sự kiện này đồng bộ lên qua
outbox. **Spec của P0-3 cần viết lại trước F09.**

⚠️ **Tiền đề phải kiểm trước F01**: môi trường phải cài được **Flutter SDK + Android SDK**.
*(Đã kiểm 11/11: Flutter 3.47.9 · Dart 3.13.7 · Android SDK có · Java 21.)*

## 9. Lộ trình theo thẻ

**10 thẻ, ~18,5 ngày công. Bản 10 ngày** dừng ở mốc: thu ngân bán được bằng tiền mặt, quét bằng
cả camera lẫn súng, có sao lưu cuối ca.

| Thẻ | Phạm vi | Ngày công | Test đỏ trước | Bản 10 ngày |
|---|---|---|---|---|
| **F01** | Khung Flutter, CI ubuntu (`flutter analyze`, `flutter test`, build APK), giữ branch protection | 1 | CI đỏ khi analyze báo lỗi | ✔ rút còn 0,5 |
| **F02** | Xuất 65 ca test `reference-impl` thành fixture JSON | 1,5 | Node chạy lại đủ 65/65 fixture | ✔ |
| **F03** | `packages/domain` bằng Dart, qua toàn bộ fixture | 3 | Fixture đỏ trước khi có domain | ✔ rút còn 2 |
| **F04** | drift, migration chép SQL + trigger, ca sử dụng bán hàng 1 chứng từ = 1 giao dịch | 2 | Chạy lại P0-1 và P1-4 trên SQLite điện thoại | ✔ rút còn 1,5 |
| **F05** | `ScanInput`: camera trước rồi HID, chống trùng theo nguồn, hiệu chỉnh ngưỡng | 2,5 | 3 test chống trùng; phím giả cách 10 ms và 120 ms | ✔ rút còn 1,5, bỏ hiệu chỉnh |
| **F06** | Màn thu ngân: quét → dòng hàng → tổng → tiền mặt, VietQR | 3 | Gộp dòng, sửa số lượng, quét phải mã lạ | ✔ rút còn 2, chỉ tiền mặt |
| **F07** | In hóa đơn raster qua Bluetooth | 2 | Ảnh hóa đơn so với ảnh mẫu (golden test) | ✘ |
| **F08** | Sao lưu và khôi phục cuối ca | 1 | Khôi phục xong tồn vẫn = Σ sổ | ✔ rút còn 0,5 |
| **F09** | Thêm nhanh khi quét phải mã lạ (dùng lại T03b) | 0,5 | 4 test của T03b chạy trên Dart | ✔ |
| **F10** | Kiểm kê bằng camera hoặc súng | 2 | P1-4 biến động đến muộn | ✘ |

**Bản 10 ngày**: F01 0,5 + F02 1,5 + F03 2 + F04 1,5 + F05 1,5 + F06 2 + F08 0,5 + F09 0,5 = 10 ngày.
Bỏ lại: in hóa đơn, VietQR, hiệu chỉnh ngưỡng súng, kiểm kê.
**F09 bắt buộc có trong bản 10 ngày** — chưa có màn hàng hóa thì đó là cách **duy nhất** để có danh mục:
chủ cửa hàng quét mỗi món một lần đầu là danh mục tự hình thành.

## 10. Kiểm thử và nghiệm thu

Ba tầng: **fixture Dart + widget test** (giả nguồn quét) chạy mọi PR · **`integration_test`** trên
emulator Android chạy mỗi đêm · **thử máy thật** với camera và súng thật làm tay theo checklist trước
mỗi bản phát hành.

| Tiêu chí | Mục tiêu | Cách đo |
|---|---|---|
| Fixture dùng chung | 65/65 qua cả Node lẫn Dart | CI mọi PR |
| Quét bằng súng đến khi dòng hàng hiện | ≤ 150 ms (p95) | Ghi thời gian trong app, 200 lần trên máy Android tầm trung |
| Tra mã trong 10.000 SKU | ≤ 5 ms (p95) | Benchmark drift trên máy thật (E17) |
| Quét liên tục 100 món bằng súng | 0 mã rơi, 0 mã dính nhau | Đếm dòng so với số lần bóp cò |
| Camera nhìn một mã trong 3 giây | Đúng 1 dòng | Giữ món hàng yên trước camera |
| Giỏ 20 món: camera so với súng | Ghi lại số giây mỗi bên | Bấm giờ tại cửa hàng thật |
| Kill app / sập nguồn giữa chứng từ | 0 chứng từ dở dang; chứng từ đã báo xong không mất | 20 lần `adb shell am force-stop` + 5 lần tắt nguồn cứng |
| Súng mất nối giữa ca | App báo ≤ 2 giây; camera sẵn sàng ngay | Tắt súng khi đang bán |
| Khôi phục từ bản sao lưu | Tồn = Σ sổ, khớp 100% | So sánh trước/sau trên bộ 10.000 SKU |
| Chạy khi mất mạng | Bán, quét camera, sao lưu đều chạy | Chế độ máy bay suốt một ca thử |

## 11. Rủi ro

| Rủi ro | Cách chặn | Chốt trước |
|---|---|---|
| **Domain Dart lệch ngữ nghĩa với `reference-impl`** (lớn nhất) | Fixture dùng chung (F02); Hermes hoàn nguyên mã Dart để fixture đỏ lại | F03 |
| Mã từ súng HID rơi vào ô nhập đang focus | Thử trên 3 máy Android 3 hãng; màn thu ngân không focus sẵn ô nào | F06 |
| Camera quá chậm lúc đông khách | Bấm giờ giỏ 20 món; súng là nâng cấp cắm vào là chạy | Thử tại cửa hàng |
| Mất/hỏng điện thoại là mất sổ | F08 nằm trong bản 10 ngày | Bản 10 ngày |
| Phải có hóa đơn điện tử từ máy tính tiền | Hỏi doanh thu cửa hàng thử nghiệm; giữ sẵn cột trong schema | F06 |
| Máy in không in được dấu tiếng Việt | In ảnh raster | F07 |
| Môi trường không có Flutter SDK | ✅ Đã cài 3.47.9 | F01 |

## 12. Câu hỏi mở

1. "Tất cả trên điện thoại" = **bỏ hẳn đám mây và Hermes**, hay chỉ bỏ PC ở quầy?
2. Cửa hàng thử nghiệm có doanh thu **≥ 1 tỷ/năm** không?
3. Súng và máy in cụ thể nào (hãng, mẫu) để thử?
4. **Mỗi cửa hàng một máy** hay nhiều máy? Nhiều máy thì T09 và T10 quay lại giai đoạn 1.

*Quyết định tạm của Hermes (chờ Sếp xác nhận):* (1) chỉ bỏ PC ở quầy — đám mây + Hermes giai đoạn 2,
outbox có sẵn từ đầu; (2) chưa rõ → giữ cột hóa đơn, **chưa tích hợp**; (3) chưa chốt — F01–F05 không
cần phần cứng, mua trước F07; (4) **một máy** giai đoạn 1.
