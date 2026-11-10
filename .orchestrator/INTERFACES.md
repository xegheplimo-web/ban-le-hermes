# INTERFACES — ban-le-hermes

Contracts between layers. Once a section is marked FROZEN, names/signatures change only via a
DECISIONS entry. Agents must not silently change frozen surfaces.

## 1. Normative spec files — FROZEN (seeded 2026-11-11, task T-001)

These files are the single source of truth for their domains; `reference-impl` loads them
directly (schema, permissions) so spec and code cannot drift. Changes require a DECISIONS entry.

- `specs/db/pos-sqlite.sql` — POS SQLite schema (immutable-document triggers, outbox,
  `v_stock_display`); loaded verbatim by `reference-impl/src/db.ts`
- `specs/api/openapi.yaml` — cloud API contract, OpenAPI 3.1 (31 paths / 33 operations)
- `specs/permissions/permissions.csv` — permission matrix: 39 permissions × 5 roles
  (owner/manager/cashier/stockkeeper/accountant), grants Y/P/N — single source for code, tests, docs
- `specs/mcp/hermes-tools.json` — 17 Hermes MCP tools (read-only views + drafts)

Related normative files (validated by `scripts/validate-specs.mjs`, not yet marked frozen):
`specs/db/cloud-postgres.sql`, `specs/tests/acceptance-cases.csv` (AT-01…AT-47),
`specs/hermes-eval/questions.jsonl` (100 câu), `specs/import/`.

## 2. Repo gates — FROZEN command surface (2026-11-11, task T-001)

`npm run gates` = `typecheck → spec:validate → docs:stats → secrets → test`, fail-fast.
Script names in root `package.json` are the contract; CI jobs (E1) map 1-1 to them.

## Freeze record

- 2026-11-11 — spec paths + gate command surface frozen by T-001 (pre-merge).
