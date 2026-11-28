#!/usr/bin/env bash
# Vendors Capacitor's iOS Swift package so Xcode builds never contact GitHub or ask for a keychain login.
# Anonymous clone of the public package at the version @capacitor/ios pins, checksum-verified release zips,
# then repoints ios/App/CapApp-SPM/Package.swift at the local copy. Safe to run again (and required after
# `cap sync`, which rewrites that file). Run from anywhere inside the repository.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
IOS="$MOBILE/ios"
VENDOR="$IOS/vendor/capacitor-swift-pm"
SPM_FILE="$IOS/App/CapApp-SPM/Package.swift"

[ -f "$SPM_FILE" ] || { echo "ios project missing: run 'pnpm --filter @ostrel/mobile exec cap add ios' first" >&2; exit 1; }

VERSION="$(node -p "require('$MOBILE/node_modules/@capacitor/ios/package.json').version")"
MARKER="$VENDOR/.vendored-version"

# Never let git consult the keychain or prompt for credentials.
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/usr/bin/true

if [ "$(cat "$MARKER" 2>/dev/null || true)" != "$VERSION" ]; then
  echo "vendoring capacitor-swift-pm $VERSION"
  rm -rf "$VENDOR"
  mkdir -p "$(dirname "$VENDOR")"
  git clone --quiet --depth 1 --branch "$VERSION" https://github.com/ionic-team/capacitor-swift-pm.git "$VENDOR"
  rm -rf "$VENDOR/.git"
  # name, url and checksum of every binary target, read from the package's own manifest at that tag
  TARGETS="$(node -e '
    const src = require("fs").readFileSync(process.argv[1], "utf8");
    const re = /\.binaryTarget\(\s*name:\s*"(\w+)",\s*url:\s*"([^"]+)",\s*checksum:\s*"([0-9a-f]+)"/g;
    for (const m of src.matchAll(re)) console.log(m[1] + " " + m[2] + " " + m[3]);
  ' "$VENDOR/Package.swift")"
  for NAME in Capacitor Cordova; do
    LINE="$(printf '%s\n' "$TARGETS" | awk -v n="$NAME" '$1 == n {print; exit}')"
    [ -n "$LINE" ] || { echo "no binary target named $NAME in the package manifest" >&2; rm -rf "$VENDOR"; exit 1; }
    URL="$(echo "$LINE" | cut -d' ' -f2)"
    SUM="$(echo "$LINE" | cut -d' ' -f3)"
    curl -fsSL -o "$VENDOR/$NAME.xcframework.zip" "$URL"
    GOT="$(shasum -a 256 "$VENDOR/$NAME.xcframework.zip" | cut -d' ' -f1)"
    [ "$GOT" = "$SUM" ] || { echo "checksum mismatch for $NAME: expected $SUM got $GOT" >&2; rm -rf "$VENDOR"; exit 1; }
    unzip -q -o "$VENDOR/$NAME.xcframework.zip" -d "$VENDOR"
    rm -f "$VENDOR/$NAME.xcframework.zip"
    [ -d "$VENDOR/$NAME.xcframework" ] || { echo "$NAME.xcframework is missing after unzip" >&2; rm -rf "$VENDOR"; exit 1; }
  done
  cat > "$VENDOR/Package.swift" <<SWIFT
// swift-tools-version:5.3
// Local copy of capacitor-swift-pm $VERSION (checksums verified by scripts/ios-vendor-capacitor.sh).
import PackageDescription

let package = Package(
    name: "capacitor-swift-pm",
    products: [
        .library(name: "Capacitor", targets: ["Capacitor"]),
        .library(name: "Cordova", targets: ["Cordova"])
    ],
    dependencies: [],
    targets: [
        .binaryTarget(name: "Capacitor", path: "Capacitor.xcframework"),
        .binaryTarget(name: "Cordova", path: "Cordova.xcframework")
    ]
)
SWIFT
  echo "$VERSION" > "$MARKER"
fi

# Point the app's package at the local copy (idempotent).
if grep -q 'github.com/ionic-team/capacitor-swift-pm' "$SPM_FILE"; then
  sed -i '' -E 's#\.package\(url: "https://github.com/ionic-team/capacitor-swift-pm\.git", exact: "[^"]+"\)#.package(path: "../../vendor/capacitor-swift-pm")#' "$SPM_FILE"
fi
grep -q '../../vendor/capacitor-swift-pm' "$SPM_FILE" || { echo "failed to repoint $SPM_FILE" >&2; exit 1; }
[ -d "$VENDOR/Capacitor.xcframework" ] && [ -d "$VENDOR/Cordova.xcframework" ] || { echo "vendored frameworks are incomplete" >&2; exit 1; }
echo "ok: CapApp-SPM uses the vendored capacitor-swift-pm $VERSION"
