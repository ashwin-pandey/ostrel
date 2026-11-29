#!/usr/bin/env bash
# Verifies the plugin's encrypted export against the real SQLCipher (macOS slice of the xcframework that the app build downloads).
#   scripts/db-export-check/check.sh [path/to/SQLCipher.xcframework]
# With no argument it looks under $OSTREL_DERIVED_DATA (default $TMPDIR/ostrel-derived-data), where scripts/ios-install.sh builds.
set -euo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode-26.5.0.app/Contents/Developer}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
XCF="${1:-}"
if [ -z "$XCF" ]; then
  DERIVED="${OSTREL_DERIVED_DATA:-${TMPDIR:-/tmp}/ostrel-derived-data}"
  XCF="$(find "$DERIVED/SourcePackages/artifacts" -maxdepth 4 -name SQLCipher.xcframework 2>/dev/null | head -1)"
fi
[ -d "${XCF:-}" ] || { echo "SQLCipher.xcframework not found: build the app once, or pass its path" >&2; exit 2; }
FW="$XCF/macos-arm64_x86_64"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
swiftc -F "$FW" -framework SQLCipher -Xlinker -rpath -Xlinker "$FW" "$HERE/check.swift" -o "$WORK/check"
"$WORK/check" "$WORK"
