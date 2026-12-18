#!/usr/bin/env bash
# Benchmark the Sapphire API: same seed, same machine, same commands for every build.
#
#   bench/bench.sh <path-to-sapphire-api> [label] [duration]
#
# Needs python3, openssl and oha (https://github.com/hatoo/oha). Results land in
# bench/results/<label>/ as oha JSON plus a summary.md table printed at the end.
set -euo pipefail

binary=${1:?usage: bench.sh <sapphire-api binary> [label] [duration]}
# Resolve before changing directory, so a path relative to the caller still works.
case $binary in
  /*) ;;
  *) binary=$PWD/$binary ;;
esac
cd "$(dirname "$0")"
label=${2:-run}
duration=${3:-${BENCH_DURATION:-5s}}
oha=${OHA:-oha}
port=${BENCH_PORT:-8099}
origin=https://app.sapphire.neonxsl.dev
issuer=https://clerk.sapphire.neonxsl.dev
out="results/$label"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$out"
rm -f "$out"/*.json

echo "seeding" >&2
python3 seed.py "$work/bench.sqlite3"

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$work/key.pem" 2>/dev/null
openssl rsa -in "$work/key.pem" -pubout -out "$work/key.pub" 2>/dev/null
token=$(python3 mint_token.py "$work/key.pem" u0001)
python3 - "$work/bench.sqlite3" "$work/body.json" "$work/presence.json" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
payload = db.execute("SELECT payload FROM user_data WHERE user_id='u0001'").fetchone()[0]
with open(sys.argv[2], "w", encoding="utf-8") as body:
    json.dump({"userName": "Student 0001", "payload": payload}, body, separators=(",", ":"))
with open(sys.argv[3], "w", encoding="utf-8") as body:
    json.dump({"subjectName": "Mathematics", "assessmentName": "Bench Task",
               "score": 84, "total": 100, "percent": 84, "weight": 20}, body, separators=(",", ":"))
PY

# The benchmark drives one address far past the production limits (the checked-in runs reach
# ~10,000 requests/second), and it is about the API rather than the limiter, so it raises them to
# an allowance the harness cannot reach. A 429 in results/ means a run outgrew this number.
SAPPHIRE_WEB_ORIGIN=$origin CLERK_ISSUER=$issuer CLERK_JWT_KEY_FILE="$work/key.pub" \
  SAPPHIRE_UNAUTHENTICATED_PER_MINUTE=6000000 SAPPHIRE_AUTHENTICATED_PER_MINUTE=6000000 \
  SAPPHIRE_USER_PER_MINUTE=6000000 \
  SAPPHIRE_DB="$work/bench.sqlite3" SAPPHIRE_LISTEN="127.0.0.1:$port" \
  "$binary" &
server=$!
trap 'kill $server 2>/dev/null; rm -rf "$work"' EXIT

for _ in $(seq 1 50); do
  curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/me" | grep -q 401 && break
  sleep 0.2
done

load() { # name, concurrency, oha arguments...
  local name=$1 concurrency=$2
  shift 2
  echo "  $name c=$concurrency" >&2
  "$oha" -z "$duration" -c "$concurrency" --worker-threads 4 --no-tui \
    --output-format json -o "$out/$name-c$concurrency.json" \
    -H "Authorization: Bearer $token" \
    "$@" >/dev/null
}

for concurrency in 1 8 32; do
  load me-data "$concurrency" "http://127.0.0.1:$port/me/data"
  load me-data-put "$concurrency" -m PUT -T application/json -D "$work/body.json" \
    "http://127.0.0.1:$port/me/data"
  load leaderboard "$concurrency" "http://127.0.0.1:$port/leaderboard?limit=100"
  load leaderboard-page "$concurrency" "http://127.0.0.1:$port/leaderboard?cursor=lb000000000015000&limit=100"
  load presence-put "$concurrency" -m PUT "http://127.0.0.1:$port/presence"
  load schedules "$concurrency" "http://127.0.0.1:$port/schedules?limit=50"
done

kill $server 2>/dev/null
wait $server 2>/dev/null || true
python3 summarize.py "$out"
