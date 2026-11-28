#!/usr/bin/env bash
# MatchDay Live demo helper for the presentation (talks to the deployed AWS stack).
#
#   scripts/demo.sh login                          sign the two demo staff accounts in again
#   scripts/demo.sh import                         FR1: import the CST tournament, invite the official
#   scripts/demo.sh create-cup ["Name"]            FR1 + FR11: a new 4-team cup with 6 matches, official invited
#   scripts/demo.sh invite <tid> <email> <role>    FR11: add a scorekeeper, official or organizer
#   scripts/demo.sh forbidden <tid>                FR11: the official is refused for scoring and inviting (403)
#   scripts/demo.sh teams <tid>                    list team ids (for follow)
#   scripts/demo.sh matches <tid> [group]          list match ids
#   scripts/demo.sh follow <tid> <teamId> <email>  FR8: email alerts for one team (confirm the email first)
#   scripts/demo.sh play <tid> <mid> <home> <away> FR2: start, goals, both halves, end (waits for the official)
#   scripts/demo.sh approve <tid> <mid>            FR4: the official approves
#   scripts/demo.sh dispute <tid> <mid>            FR5: the official disputes (standings do not change)
#   scripts/demo.sh state <tid> <mid>              live state of one match
#   scripts/demo.sh prepare-group <tid> <group>    FR7: play and approve every match in a group but the last
#
# Needs: AWS CLI (profile "matchday", or set MATCHDAY_AWS_PROFILE), curl, python3.
# Accounts: DEMO_ACCOUNTS file with "email password" lines (default ~/matchday-demo-accounts.txt);
# the first line is the organizer/scorekeeper, the second the official. Never commit that file.
# API Gateway caches permissions for 5 minutes per sign-in, so this script signs in again after
# anything that changes memberships.
set -euo pipefail

# Always the project account: a shell may default to another profile (e.g. a local emulator).
export AWS_PROFILE="${MATCHDAY_AWS_PROFILE:-matchday}"
ACCOUNTS="${DEMO_ACCOUNTS:-$HOME/matchday-demo-accounts.txt}"
STATE_DIR="${DEMO_STATE_DIR:-$HOME/.matchday-demo}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { echo "error: $*" >&2; exit 1; }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

# ---- configuration: read from the deployed stacks once, then cached ----------------------------
config() {
  if [[ ! -s "$STATE_DIR/config.json" ]]; then
    local site
    site=$(aws cloudformation describe-stacks --stack-name MatchDay-Frontend \
      --query "Stacks[0].Outputs[?OutputKey=='SiteUrl'].OutputValue" --output text)
    curl -fsS "$site/config.json" > "$STATE_DIR/config.json"
    echo "$site" > "$STATE_DIR/site"
  fi
  API=$(json 'd["apiUrl"].rstrip("/")' < "$STATE_DIR/config.json")
  CLIENT_ID=$(json 'd["userPoolClientId"]' < "$STATE_DIR/config.json")
  SITE=$(cat "$STATE_DIR/site")
}

account() { [[ -r "$ACCOUNTS" ]] || die "no accounts file at $ACCOUNTS"; sed -n "${1}p" "$ACCOUNTS"; }
ORG_EMAIL() { account 1 | awk '{print $1}'; }
OFFICIAL_EMAIL() { account 2 | awk '{print $1}'; }

login() {
  config
  local n email pass
  for n in 1 2; do
    read -r email pass <<<"$(account $n)"
    aws cognito-idp initiate-auth --client-id "$CLIENT_ID" --auth-flow USER_PASSWORD_AUTH \
      --auth-parameters "USERNAME=$email,PASSWORD=$pass" \
      --query AuthenticationResult.IdToken --output text > "$STATE_DIR/token-$n"
    chmod 600 "$STATE_DIR/token-$n"
  done
  echo "signed in: $(ORG_EMAIL) (organizer/scorekeeper), $(OFFICIAL_EMAIL) (official)"
}
token() {
  local f="$STATE_DIR/token-$1"
  # Tokens last an hour; sign in again when the file is older than 50 minutes.
  if [[ ! -s "$f" || -n "$(find "$f" -mmin +50)" ]]; then login >/dev/null; fi
  cat "$f"
}

