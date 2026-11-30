#!/usr/bin/env bash
# Builds the Ostrel iOS app, signs it with your own Apple team, installs it on a connected iPhone and launches it.
#   OSTREL_TEAM_ID   your Apple development team id (Xcode > Settings > Accounts; never committed)
#   OSTREL_DEVICE    the iPhone's UDID, name or CoreDevice id (xcrun devicectl list devices)
#   OSTREL_WEB_MODE  production (default) or selftest
#   DEVELOPER_DIR    defaults to /Applications/Xcode-26.5.0.app/Contents/Developer
# The phone must be unlocked, trusted, and in Developer Mode. Nothing here stores or needs an Apple password.
set -euo pipefail

: "${OSTREL_TEAM_ID:?set OSTREL_TEAM_ID to your Apple team id}"
: "${OSTREL_DEVICE:?set OSTREL_DEVICE to your iPhone UDID or name}"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode-26.5.0.app/Contents/Developer}"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/usr/bin/true

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
DERIVED="${OSTREL_DERIVED_DATA:-${TMPDIR:-/tmp}/ostrel-derived-data}"
WEB_MODE="${OSTREL_WEB_MODE:-production}"   # "selftest" builds the on-device contract-suite runner instead of the app
BUNDLE_ID="$(node -e "import('$MOBILE/capacitor.config.ts').then(m => console.log(m.default.appId))" 2>/dev/null || true)"
[ -n "$BUNDLE_ID" ] || BUNDLE_ID="$(grep -oE "appId: '[^']+'" "$MOBILE/capacitor.config.ts" | cut -d"'" -f2)"

# One version for the project: the root package.json; the build number is the commit count.
APP_VERSION="$(node -p "require('$ROOT/package.json').version")"
APP_BUILD="$(git -C "$ROOT" rev-list --count HEAD 2>/dev/null || echo 1)"
# The web bundle shows the same build number and the native configuration (Debug), so About matches the installed build.
# A build without the Java runtime still compiles and starts, but every Android source then fails ("built without the JVM runtime").
# So the four JVM build settings are required for a normal install; OSTREL_NO_JVM=1 is the explicit opt-out (the self-test build
# never needs them).
[ "$WEB_MODE" = "selftest" ] && OSTREL_NO_JVM=1
if [ "${OSTREL_NO_JVM:-}" != "1" ]; then
  for v in OSTREL_JVM_RUNTIME_FRAMEWORK OSTREL_JVM_JNI_INCLUDE OSTREL_JVM_SERVER_JAR OSTREL_JVM_LOGGING_SHIM_JAR; do
    [ -n "${!v:-}" ] && [ -e "${!v}" ] || { echo "refusing to install: $v is not set or does not exist (it would break Android extensions). Set it, or OSTREL_NO_JVM=1 to build without them on purpose." >&2; exit 1; }
  done
fi
echo "1/5 web build ($WEB_MODE)"; (cd "$MOBILE" && OSTREL_BUILD_NUMBER="$APP_BUILD" OSTREL_BUILD_TYPE=debug npx vite build --mode "$WEB_MODE" >/dev/null)
echo "2/5 copy web assets";     (cd "$MOBILE" && npx cap copy ios >/dev/null)
echo "3/5 vendored Swift pkg";  bash "$ROOT/scripts/ios-vendor-capacitor.sh" >/dev/null
echo "4/5 build and sign";      (cd "$MOBILE/ios/App" && xcodebuild -project App.xcodeproj -scheme App -configuration Debug \
                                  -destination "platform=iOS,id=$OSTREL_DEVICE" -derivedDataPath "$DERIVED" \
                                  DEVELOPMENT_TEAM="$OSTREL_TEAM_ID" MARKETING_VERSION="$APP_VERSION" CURRENT_PROJECT_VERSION="$APP_BUILD" -allowProvisioningUpdates build >"$DERIVED.log" 2>&1) \
                                  || { echo "build failed; see $DERIVED.log" >&2; grep -E "error:" "$DERIVED.log" | head -8 >&2; exit 1; }
APP_BUNDLE="$DERIVED/Build/Products/Debug-iphoneos/App.app"
if [ "${OSTREL_NO_JVM:-}" != "1" ]; then
  # The launcher shim compiles to an empty stub without the JNI headers; its message is then in the binary.
  if strings "$APP_BUNDLE/App" | grep -q "built without the JVM runtime"; then echo "refusing to install: the Java launcher was compiled as a stub (OSTREL_JVM_JNI_INCLUDE)" >&2; exit 1; fi
  for f in server.jar java-logging-shim.jar Frameworks/OpenJDKRuntime.framework/OpenJDKRuntime; do
    [ -e "$APP_BUNDLE/$f" ] || { echo "refusing to install: $f is missing from the built app" >&2; exit 1; }
  done
fi
echo "5/5 install and launch"
xcrun devicectl device install app --device "$OSTREL_DEVICE" "$DERIVED/Build/Products/Debug-iphoneos/App.app" >/dev/null
# OSTREL_LAUNCH_ARGS: extra launch arguments, for example "-ostrel-fixture host=ip:port" (DEBUG builds only act on it).
# shellcheck disable=SC2086
xcrun devicectl device process launch --device "$OSTREL_DEVICE" "$BUNDLE_ID" -- ${OSTREL_LAUNCH_ARGS:-}
echo "installed and launched $BUNDLE_ID"
