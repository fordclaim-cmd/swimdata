#!/usr/bin/env bash
# Regression tests for the destructive-delete guards and Monthly/Non-Monthly
# rules enforced by database triggers.
#
# Runs public.run_route_trigger_regression_tests(), which exercises the triggers
# against a throwaway pool and rolls every change back. Requires an admin JWT.
#
#   ACCESS_TOKEN=<admin jwt> bash scripts/run-db-trigger-tests.sh
set -euo pipefail

URL="${VITE_SUPABASE_URL:-${SUPABASE_URL:-}}"
KEY="${VITE_SUPABASE_PUBLISHABLE_KEY:-${SUPABASE_PUBLISHABLE_KEY:-}}"
# Was: fell back to a third-party platform's browser token. Removed — this
# project has no relationship with that platform. Set ACCESS_TOKEN yourself.
TOKEN="${ACCESS_TOKEN:-}"

if [ -z "$URL" ] || [ -z "$KEY" ] || [ -z "$TOKEN" ]; then
  echo "Missing project URL, publishable key, or ACCESS_TOKEN (admin JWT)." >&2
  exit 1
fi

RESULT=$(curl -sS -X POST "$URL/rest/v1/rpc/run_route_trigger_regression_tests" \
  -H "apikey: $KEY" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{}')

echo "$RESULT" | python3 -m json.tool
echo "$RESULT" | grep -q '"ok": *true' || { echo "TRIGGER REGRESSION TESTS FAILED" >&2; exit 1; }
echo "All trigger regression tests passed."
