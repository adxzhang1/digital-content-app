#!/bin/bash
# Run only against the named, already-booted iPhone Simulator.
set -euo pipefail

cd "$(dirname "$0")"
base=${ORBIT_BASE_URL:-http://127.0.0.1:3030/}
udid=${ORBIT_SIM_UDID:-}
if [[ ! "$udid" =~ ^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$ ]]; then
  echo "Supply ORBIT_SIM_UDID with a booted test iPhone simulator UDID." >&2
  exit 2
fi
if [[ ! "$base" =~ ^https?://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ ]]; then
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
cd "$work"
run_case() {
  local post=$1 test=$2
  # Opening Safari from inside XCTest can wait indefinitely for launch on newer runtimes.
  xcrun simctl openurl "$udid" "${base%/}/?post=$post"
  xcrun xcodebuild test -project SafariTests.xcodeproj -scheme SafariTests \
    -destination "platform=iOS Simulator,id=$udid" \
    -parallel-testing-enabled NO -maximum-concurrent-test-simulator-destinations 1 \
    -derivedDataPath "$work/build" -resultBundlePath "$work/$post.xcresult" \
    "-only-testing:SafariTests/SafariTests/$test"
}
run_case orbit-1 testGallery
run_case orbit-motion testVideo
