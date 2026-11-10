# SECURITY.md — ban-le-hermes

Cách báo lỗi bảo mật và chính sách xử lý bí mật trong repo này.

## Báo lỗi bảo mật

- **Cách ưu tiên:** GitHub → repo → tab **Security** → **Report a vulnerability**
  (Private Vulnerability Reporting — báo riêng tư, không công khai trước khi có bản vá).
- **Không** mở issue công khai cho lỗ hổng bảo mật.
- Khi báo cáo, ghi rõ: thành phần ảnh hưởng (`reference-impl/`, `shell/`, `specs/`,
  workflow CI/CD), bước tái hiện, và mức độ nghiêm trọng ước tính.
- Mong đợi phản hồi xác nhận trong **3 ngày làm việc**; lỗi nghiêm trọng (tiền, quyền,
  rò rỉ dữ liệu) được ưu tiên vá và phát hành qua tag `v*`.

## Phạm vi áp dụng

- POS offline-first: lõi `reference-impl/`, Electron shell `shell/`, đồng bộ cloud.
- Thanh toán payOS, phân quyền & sao lưu (`specs/permissions/`, `specs/db/`).
- Công cụ Hermes MCP (`specs/mcp/`).
- Workflow GitHub Actions trong `.github/workflows/`.

Ngoài phạm vi: dịch vụ bên thứ ba (payOS, hạ tầng cloud, GitHub Pages), lỗi môi
trường triển khai của người dùng.

## Chính sách bí mật — KHÔNG commit

- Không commit `.env`, `.env.*` (trừ `.env.example`), private key, token, mật khẩu
  DB, file `*.pem` / `*.p12` / `*.keystore` / `id_rsa*`, `google-services.json`,
  service-account JSON.
- File mẫu chỉ dùng giá trị placeholder (`your-key-here`, `changeme`...).
- Gate `npm run secrets` (nằm trong `npm run gates` và CI) quét file tracked +
  untracked; ví dụ cố ý trong test/docs phải có chú thích `pragma: allowlist secret`
  ở cuối dòng.
- Workflow CI/CD chỉ dùng `GITHUB_TOKEN` mặc định theo nguyên tắc least-privilege —
  **không đặt secret/token vào file workflow**. Secret thật cấu hình ở
  Settings → Secrets and variables → Actions, tham chiếu qua `${{ secrets.* }}`.
- Nếu lỡ commit secret: báo ngay theo mục trên **và** rotate credential đó —
  xóa khỏi commit không đủ vì secret đã nằm trong lịch sử git.
