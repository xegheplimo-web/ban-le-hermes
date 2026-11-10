# CONTRIBUTING — ban-le-hermes

Cách làm việc trong repo này — cho người và cho agent. Luật binding cho agent:
`.orchestrator/AGENT_RULES.md` (agents không sửa file đó; đề xuất thay đổi trong report).

## 1. Đọc trước (bắt buộc)

1. `docs/00-tong-quan-va-quyet-dinh.md` — 6 quyết định, **8 nguyên tắc bất biến**.
2. `docs/12-giao-viec-cho-lap-trinh.md` §1 — 10 quy tắc viết mã (đưa nguyên văn vào mọi nhiệm vụ).
3. `.orchestrator/INTERFACES.md` — bề mặt đặc tả đã đóng băng; đổi tên/hình dạng cần DECISIONS entry.

## 2. Môi trường

| Cần | Version | Dùng cho |
|---|---|---|
| Node.js | >= 22.18 (đang phát triển trên 24.x) | reference-impl (`node:sqlite`, strip-types TS), scripts .mjs |
| npm | >= 9 | workspaces, gates |
| Python | 3.x | `scripts/doc-stats.py` |
| bash | bất kỳ | `scripts/*.sh` |

## 3. Cài đặt

```bash
npm install          # ở root — chỉ cài devDeps (typescript, @types/node, yaml)
```

`reference-impl/` giữ **zero runtime dependencies** — không thêm thư viện vào đó
(`packages/domain` tương lai cũng thuần TS, không I/O — docs/12 §1.9).

## 4. Gates — bắt buộc xanh trước khi kết thúc

```bash
npm run gates
```

Fail-fast theo thứ tự; đỏ ở bước nào thì dừng ở bước đó:

| # | Gate | Lệnh riêng | Kiểm gì |
|---|---|---|---|
| 1 | typecheck | `npm run typecheck` | `tsc --strict` trên `reference-impl/{src,test}` (root `tsconfig.json` + `reference-impl/tsconfig.json`) |
| 2 | spec:validate | `npm run spec:validate` | 7 checks trên `specs/` (OpenAPI 3.1 + $ref, pos-sqlite nạp thật, cloud-postgres cấu trúc, permissions 5×39, AT ids, MCP tools, eval JSONL) |
| 3 | docs:stats | `npm run docs:stats` | thống kê docs/control-plane, cảnh báo doc lỗi thời hoặc control plane thiếu file |
| 4 | secrets | `npm run secrets` | quét token/key trong file tracked + untracked (escape: `pragma: allowlist secret`) |
| 5 | test | `npm test` (root) hoặc `cd reference-impl && npm test` | 37 test `node:test` |

Tiện ích:

```bash
npm run preflight      # kiểm tra môi trường + control plane, không chạy gate
npm run test:crash     # stress: giết tiến trình (mặc định 8 vòng; đặt CRASH_ROUNDS=30 cho đợt đêm)
cd reference-impl && npm run typecheck   # typecheck riêng workspace
```

Khi CI được dựng (task E1), mỗi dòng bảng trên map 1-1 thành một job; local command
chính là lệnh CI chạy — không có "chỉ xanh trên máy tôi".

## 5. Quy ước

- **reference-impl**: TypeScript thuần chạy trực tiếp trên Node (strip-types); import tương đối
  **có đuôi `.ts`**; test = `node:test` + `node:assert/strict`; tiền = số nguyên đồng,
  số lượng = phần nghìn (docs/12 §1.1).
- **specs/**: là normative — sửa = đổi hợp đồng. Ghi DECISIONS entry trong `.orchestrator/DECISIONS.md`.
- **docs/**: tiếng Việt. Code comment theo ngôn ngữ file xung quanh; commit message tiếng Anh.
- **tsconfig**: `strict` + `verbatimModuleSyntax` + `erasableSyntaxOnly` + `isolatedModules`
  (code phải chạy được bằng type-stripping của Node — không enum/namespace/parameter properties).
- ** Bí mật**: không commit `.env`, key, token — `npm run secrets` chặn; file mẫu dùng
  `.env.example` + giá trị placeholder.

## 6. Commit discipline

- Commit nhỏ, một việc một commit; message tiếng Anh, nói **tại sao**.
- Không commit `node_modules/`, `dist/`, `*.db*`, `.env*` (đã gitignore) hay file sinh tự động.
- Agent worker **không commit** — viết file xong báo cáo; Hermes review rồi commit/merge
  (`.orchestrator/AGENT_RULES.md` §2).
- Trước merge: `npm run gates` xanh + diff review theo checklist `docs/12` §4 nếu đụng
  `pos-core`/tiền/đồng bộ/quyền/migration.

### Verify độc lập cho PR chạm vùng [Bảo vệ]

Repo chỉ có một tài khoản GitHub nên không dùng được rule "Require review from Code Owners" —
GitHub chặn tự duyệt PR của chính mình (D-004, `.orchestrator/DECISIONS.md`). Thay vào đó, mọi
PR chạm vùng [Bảo vệ] (xem `.github/CODEOWNERS`) phải kèm kết quả **verify độc lập** trong mục
"Bằng chứng" của PR: đảo ngược phần sửa rồi chạy lại test — test phải đỏ lại. Việc này do
**Hermes** thực hiện, không dựa vào review tự động của cùng một tài khoản.

## 7. Control plane — `.orchestrator/`

| File | Vai trò | Ai ghi |
|---|---|---|
| `AGENT_RULES.md` | Luật binding mọi agent | Hermes only |
| `PROJECT_STATE.md` | Milestone hiện tại, completed, next up, blocked | Hermes |
| `TASKS.json` | `tasks[]` đang chạy + `backlog[]` (E1–E17 + G2) | Hermes |
| `DECISIONS.md` | Quyết định binding, mới nhất ở cuối; đổi frozen interface phải có entry | Hermes |
| `VERIFICATION.md` | Log verify — chỉ ghi sau khi Hermes chạy lại gate thật | Hermes only |
| `INTERFACES.md` | Bề mặt đóng băng giữa các lớp | Hermes |

Task card cho agent nằm ngoài repo (Hermes sinh); worktree theo convention
`F:\ban-le-hermes-worktrees\<TASK-ID>` trên branch `task/<id>-<slug>`.
