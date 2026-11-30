#!/usr/bin/env bash
# Builds the release file: an UNSIGNED Release .ipa without the Java runtime (the runtime is never shipped in a release),
# checks it, writes its checksum, and updates the "latest build" line in the README.
#   scripts/release-ios.sh            output goes to $OSTREL_RELEASE_DIR (default: .release/ in the repository, not committed)
# Nothing is signed (people sign it with their own Apple ID) and nothing is published: that is a separate, deliberate step.
set -euo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode-26.5.0.app/Contents/Developer}"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/usr/bin/true

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
OUT="${OSTREL_RELEASE_DIR:-$ROOT/.release}"
DERIVED="$OUT/derived"

[ -z "$(git -C "$ROOT" status --porcelain)" ] || { echo "refusing to release: the working tree has uncommitted changes" >&2; exit 1; }
# A release never carries the Java runtime or the extension server (third-party binaries, see the licence notes).
unset OSTREL_JVM_RUNTIME_FRAMEWORK OSTREL_JVM_SERVER_JAR OSTREL_JVM_LOGGING_SHIM_JAR OSTREL_JVM_JNI_INCLUDE

VERSION="$(node -p "require('$ROOT/package.json').version")"
BUILD="$(git -C "$ROOT" rev-list --count HEAD)"
IPA="$OUT/Ostrel-$VERSION-unsigned.ipa"
rm -rf "$OUT"; mkdir -p "$OUT"

echo "1/5 web build (release) $VERSION ($BUILD)"
(cd "$MOBILE" && OSTREL_BUILD_NUMBER="$BUILD" OSTREL_BUILD_TYPE=release npx vite build --mode production >/dev/null)
echo "2/5 copy web assets";    (cd "$MOBILE" && npx cap copy ios >/dev/null)
echo "3/5 vendored Swift pkg"; bash "$ROOT/scripts/ios-vendor-capacitor.sh" >/dev/null
echo "4/5 native Release build (unsigned)"
(cd "$MOBILE/ios/App" && xcodebuild -project App.xcodeproj -scheme App -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath "$DERIVED" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
  MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD" build >"$OUT/build.log" 2>&1) \
  || { echo "build failed; see $OUT/build.log" >&2; grep -E "error:" "$OUT/build.log" | head -8 >&2; exit 1; }
APP="$DERIVED/Build/Products/Release-iphoneos/App.app"

echo "5/5 checks, package, checksum"
bash "$ROOT/scripts/check-release-no-test-hook.sh" "$APP"
if [ -e "$APP/Frameworks/OpenJDKRuntime.framework" ] || [ -e "$APP/server.jar" ]; then echo "refusing: the Java runtime is in the release app" >&2; exit 1; fi
mkdir -p "$OUT/ipa/Payload" && cp -R "$APP" "$OUT/ipa/Payload/" && (cd "$OUT/ipa" && /usr/bin/zip -qry "$IPA" Payload)
(cd "$OUT" && shasum -a 256 "$(basename "$IPA")" > "$(basename "$IPA").sha256")
(cd "$ROOT" && pnpm --silent tsx scripts/update-readme-release.ts "$VERSION" "$BUILD")
echo "built $IPA"; cat "$IPA.sha256"
echo "README updated: review and commit it. Nothing was signed or published."
