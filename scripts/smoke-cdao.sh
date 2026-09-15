#!/usr/bin/env bash
# Smoke test for the read-only CDAO API (/api/cdao/v1).
#
#   CDAO_BASE_URL=http://127.0.0.1:5001 \
#   CDAO_API_KEY_FILE=/root/cdao-work/staging-cdao-key \
#   scripts/smoke-cdao.sh
#
# The API key is read from a file and handed to curl through a temporary header
# file, so it never appears in shell history or process arguments.
# Requires bash, curl and python3. Makes ~45 requests (rate limit: 120/min).
set -uo pipefail

BASE="${CDAO_BASE_URL:?set CDAO_BASE_URL, e.g. http://127.0.0.1:5001}"
KEY_FILE="${CDAO_API_KEY_FILE:?set CDAO_API_KEY_FILE to a file containing the API key}"
API="$BASE/api/cdao/v1"
NIL_UUID="00000000-0000-0000-0000-000000000000"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
chmod 700 "$WORK"
BODY="$WORK/body.json"
KEY="$WORK/key.hdr"
printf 'Authorization: Bearer %s\n' "$(cat "$KEY_FILE")" > "$KEY"
printf 'Authorization: Bearer %s\n' "cdao_not_the_real_key" > "$WORK/wrong.hdr"
# Shaped like a CRM user session JWT: must never be accepted here.
printf 'Authorization: Bearer %s\n' "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJl" > "$WORK/jwt.hdr"

PASS=0
FAIL=0

# call METHOD URL [HEADER_FILE] -> prints the HTTP status; body is saved to $BODY
call() {
  local args=(-s -o "$BODY" -w '%{http_code}' --max-time 20 -X "$1")
  if [ -n "${3:-}" ]; then args+=(-H "@$3"); fi
  curl "${args[@]}" "$2"
}

# py EXPR -> exit 0 when EXPR is truthy, with d = parsed $BODY
py() {
  python3 - "$BODY" "$1" <<'PY'
import json, os, re, sys, urllib.parse
try:
    d = json.load(open(sys.argv[1]))
    ok = bool(eval(sys.argv[2]))
except Exception:
    ok = False
sys.exit(0 if ok else 1)
PY
}

# get EXPR -> prints EXPR evaluated with d = parsed $BODY (empty on error)
get() {
  python3 - "$BODY" "$1" 2>/dev/null <<'PY'
import json, os, re, sys, urllib.parse
d = json.load(open(sys.argv[1]))
v = eval(sys.argv[2])
print("" if v is None else v)
PY
}

# check NAME EXPECTED_STATUS ACTUAL_STATUS [PYTHON_ASSERTION]
check() {
  local name="$1" want="$2" got="$3" assertion="${4:-}"
  if [ "$got" != "$want" ]; then
    echo "FAIL  $name — expected HTTP $want, got $got: $(case "$got" in 2*) echo "(response data omitted)" ;; *) head -c 160 "$BODY" ;; esac)"
    FAIL=$((FAIL + 1))
    return
  fi
  if [ -n "$assertion" ] && ! py "$assertion"; then
    echo "FAIL  $name — HTTP $got but assertion failed: $assertion"
    FAIL=$((FAIL + 1))
    return
  fi
  echo "PASS  $name"
  PASS=$((PASS + 1))
}

LEAD_HIDDEN="['notes','lost_reason','ai_flag_reason','survey_data','additional_contacts','deposit_amount','deposit_number','gmail_thread_id']"
EVENT_HIDDEN="['deposit_amount','total_cost','labor_cost','supplies_cost','venue_fees','dietary_restrictions','special_requests','accessibility_needs','menu','beo_document_html','poc_email','poc_phone','cancellation_reason','post_event_feedback']"
CLIENT_HIDDEN="['lifetime_revenue','average_event_value','notes','lost_intelligence','additional_contacts']"

echo "Target: $API"

