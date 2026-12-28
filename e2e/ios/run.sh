#!/bin/bash
# Run only against the named, already-booted iPhone Simulator.
set -euo pipefail

cd "$(dirname "$0")"
base=${ORBIT_BASE_URL:-http://127.0.0.1:3030/}
udid=${ORBIT_SIM_UDID:-}
mode=
only=
case "${1:-}" in
  --guest-fixture|--fixture|--moderation) mode=$1; shift ;;
esac
if [[ $# -gt 0 ]]; then
  if [[ $# -ne 2 || "$1" != --case ]]; then
    echo "Usage: $0 [--guest-fixture | --fixture | --moderation] [--case NAME]" >&2
    exit 2
  fi
  case "$mode" in
    --guest-fixture) allowed=(orbit-1 orbit-motion search editor) ;;
    --fixture) allowed=(creator discussion notices) ;;
    --moderation) allowed=(moderation) ;;
    *) allowed=(orbit-1 orbit-motion search) ;;
  esac
  for name in "${allowed[@]}"; do
    if [[ "$2" == "$name" ]]; then only=$name; break; fi
  done
  if [[ -z "$only" ]]; then
    echo "Invalid case '$2' for ${mode:-hosted guests}. Choose one of ${allowed[*]}." >&2
    exit 2
  fi
fi
if [[ ! "$udid" =~ ^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$ ]]; then
  echo "Supply ORBIT_SIM_UDID with a booted test iPhone simulator UDID." >&2
  exit 2
fi
if [[ -z "$mode" && ! "$base" =~ ^https?://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ ]]; then
  echo "Use an HTTP(S) origin without a path, credentials, query or fragment for ORBIT_BASE_URL." >&2
  exit 2
fi
if ! xcrun simctl list devices booted | grep -Ei "^[[:space:]]+iPhone .*\\($udid\\) \\(Booted\\)" >/dev/null; then
  echo "ORBIT_SIM_UDID must identify a booted iPhone simulator." >&2
  exit 2
fi

# Keep Xcode-generated workspace data, logs and screenshots outside the source tree.
work=$(mktemp -d "${TMPDIR:-/tmp}/orbit-safari.XXXXXXXX")
echo "Results will be in $work"
cp -R SafariTests.swift SafariTests.xcodeproj "$work/"
run_case() {
  local result=$1 test=$2 url=$3
  if [[ -n "$only" && "$result" != "$only" ]]; then return 0; fi
  # Opening Safari from inside XCTest can wait indefinitely for launch on newer runtimes.
  xcrun simctl openurl "$udid" "$url"
  xcrun xcodebuild test -project "$work/SafariTests.xcodeproj" -scheme SafariTests \
    -destination "platform=iOS Simulator,id=$udid" \
    -parallel-testing-enabled NO -maximum-concurrent-test-simulator-destinations 1 \
    -derivedDataPath "$work/build" -resultBundlePath "$work/$result.xcresult" \
    "-only-testing:SafariTests/SafariTests/$test"
}
if [[ -n "$mode" ]]; then
  node fixture.mjs "$work" "$mode" &
  server=$!
  trap 'kill "$server" 2>/dev/null || true' EXIT
  until [[ -s "$work/origin" ]]; do
    kill -0 "$server" 2>/dev/null || { echo "Fixture build failed." >&2; exit 1; }
    sleep 1
  done
  base=$(cat "$work/origin")
fi
if [[ "$mode" == --moderation ]]; then
  run_case moderation testModeration "$base/fixture"
  if [[ -e "$work/decision-attempted" ]]; then
    echo "The moderation test attempted to submit a decision." >&2
    exit 1
  fi
elif [[ "$mode" == --fixture ]]; then
  run_case creator testCreator "$base/fixture"
  run_case discussion testProfileComment "$base/fixture"
  run_case notices testActivityNotices "$base/fixture"
  if [[ -e "$work/message-attempted" ]]; then
    echo "The read-only fixture attempted to send a comment or private message." >&2
    exit 1
  fi
else
  run_case orbit-1 testGallery "${base%/}/?post=orbit-1"
  run_case orbit-motion testVideo "${base%/}/?post=orbit-motion"
  run_case search testExplore "${base%/}/explore/"
  if [[ "$mode" == --guest-fixture ]]; then
    run_case editor testGuestOrbit "$base/orbits/"
  fi
fi
