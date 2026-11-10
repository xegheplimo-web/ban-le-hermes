#!/usr/bin/env bash
# preflight.sh — kiểm tra nhanh môi trường + control plane của ban-le-hermes.
# Read-only. Exit 0 = all green. Chạy trước khi verify hoặc trước một round mới.
set -u
cd "$(dirname "$0")/.."

PASS=0; FAIL=0
ok()  { echo "  PASS  $*"; PASS=$((PASS+1)); }
bad() { echo "  FAIL  $*"; FAIL=$((FAIL+1)); }

echo "== 1. runtime =="
if command -v node >/dev/null 2>&1; then
  V=$(node --version 2>/dev/null | sed 's/^v//')
  MAJOR=${V%%.*}
  MINOR=$(printf '%s' "$V" | cut -d. -f2 | cut -d- -f1)
  if [ "${MAJOR:-0}" -gt 22 ] || { [ "${MAJOR:-0}" -eq 22 ] && [ "${MINOR:-0}" -ge 18 ]; }; then
    ok "node $V (>= 22.18)"
  else
    bad "node $V — cần >= 22.18"
  fi
else
  bad "node không có trên PATH"
fi
command -v npm >/dev/null 2>&1 && ok "npm $(npm --version 2>/dev/null | head -1)" || bad "npm không có trên PATH"
if command -v python >/dev/null 2>&1; then
  ok "python $(python --version 2>&1)"
elif command -v python3 >/dev/null 2>&1; then
  ok "python3 $(python3 --version 2>&1)"
else
  bad "python không có trên PATH (gate docs:stats cần)"
fi

echo "== 2. scripts =="
for f in scripts/*.sh; do
  [ -e "$f" ] || continue
  if bash -n "$f" 2>/dev/null; then ok "bash -n $f"; else bad "bash -n $f"; fi
done
if [ -f scripts/validate-specs.mjs ]; then
  node --check scripts/validate-specs.mjs >/dev/null 2>&1 && ok "node --check validate-specs.mjs" || bad "validate-specs.mjs lỗi cú pháp"
fi

echo "== 3. spec inputs (validate-specs) =="
for f in specs/api/openapi.yaml specs/db/pos-sqlite.sql specs/db/cloud-postgres.sql \
         specs/permissions/permissions.csv specs/tests/acceptance-cases.csv \
         specs/mcp/hermes-tools.json specs/hermes-eval/questions.jsonl; do
  [ -f "$f" ] && ok "$f" || bad "thiếu $f"
done

echo "== 4. control plane =="
for f in .orchestrator/AGENT_RULES.md .orchestrator/TASKS.json .orchestrator/PROJECT_STATE.md \
         .orchestrator/DECISIONS.md .orchestrator/VERIFICATION.md .orchestrator/INTERFACES.md; do
  [ -f "$f" ] && ok "$f" || bad "thiếu $f"
done
if [ -f .orchestrator/TASKS.json ]; then
  node -e "const d=JSON.parse(require('fs').readFileSync('.orchestrator/TASKS.json','utf8'));if(!Array.isArray(d.tasks)||!Array.isArray(d.backlog))process.exit(1)" 2>/dev/null \
    && ok "TASKS.json parse + có tasks/backlog" || bad "TASKS.json không đúng schema"
fi

echo "== 5. deps =="
if [ -d node_modules/typescript ] && [ -d node_modules/yaml ] && [ -d node_modules/@types/node ]; then
  ok "devDeps đã cài (typescript, yaml, @types/node)"
else
  bad "thiếu devDeps — chạy 'npm install' ở root"
fi
[ -f package-lock.json ] && ok "package-lock.json" || bad "thiếu package-lock.json — chạy 'npm install'"

echo "== 6. git =="
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  ok "git worktree"
  DIRTY=$(git status --short 2>/dev/null | wc -l | tr -d ' ')
  echo "  info: $DIRTY file(s) chưa commit"
else
  bad "không phải git worktree"
fi

echo
echo "PREFLIGHT: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
