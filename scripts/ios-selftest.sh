#!/usr/bin/env bash
# Runs the adapter contract suites on a connected iPhone and prints the result.
# Builds the app in selftest mode (it replaces the installed app; run scripts/ios-install.sh afterwards to put the
# normal build back; app data is kept), launches it, waits for the result file the app writes, copies it off the
# device with devicectl, and exits non-zero if any test failed or nothing arrived.
#   OSTREL_TEAM_ID, OSTREL_DEVICE   as for scripts/ios-install.sh
set -euo pipefail
: "${OSTREL_TEAM_ID:?set OSTREL_TEAM_ID}"
: "${OSTREL_DEVICE:?set OSTREL_DEVICE}"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode-26.5.0.app/Contents/Developer}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUNDLE_ID="$(grep -oE "appId: '[^']+'" "$ROOT/apps/mobile/capacitor.config.ts" | cut -d"'" -f2)"
OUT="$(mktemp -d)/result.json"
STARTED_MS="$(node -e "console.log(Date.now())")"

OSTREL_WEB_MODE=selftest bash "$ROOT/scripts/ios-install.sh"

echo "waiting for the result file (up to 120 s)..."
for _ in $(seq 1 40); do
  if xcrun devicectl device copy from --device "$OSTREL_DEVICE" --domain-type appDataContainer --domain-identifier "$BUNDLE_ID" \
       --source "Library/Application Support/ostrel/selftest/result.json" --destination "$OUT" >/dev/null 2>&1; then
    # an older run's file can still be on the phone while the new app starts: only a result finished after we began counts
    if ! node -e '
      const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      process.exit(Date.parse(r.finishedAt) >= Number(process.argv[2]) ? 0 : 1);
    ' "$OUT" "$STARTED_MS"; then sleep 3; continue; fi
    node -e '
      const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const s = r.summary;
      console.log(`${s.passed} of ${s.total} passed, ${s.failed} failed (finished ${r.finishedAt})`);
      for (const f of s.failures) console.log("  FAIL " + f);
      process.exit(s.failed === 0 ? 0 : 1);
    ' "$OUT"
    exit $?
  fi
  sleep 3
done
echo "no result file arrived: open the app on the phone and read the screen" >&2
exit 2
