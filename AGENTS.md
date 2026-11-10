# AGENTS.md — ban-le-hermes

Repo chứa **bộ thiết kế triển khai** phần mềm bán lẻ offline-first cho minimart Việt Nam:
POS Windows (Electron, offline-first) + quản trị web + Hermes AI trên cloud.

- `docs/` — 14 chương thiết kế (00 = quyết định & 8 nguyên tắc bất biến, 12 = giao việc)
- `specs/` — đặc tả normative đã đóng băng (xem `.orchestrator/INTERFACES.md`)
- `reference-impl/` — lõi TypeScript tham chiếu, 37 test, **zero runtime deps** — chuẩn hành vi
- `prototype/thu-ngan.html` — màn hình thu ngân bấm được
- `.orchestrator/` — control plane (xem CONTRIBUTING.md §Control plane)

## For agent workers

- You work here only when a task card explicitly dispatches you; the card's `scope` wins.
- Write ONLY files in scope. Never touch `docs/**`, `specs/**`, `prototype/**`,
  `.orchestrator/**`, or this file unless the card explicitly says so — propose changes
  in your final report instead.
- Do NOT commit, merge, rebase, push, checkout, or create branches. Hermes owns git.
- DONE is not "agent says done": every gate must pass — `npm run gates` (xem CONTRIBUTING.md).
- Evidence required: files changed + exact commands + real output. Unknowns stay unknown;
  fabricated results disqualify the task.
- Blocked → state it in the report; do not work around outside scope.
- Artifacts: follow the language of the surrounding file (docs/code comments hiện tiếng Việt;
  commit messages và báo cáo kỹ thuật tiếng Anh). Reports to the user: Vietnamese.
- Full binding rules: `.orchestrator/AGENT_RULES.md`.

## For Hermes (orchestrator)

- Canonical prompt: `PROMPT.md`. State: `.orchestrator/PROJECT_STATE.md` · tasks: `.orchestrator/TASKS.json`.
- Dispatch heavy coding to **Devin CLI** (sole coding lane); Hermes keeps orchestrate + git + verify.
- Verify routing before the first action of any task — gate below is mandatory.
- Agent DONE ≠ DONE: only Hermes re-runs the gates (`.orchestrator/VERIFICATION.md` format).

## Routing gate (hard rule — applies before the first action of any task)

1. Load `skill-router`, read its lane table, then load the ONE named lane skill before doing the work.
2. A round that skips the lane skill is **PARTIAL**, never DONE. Do not claim a skill is
   active unless its body was actually loaded in this session.

| Task shape | Lane skill |
|---|---|
| Viết/sửa code | `test-driven-development` → `coding-quality-gate` |
| Bug khó, sửa mãi không xong | `systematic-debugging` |
| Đụng tiền/sổ kho/đồng bộ/thanh toán/quyền (domain-critical) | `systematic-debugging` + checklist `docs/12` §4 trước khi merge |
| Đóng vòng code (gate cuối) | `coding-quality-gate` |
| Review trước commit/push | `requesting-code-review` |
| PR có review comments | `resolve-reviews` |
| Cần impact/callers/flows | `code-review-graph` |
| Cần bản đồ kiến trúc | `hermes-codemap` |
| Giao việc code nặng | `devin-cli` |
| Điều phối nhiều agent / audit dự án | `lead-orchestrator` |
| Browser / scrape / login | `browser-control` |
| Đánh giá & adopt repo/tool mới | `capability-adoption` |
| Memory / recall việc cũ | `claude-mem-hermes` |
| Dùng lệnh/cấu hình Hermes | `hermes-agent` |
| Sau mỗi round: tự nâng cấp core/skill/lib/config | `hermes-self-upgrade` |

Quy tắc:

- Không load skill không liên quan; một skill đủ thì không load thêm.
- Skill là procedure bắt buộc — theo đúng bước và gate của nó.
- Skill thiếu bước/sai lệnh → patch skill đó (ghi rõ lý do), không lách.
- Việc code nặng giao **Devin CLI**; Hermes giữ vai trò orchestrate + verify, không tự viết code dài.
- "Devin" ALWAYS means Devin CLI — lane duy nhất; không MCP, không REST/API cloud.
