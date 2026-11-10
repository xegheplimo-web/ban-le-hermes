#!/usr/bin/env bash
# scan-secrets.sh — phát hiện bí mật vô tình bị đưa vào repo.
#
# Phạm vi: file git đang theo dõi + file mới chưa bị ignore
#         (git ls-files --cached --others --exclude-standard). Không có git thì quét toàn bộ
#         trừ .git/node_modules/.serena/agent_logs/_sandbox/dist.
#
# Hai tầng phát hiện:
#   A. Định dạng token đã biết (private key, AWS/GitHub/OpenAI/Slack/Google key, JWT, Bearer) — luôn FAIL.
#   B. Gán khóa-kín (api_key=, secret:, password:, token: ...) với giá trị >= 16 ký tự — FAIL,
#      trừ khi dòng đó có đánh dấu "pragma: allowlist secret" hoặc "nosecret", hoặc giá trị
#      rõ ràng là placeholder (your-key-here, example, changeme...).
# Tên file giống file bí mật (.env, *.pem, id_rsa...) cũng FAIL; .env.example được miễn.
#
# Escape hatch: thêm "# pragma: allowlist secret" (hoặc //, --) vào CUỐI dòng chứa ví dụ cố ý.
# Exit 0 = sạch · Exit 1 = có phát hiện.
set -u
cd "$(dirname "$0")/.."
ROOT=$(pwd)

FAIL=0
HITS=0
note() { echo "  FAIL  $*"; FAIL=$((FAIL+1)); }

LIST="$(mktemp 2>/dev/null)" || { LIST="${TMPDIR:-/tmp}/scan-secrets.$$.list"; : > "$LIST"; }
trap 'rm -f "$LIST"' EXIT

if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git ls-files -z --cached --others --exclude-standard > "$LIST"
else
  find . \( -name .git -o -name node_modules -o -name .serena -o -name agent_logs \
            -o -name _sandbox -o -name dist -o -name .orchestrator \) -prune \
       -o -type f -print0 > "$LIST"
fi

[ -s "$LIST" ] || { echo "scan-secrets: không có file nào để quét"; exit 0; }

ALLOW='pragma:[[:space:]]*allowlist secret|nosecret'
PLACEHOLDER='(changeme|change[-_ ]?me|placeholder|your[-_ ]?(api[-_ ]?)?(key|token|secret|password|credential)|example[-_ ]?(key|token|secret|value|api)|dummy|sample|redacted|insert[-_ ]?(key|token|secret|password)|<[a-zA-Z_-]+>|xxx+)'

# --- Tầng A: định dạng token đã biết ---
RE_A='(^|[^A-Za-z0-9_])(-----BEGIN [A-Z0-9 ]*PRIVATE KEY|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|Bearer[[:space:]]+[A-Za-z0-9._~+/=-]{20,})'
OUT_A="$(xargs -0 grep -IinE -H -- "$RE_A" < "$LIST" 2>/dev/null | grep -vE "$ALLOW" || true)"
if [ -n "$OUT_A" ]; then
  HITS=$((HITS + $(printf '%s\n' "$OUT_A" | wc -l)))
  printf '%s\n' "$OUT_A" | head -20 | sed 's/^/        /'
  note "token format đã biết ($HITS dòng, xem trên)"
fi

# --- Tầng B: gán khóa-kín = giá trị dài ---
RE_B="(^|[^A-Za-z0-9_])(api[_-]?key|apikey|secret|secret[_-]?key|token|access[_-]?token|auth[_-]?token|session[_-]?key|password|passwd|pwd|checksum[_-]?key|client[_-]?secret|private[_-]?key|access[_-]?key)[[:space:]]*[:=][[:space:]]*[\"']?[A-Za-z0-9/+_.=-]{16,}"
OUT_B="$(xargs -0 grep -IinE -H -i -- "$RE_B" < "$LIST" 2>/dev/null \
        | grep -vE "$ALLOW" | grep -viE "$PLACEHOLDER" || true)"
if [ -n "$OUT_B" ]; then
  B_LINES=$(printf '%s\n' "$OUT_B" | wc -l)
  HITS=$((HITS + B_LINES))
  printf '%s\n' "$OUT_B" | head -20 | sed 's/^/        /'
  note "gán khóa-kín khả nghi ($B_LINES dòng, xem trên)"
fi

# --- Tên file giống file bí mật ---
OUT_F="$(xargs -0 -n1 basename < "$LIST" 2>/dev/null | sort -u \
        | grep -iE '^(\.env($|\.(local|production|staging|prod|dev)$)|[^/]*\.(pem|p12|pfx|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)(\.|$)|credentials.*\.json|service[-_]?account.*\.json|google-services\.json)$' \
        | grep -v '^\.env\.example$' || true)"
if [ -n "$OUT_F" ]; then
  HITS=$((HITS + $(printf '%s\n' "$OUT_F" | wc -l)))
  printf '%s\n' "$OUT_F" | sed 's/^/        /'
  note "tên file giống file bí mật"
fi

echo
if [ "$FAIL" -eq 0 ]; then
  echo "scan-secrets: sạch"
  exit 0
else
  echo "scan-secrets: $HITS phát hiện — kiểm tra và thêm 'pragma: allowlist secret' nếu là ví dụ cố ý"
  exit 1
fi
