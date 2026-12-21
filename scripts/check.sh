#!/usr/bin/env bash
# Every check this project requires, in one place. CI, the Claude Code Stop hook
# and people all run this same file. Keep it under about two minutes; the
# Docker and real-Metabase checks stay in their own CI jobs.
#
# Runs on macOS and Linux from a fresh clone with dependencies installed.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT
names=(); pids=()

# check NAME COMMAND... : starts the command. Checks run in parallel, so use
# `&&` inside `bash -c` for steps that depend on each other.
check() {
  local name="$1"; shift
  "$@" >"$logs/${#names[@]}" 2>&1 &
  pids+=($!); names+=("$name")
}

# ── project checks ───────────────────────────────────────────────────────────
check "types" npm run --silent type-check
check "lint"  npm run --silent lint
check "tests" npm run --silent test
# ─────────────────────────────────────────────────────────────────────────────

[ ${#names[@]} -gt 0 ] || { echo "check.sh has no checks configured"; exit 1; }

failed=()
for i in "${!pids[@]}"; do
  if wait "${pids[$i]}"; then
    echo "ok    ${names[$i]}"
  else
    echo "FAIL  ${names[$i]}"
    sed 's/^/      /' "$logs/$i"
    failed+=("${names[$i]}")
  fi
done

if [ ${#failed[@]} -gt 0 ]; then
  echo "Failed: ${failed[*]}"
  exit 1
fi
echo "All checks passed"