echo "== Authentication =="
check "no key -> 401" 401 "$(call GET "$API/leads")"
check "wrong key -> 401" 401 "$(call GET "$API/leads" "$WORK/wrong.hdr")"
check "user-session-style JWT -> 401" 401 "$(call GET "$API/leads" "$WORK/jwt.hdr")"
check "CDAO key cannot use the CRM CRUD API (/api/leads) -> 401" 401 "$(call GET "$BASE/api/leads" "$KEY")"

echo "== Read-only =="
for method in POST PUT PATCH DELETE; do
  check "$method /leads with valid key -> 405" 405 "$(call "$method" "$API/leads" "$KEY")"
done
check "PATCH /leads/:id (gateway Phase 2 route) -> 405" 405 "$(call PATCH "$API/leads/$NIL_UUID" "$KEY")"
check "POST /leads/:id/activities (gateway Phase 2 route) -> 405" 405 "$(call POST "$API/leads/$NIL_UUID/activities" "$KEY")"

echo "== Companies =="
check "list companies" 200 "$(call GET "$API/companies" "$KEY")" \
  "d['pagination']['total'] > 0 and all(re.fullmatch(r'co_[0-9a-f]{16}', c['company_id']) for c in d['data'])"
COMPANY_ID="$(get "d['data'][0]['company_id']")"
COMPANY_Q="$(get "urllib.parse.quote(d['data'][0]['name'])")"
check "search companies by name" 200 "$(call GET "$API/companies?query=$COMPANY_Q" "$KEY")" \
  "any(c['company_id'] == '$COMPANY_ID' for c in d['data'])"
check "company detail" 200 "$(call GET "$API/companies/$COMPANY_ID" "$KEY")" \
  "d['data']['company_id'] == '$COMPANY_ID' and len(d['data']['leads']) + len(d['data']['clients']) > 0"
check "unknown company -> 404" 404 "$(call GET "$API/companies/co_0000000000000000" "$KEY")"
check "malformed company id -> 404" 404 "$(call GET "$API/companies/not-an-id" "$KEY")"

echo "== Leads =="
check "list leads (default page)" 200 "$(call GET "$API/leads" "$KEY")" \
  "d['pagination']['page'] == 1 and d['pagination']['page_size'] == 50 and 0 < len(d['data']) <= 50 and len(d['meta']['stages']) > 0"
check "leads hide sensitive fields" 200 "$(call GET "$API/leads" "$KEY")" \
  "not any(k in r for r in d['data'] for k in $LEAD_HIDDEN)"
LEAD_TOTAL="$(get "d['pagination']['total']")"
LEAD_ID="$(get "d['data'][0]['id']")"
export LEAD_STAGE="$(get "next(r['stage'] for r in d['data'] if r['stage'])")"
LEAD_STAGE_Q="$(get "urllib.parse.quote(next(r['stage'] for r in d['data'] if r['stage']).upper())")"
check "page 2" 200 "$(call GET "$API/leads?page=2" "$KEY")" \
  "d['pagination']['page'] == 2 and '$LEAD_ID' not in [r['id'] for r in d['data']]"
check "status filter is case-insensitive" 200 "$(call GET "$API/leads?status=$LEAD_STAGE_Q" "$KEY")" \
  "len(d['data']) > 0 and all((r['stage'] or '').lower() == os.environ['LEAD_STAGE'].lower() for r in d['data'])"
check "unknown lead status matches nothing" 200 "$(call GET "$API/leads?status=no-such-stage" "$KEY")" \
  "d['data'] == [] and d['pagination']['total'] == 0"
check "updated_since filter" 200 "$(call GET "$API/leads?updated_since=2026-01-01" "$KEY")" \
  "all(r['updated_date'] >= '2026-01-01' for r in d['data'])"
check "invalid updated_since -> 400" 400 "$(call GET "$API/leads?updated_since=yesterday" "$KEY")"
check "impossible date 2026-02-31 -> 400" 400 "$(call GET "$API/leads?updated_since=2026-02-31" "$KEY")"
check "page=0 -> 400" 400 "$(call GET "$API/leads?page=0" "$KEY")"
check "page=abc -> 400" 400 "$(call GET "$API/leads?page=abc" "$KEY")"
check "lead detail" 200 "$(call GET "$API/leads/$LEAD_ID" "$KEY")" \
  "d['data']['id'] == '$LEAD_ID' and isinstance(d['data']['events'], list) and not any(k in d['data'] for k in $LEAD_HIDDEN)"