# call <who: 1|2|-> <METHOD> <path> [json body]  → prints body, then "HTTP nnn" on stderr
call() {
  local who=$1 method=$2 path=$3 body=${4:-}
  local args=(-sS -X "$method" "$API$path" -H 'content-type: application/json' -w '\n%{http_code}')
  [[ $who != - ]] && args+=(-H "Authorization: $(token "$who")")
  [[ -n $body ]] && args+=(-d "$body")
  local out code
  out=$(curl "${args[@]}")
  code=${out##*$'\n'}
  printf '%s\n' "${out%$'\n'*}"
  echo "HTTP $code" >&2
  [[ $code =~ ^2 ]]
}

state_of() { # tournament match → status|home|away|waiting(yes/no)
  aws dynamodb get-item --table-name MatchState --key "{\"pk\":{\"S\":\"$1#$2\"}}" --output json |
    python3 -c 'import json,sys; i=json.load(sys.stdin).get("Item",{}); g=lambda k:list(i.get(k,{"S":"-"}).values())[0]
print(g("status"), g("homeScore"), g("awayScore"), "yes" if "verificationToken" in i else "no", sep="|")'
}

wait_for() { # tournament match status [needToken] — poll until the Scoring Service has applied it
  local i s
  for i in $(seq 1 30); do
    s=$(state_of "$1" "$2")
    if [[ ${s%%|*} == "$3" && ( -z ${4:-} || ${s##*|} == yes ) ]]; then return 0; fi
    sleep 2
  done
  die "match $2 did not reach '$3' (now: $s)"
}

# ---- commands ------------------------------------------------------------------------------------
cmd_import() {
  config
  say "FR1: importing the CST tournament"
  local tid
  # curl -d @file sends the file's contents.
  tid=$(call 1 POST /tournaments/import "@$REPO/data/cst-2026.json" | json 'd["id"]')
  echo "tournament $tid"
  login >/dev/null
  cmd_invite "$tid" "$(OFFICIAL_EMAIL)" official
  login >/dev/null
  echo "Set the site to this tournament: SITE_TOURNAMENT_ID=$tid (see docs/setup.md)."
}

cmd_create_cup() {
  config
  local name=${1:-"MatchDay Demo Cup"} tid
  say "FR1: creating \"$name\""
  tid=$(call 1 POST /tournaments "$(python3 -c 'import json,sys,datetime as d
t=d.date.today(); print(json.dumps({"name":sys.argv[1],"startDate":str(t),"endDate":str(t+d.timedelta(days=7)),"format":"league","sports":[{"sport":"football"}]}))' "$name")" | json 'd["id"]')
  echo "tournament $tid"
  login >/dev/null # the new organizer membership needs a fresh sign-in
  local codes=(RED BLU GRN YEL) names=("Red Lions" "Blue Hawks" "Green Yaks" "Yellow Takins") ids=() i
  for i in 0 1 2 3; do
    ids+=("$(call 1 POST "/tournaments/$tid/teams" "{\"sport\":\"football\",\"code\":\"${codes[$i]}\",\"name\":\"${names[$i]}\",\"group\":\"A\"}" 2>/dev/null | json 'd["id"]')")
  done
  echo "teams: ${names[*]} (ids ${ids[*]})"
  local pairs=("0 1" "2 3" "0 2" "1 3" "0 3" "1 2") n=0 p h a
  for p in "${pairs[@]}"; do
    read -r h a <<<"$p"; n=$((n + 1))
    call 1 POST "/tournaments/$tid/fixtures" "{\"sport\":\"football\",\"stage\":\"group\",\"group\":\"A\",\"homeTeamId\":${ids[$h]},\"awayTeamId\":${ids[$a]},\"kickoffAt\":\"$(date -u -d "+$n day" +%Y-%m-%dT12:00:00Z)\"}" >/dev/null 2>&1
  done
  echo "6 group matches scheduled"
  cmd_invite "$tid" "$(OFFICIAL_EMAIL)" official
  login >/dev/null
  echo "Done: tournament $tid. Matches: scripts/demo.sh matches $tid"
}

cmd_invite() {
  config; [[ $# -eq 3 ]] || die "usage: invite <tid> <email> <role>"
  say "FR11: inviting $2 as $3 to tournament $1"
  call 1 POST "/tournaments/$1/members" "{\"email\":\"$2\",\"role\":\"$3\"}"
  echo "They must sign in again before using it (permissions are cached for 5 minutes)."
}

cmd_forbidden() {
  config; [[ $# -eq 1 ]] || die "usage: forbidden <tid>"
  local mid
  mid=$(curl -sS "$API/tournaments/$1/fixtures" | json 'd["fixtures"][0]["id"]')
  say "FR11: the official tries to start match $mid (should be refused)"
  call 2 POST "/tournaments/$1/matches/$mid/start" || true
  say "FR11: the official tries to invite someone (should be refused)"
  call 2 POST "/tournaments/$1/members" '{"email":"someone@example.com","role":"official"}' || true
}

cmd_teams() {
  config; curl -sS "$API/tournaments/$1/snapshot" |
    python3 -c 'import json,sys
for t in json.load(sys.stdin)["snapshot"]["teams"]: print("%4s  %-2s  %s" % (t["id"], t.get("group_code") or "-", t["name"]))'
}

cmd_matches() {
  config; curl -sS "$API/tournaments/$1/fixtures" | python3 -c 'import json,sys
g=sys.argv[1] if len(sys.argv)>1 else None
for m in json.load(sys.stdin)["fixtures"]:
  if g and m["group_code"]!=g: continue
  print("id %4s  #%-3s %-14s %-2s teams %s v %s" % (m["id"], m["number"], m["stage"], m["group_code"] or "-", m["home_team_id"], m["away_team_id"]))' ${2:-}
}

cmd_follow() {
  config; [[ $# -eq 3 ]] || die "usage: follow <tid> <teamId> <email>"
  say "FR8: $3 follows team $2"
  call - POST "/tournaments/$1/teams/$2/follow" "{\"email\":\"$3\"}"
}

cmd_play() {
  config; [[ $# -eq 4 ]] || die "usage: play <tid> <mid> <homeGoals> <awayGoals>"
  local tid=$1 mid=$2 hg=$3 ag=$4 i
  local base="/tournaments/$tid/matches/$mid"
  say "FR2: playing match $mid ($hg-$ag)"
  call 1 POST "$base/start" >/dev/null
  for ((i = 1; i <= hg; i++)); do call 1 POST "$base/events" "{\"eventId\":\"demo-$mid-h$i-$RANDOM$RANDOM\",\"type\":\"goal\",\"side\":\"home\",\"minute\":$((i * 9))}" >/dev/null; done
  call 1 POST "$base/period" '{"action":"end_period"}' >/dev/null
  call 1 POST "$base/period" '{"action":"start_period"}' >/dev/null
  for ((i = 1; i <= ag; i++)); do call 1 POST "$base/events" "{\"eventId\":\"demo-$mid-a$i-$RANDOM$RANDOM\",\"type\":\"goal\",\"side\":\"away\",\"minute\":$((45 + i * 9))}" >/dev/null; done
  call 1 POST "$base/end" >/dev/null
  wait_for "$tid" "$mid" ended token
  echo "match $mid ended $hg-$ag; waiting for an official"
}

cmd_verify() {
  config; [[ $# -eq 3 ]] || die "usage: approve|dispute <tid> <mid>"
  local decision=$1 tid=$2 mid=$3
  say "FR4/FR5: the official chooses \"$decision\" for match $mid"
  call 2 POST "/tournaments/$tid/matches/$mid/verify" "{\"decision\":\"$decision\"}" >/dev/null
  if [[ $decision == approve ]]; then wait_for "$tid" "$mid" confirmed; else wait_for "$tid" "$mid" disputed; fi
  echo "match $mid is now $(state_of "$tid" "$mid" | cut -d'|' -f1)"
}

cmd_state() { config; echo "status|home|away|waiting for official: $(state_of "$1" "$2")"; }

cmd_prepare_group() {
  config; [[ $# -eq 2 ]] || die "usage: prepare-group <tid> <group>"
  local tid=$1 group=$2 ids last mid scores=("2 0" "1 1" "0 1" "3 1" "1 0" "2 2" "0 2" "1 2" "2 1")
  mapfile -t ids < <(curl -sS "$API/tournaments/$tid/fixtures" | python3 -c 'import json,sys
for m in json.load(sys.stdin)["fixtures"]:
  if m["group_code"]==sys.argv[1] and m["stage"]=="group": print(m["id"])' "$group")
  [[ ${#ids[@]} -ge 2 ]] || die "group $group has no matches"
  last=${ids[-1]}
  say "FR7 setup: playing and approving $((${#ids[@]} - 1)) of ${#ids[@]} matches in group $group (leaving match $last)"
  local k=0
  for mid in "${ids[@]:0:${#ids[@]}-1}"; do
    case $(state_of "$tid" "$mid" | cut -d'|' -f1) in
      confirmed) echo "match $mid already confirmed"; continue ;;
      scheduled) ;;
      *) die "match $mid has already been played but is not confirmed; use a fresh import" ;;
    esac
    read -r h a <<<"${scores[$((k % ${#scores[@]}))]}"; k=$((k + 1))
    cmd_play "$tid" "$mid" "$h" "$a" >/dev/null 2>&1 || die "match $mid failed"
    cmd_verify approve "$tid" "$mid" >/dev/null 2>&1 || die "approving match $mid failed"
    echo "match $mid confirmed $h-$a"
  done
  echo "Ready. In the demo: play $tid $last <h> <a>, then approve $tid $last; the group winner and runner-up move into the knockouts."
}

case "${1:-}" in
  login) login ;;
  import) cmd_import ;;
  create-cup) shift; cmd_create_cup "$@" ;;
  invite) shift; cmd_invite "$@" ;;
  forbidden) shift; cmd_forbidden "$@" ;;
  teams) shift; cmd_teams "$@" ;;
  matches) shift; cmd_matches "$@" ;;
  follow) shift; cmd_follow "$@" ;;
  play) shift; cmd_play "$@" ;;
  approve) shift; cmd_verify approve "$@" ;;
  dispute) shift; cmd_verify dispute "$@" ;;
  state) shift; cmd_state "$@" ;;
  prepare-group) shift; cmd_prepare_group "$@" ;;
  *) sed -n '2,20p' "$0"; exit 1 ;;
esac
