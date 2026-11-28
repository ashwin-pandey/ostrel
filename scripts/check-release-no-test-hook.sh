#!/usr/bin/env bash
# Fails if a Release build of the app carries any trace of the DEBUG-only network test hook (amendments F):
# the FixtureOverride symbol, its launch argument, or the Info.plist keys that let a debug build reach the
# fixture server over plain http.
#   scripts/check-release-no-test-hook.sh [path/to/App.app]
# With no argument it builds a Release app for the iOS Simulator (no signing) and checks that.
set -euo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode-26.5.0.app/Contents/Developer}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

APP="${1:-}"
if [ -z "$APP" ]; then
  OUT="$(mktemp -d)"
  xcodebuild -project "$ROOT/apps/mobile/ios/App/App.xcodeproj" -scheme App -configuration Release \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath "$OUT" CODE_SIGNING_ALLOWED=NO build >"$OUT/build.log" 2>&1 \
    || { echo "Release build failed; see $OUT/build.log" >&2; exit 2; }
  APP="$OUT/Build/Products/Release-iphonesimulator/App.app"
fi
[ -d "$APP" ] || { echo "no app bundle at $APP" >&2; exit 2; }

fail=0
while IFS= read -r -d '' file; do
  if file "$file" | grep -q "Mach-O"; then
    # Count instead of `grep -q`: with pipefail an early-exiting grep would make `strings` fail and hide the match.
    for needle in "FixtureOverride" "ostrel-fixture"; do
      if [ "$(strings -a "$file" | grep -c -- "$needle")" -gt 0 ]; then
        echo "FOUND '$needle' in $file" >&2
        fail=1
      fi
    done
  fi
done < <(find "$APP" -type f -print0)

for key in NSAllowsArbitraryLoads NSAllowsLocalNetworking NSLocalNetworkUsageDescription; do
  if [ "$(plutil -p "$APP/Info.plist" | grep -c "$key")" -gt 0 ]; then
    echo "FOUND Info.plist key $key in $APP" >&2
    fail=1
  fi
done

if [ "$fail" -eq 0 ]; then echo "ok: no test hook in $APP"; fi
exit "$fail"