check "unknown lead -> 404" 404 "$(call GET "$API/leads/$NIL_UUID" "$KEY")"
check "malformed lead id -> 404" 404 "$(call GET "$API/leads/12345" "$KEY")"

echo "== Events =="
check "list events hides sensitive fields" 200 "$(call GET "$API/events" "$KEY")" \
  "d['pagination']['total'] > 0 and not any(k in r for r in d['data'] for k in $EVENT_HIDDEN)"
EVENT_ID="$(get "d['data'][0]['id']")"
check "date range filter" 200 "$(call GET "$API/events?start=2026-01-01&end=2026-12-31" "$KEY")" \
  "all('2026-01-01' <= r['event_date'] < '2027-01-01' for r in d['data'])"
check "start after end -> 400" 400 "$(call GET "$API/events?start=2026-12-31&end=2026-01-01" "$KEY")"
check "status filter (several, mixed case)" 200 "$(call GET "$API/events?status=planning,DEPOSIT%20RECEIVED" "$KEY")" \
  "len(d['data']) > 0 and all(r['stage'].lower() in ('planning', 'deposit received') for r in d['data'])"
check "unknown event status matches nothing (no enum error)" 200 "$(call GET "$API/events?status=not-a-stage" "$KEY")" \
  "d['data'] == [] and d['pagination']['total'] == 0"
check "event detail" 200 "$(call GET "$API/events/$EVENT_ID" "$KEY")" \
  "d['data']['id'] == '$EVENT_ID' and not any(k in d['data'] for k in $EVENT_HIDDEN)"
check "unknown event -> 404" 404 "$(call GET "$API/events/$NIL_UUID" "$KEY")"

echo "== Clients =="
call GET "$API/companies?page_size=200" "$KEY" > /dev/null
CLIENT_COMPANY="$(get "next((c['company_id'] for c in d['data'] if c['client_count'] > 0), '')")"
if [ -n "$CLIENT_COMPANY" ]; then
  call GET "$API/companies/$CLIENT_COMPANY" "$KEY" > /dev/null
  CLIENT_ID="$(get "d['data']['clients'][0]['id']")"
  check "client detail (company_id matches its company)" 200 "$(call GET "$API/clients/$CLIENT_ID" "$KEY")" \
    "d['data']['id'] == '$CLIENT_ID' and d['data']['company_id'] == '$CLIENT_COMPANY' and isinstance(d['data']['leads'], list) and isinstance(d['data']['events'], list) and not any(k in d['data'] for k in $CLIENT_HIDDEN)"
else
  echo "SKIP  client detail — no company with clients found"
fi
check "unknown client -> 404" 404 "$(call GET "$API/clients/$NIL_UUID" "$KEY")"

echo "== Pipeline =="
check "pipeline totals are consistent" 200 "$(call GET "$API/pipeline" "$KEY")" \
  "d['data']['leads']['total'] == $LEAD_TOTAL == sum(c['total'] for c in d['data']['leads']['by_channel']) and d['data']['events']['total'] == sum(s['count'] for s in d['data']['events']['stages'])"
check "pipeline with date range" 200 "$(call GET "$API/pipeline?start=2026-01-01&end=2026-06-30" "$KEY")" \
  "d['data']['range']['end_exclusive'].startswith('2026-07-01')"
check "pipeline bad date -> 400" 400 "$(call GET "$API/pipeline?start=01/01/2026" "$KEY")"

echo "== Routing and CRM regression =="
check "unknown CDAO path -> 404 JSON" 404 "$(call GET "$API/nope" "$KEY")" "'error' in d"
check "CRM health still OK" 200 "$(call GET "$BASE/api/health")" "d.get('status') == 'ok'"
check "CRM API still requires login" 401 "$(call GET "$BASE/api/leads")"
check "CRM web app still served" 200 "$(call GET "$BASE/")"

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
