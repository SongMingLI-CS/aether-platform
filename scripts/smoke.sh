#!/usr/bin/env bash
# ============================================================
# Aether Platform V1.0 local smoke test (G1-G10 quick gate)
#
#   Prereq: backend running (default http://localhost:8080).
#   Usage:  bash scripts/smoke.sh [BASE_URL]
# ============================================================
set -euo pipefail

BASE_URL="${1:-http://localhost:8080}"
step=0

fail() { echo "SMOKE FAIL at step ${step}: $1" >&2; exit 1; }

# 1) ping includes version
step=1
PING="$(curl -fsS "${BASE_URL}/api/ping")"
echo "${PING}" | grep -q '"version"' || fail 'ping lacks version'
echo "OK  1 ping (version present)"

# 2) create two similar atoms -> outbox discovers one connection
step=2
A="$(curl -fsS -X POST "${BASE_URL}/api/v1/atoms" -H 'Content-Type: application/json' \
  -d '{"contentText":"Smoke test atom alpha 完全相同的重复串","contentType":"TEXT","title":"smoke-a","tags":["smoke"]}')"
B="$(curl -fsS -X POST "${BASE_URL}/api/v1/atoms" -H 'Content-Type: application/json' \
  -d '{"contentText":"Smoke test atom beta 完全相同的重复串","contentType":"TEXT","title":"smoke-b","tags":["smoke"]}')"
A_ID="$(echo "${A}" | sed -n 's/.*"id":\([0-9]*\).*/\1/p' | head -1)"
CONNECTED=0
for _ in $(seq 1 20); do
  COUNT="$(curl -fsS "${BASE_URL}/api/v1/connections?status=PENDING&size=1" \
    | sed -n 's/.*"totalElements":\([0-9]*\).*/\1/p' | head -1)"
  [ -n "$COUNT" ] && [ "$COUNT" -gt 0 ] && CONNECTED=1 && break
  sleep 1
done
[ "$CONNECTED" = 1 ] || fail 'no connection discovered via outbox'
echo "OK  2 atom create -> outbox -> connection (atom ids ${A_ID},${B_ID})"

# 3) tag filter + keyword search
step=3
TAG_HIT="$(curl -fsS "${BASE_URL}/api/v1/atoms?tag=smoke" | grep -c '"id"' || true)"
[ "$TAG_HIT" -ge 1 ] || fail 'tag filter returned nothing'
KW_HIT="$(curl -fsS --get "${BASE_URL}/api/v1/atoms" --data-urlencode 'keyword=Smoke' | grep -c '"id"' || true)"
[ "$KW_HIT" -ge 1 ] || fail 'keyword search returned nothing'
echo "OK  3 tag filter + fulltext keyword search"

# 4) index rebuild
step=4
curl -fsS -X POST "${BASE_URL}/api/v1/admin/index/rebuild" | grep -q '"code":0' || fail 'rebuild failed'
echo "OK  4 index rebuild"

# 5) export -> re-import is fully duplicate-skipped
step=5
curl -fsS "${BASE_URL}/api/v1/atoms/export" > /tmp/aether-smoke-export.json
grep -q '"schemaVersion":"1.0"' /tmp/aether-smoke-export.json || fail 'export schemaVersion missing'
IMPORT="$(curl -fsS -X POST "${BASE_URL}/api/v1/atoms/import" \
  -H 'Content-Type: application/json' --data-binary @/tmp/aether-smoke-export.json)"
TOTAL="$(echo "${IMPORT}" | sed -n 's/.*"total":\([0-9]*\).*/\1/p' | head -1)"
CREATED="$(echo "${IMPORT}" | sed -n 's/.*"created":\([0-9]*\).*/\1/p' | head -1)"
[ "$CREATED" = "0" ] || fail "re-import created ${CREATED} rows (expected 0)"
echo "OK  5 export/import roundtrip idempotent (${TOTAL} rows)"

# 6) CORS header present
step=6
curl -fsSI -H 'Origin: http://localhost:5173' "${BASE_URL}/api/ping" \
  | grep -qi 'access-control-allow-origin' || fail 'missing CORS header'
echo "OK  6 CORS header"

echo "SMOKE PASS (all ${step} steps)"
