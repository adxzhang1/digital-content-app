#!/bin/bash
# Run only against the named, already-booted iPhone Simulator.
set -euo pipefail

cd "$(dirname "$0")"
base=${ORBIT_BASE_URL:-http://127.0.0.1:3030/}
udid=${ORBIT_SIM_UDID:-}
if [[ $# -gt 1 || ($# -eq 1 && $1 != --fixture) ]]; then
  echo "Usage: $0 [--fixture]" >&2
  exit 2
fi
if [[ ! "$udid" =~ ^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$ ]]; then
  echo "Supply ORBIT_SIM_UDID with a booted test iPhone simulator UDID." >&2
  exit 2
fi
if [[ ${1:-} != --fixture && ! "$base" =~ ^https?://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ ]]; then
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
  # Opening Safari from inside XCTest can wait indefinitely for launch on newer runtimes.
  xcrun simctl openurl "$udid" "$url"
  xcrun xcodebuild test -project "$work/SafariTests.xcodeproj" -scheme SafariTests \
    -destination "platform=iOS Simulator,id=$udid" \
    -parallel-testing-enabled NO -maximum-concurrent-test-simulator-destinations 1 \
    -derivedDataPath "$work/build" -resultBundlePath "$work/$result.xcresult" \
    "-only-testing:SafariTests/SafariTests/$test"
}
if [[ ${1:-} == --fixture ]]; then
  node fixture.mjs "$work" &
  server=$!
  trap 'kill "$server" 2>/dev/null || true' EXIT
  until [[ -s "$work/origin" ]]; do
    kill -0 "$server" 2>/dev/null || { echo "Fixture build failed." >&2; exit 1; }
    sleep 1
  done
  run_case creator testCreator "$(cat "$work/origin")/fixture"
else
  run_case orbit-1 testGallery "${base%/}/?post=orbit-1"
  run_case orbit-motion testVideo "${base%/}/?post=orbit-motion"
fi
