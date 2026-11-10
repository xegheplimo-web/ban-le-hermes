# PROJECT STATE — ban-le-hermes

**Project**: ban-le-hermes — offline-first retail POS for Vietnamese minimarts with Hermes AI on cloud.
**Repo**: `F:\ban-le-hermes` · **Worktrees**: `F:\ban-le-hermes-worktrees\<TASK-ID>`

## Current milestone
**M0 — Green baseline + repo engineering foundation** (2026-11-11): `reference-impl` suite
green 37/37 ×3 consecutive; root workspace + gates (`typecheck → spec:validate → docs:stats →
secrets → test`); agent-facing docs (`AGENTS.md`, `PROMPT.md`, `CONTRIBUTING.md`); populated
control plane. Exit criteria: `npm run gates` exit 0 từ repo root + `npm test` trong
`reference-impl/` exit 0.

## Completed
- 2026-11-11 — workspace created, control plane seeded (bootstrap-project.sh).

## In progress
- T-001 (worktree `task/T-001-foundation`): agent side complete — awaiting Hermes verify.

## Next up
- Sau khi M0 được nghiệm thu: **E1** — monorepo `apps/` + `packages/` + CI (backlog đầu tiên,
  `docs/12` §2). Lưu ý E1/E2 mới là lúc `reference-impl` được chuyển vào `packages/` —
  T-001 cố ý KHÔNG động vào cấu trúc đó.

## Blocked
- none

## Key decisions (see DECISIONS.md)
- D-001 control plane seeded · D-002 red baseline fixed before CI
