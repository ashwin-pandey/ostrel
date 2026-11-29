#!/usr/bin/env bash
# Reproducible build of the iOS server jar (J3.1).
#   UPSTREAM_URL=<url> JAVA_HOME=<JDK 21> build/build.sh <empty work dir outside the repo> [--test]
# Fresh checkout of the pinned commit, our patch, our overlay files (new files only), then shadowJar with the
# iOS variant and a pinned revision. Prints the jar path and its sha256.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${1:?usage: build.sh <empty work dir> [--test]}"
: "${UPSTREAM_URL:?set UPSTREAM_URL to the upstream server repository}"
: "${JAVA_HOME:?set JAVA_HOME to a JDK 21}"
"$JAVA_HOME/bin/java" -version 2>&1 | grep -q 'version "21' || { echo "JDK 21 required" >&2; exit 1; }

COMMIT="$(sed -n 's/^commit=//p' "$HERE/upstream.lock")"
REVISION="$(sed -n 's/^revision=//p' "$HERE/upstream.lock")"
[ -z "$(ls -A "$WORK" 2>/dev/null || true)" ] || { echo "work dir must be empty" >&2; exit 1; }
mkdir -p "$WORK"
SRC="$WORK/src"

git clone --quiet "$UPSTREAM_URL" "$SRC"
git -C "$SRC" checkout --quiet "$COMMIT"
git -C "$SRC" apply --whitespace=nowarn "$HERE"/patches/*.patch
cp -R "$HERE/overlay/." "$SRC/"
mkdir -p "$SRC/server/src/main/java/ostrel/jvmserver"
cp -R "$HERE/zstd/src/main/java/ostrel/jvmserver/zstd" "$SRC/server/src/main/java/ostrel/jvmserver/"
cp -R "$HERE/calls/src/main/java/ostrel/jvmserver/calls" "$SRC/server/src/main/java/ostrel/jvmserver/"

cd "$SRC"
export ProductRevision="$REVISION"
# The project's formatter rewrites sources; if it ran between compiles the line numbers in the classes would differ.
# Formatting first, always, keeps the jar the same whether or not tests are run.
./gradlew formatKotlin --no-daemon -q
if [ "${2:-}" = "--test" ]; then ./gradlew :server:test -PiosRuntime=true --no-daemon -q; fi
./gradlew :server:shadowJar -PiosRuntime=true --no-daemon -q
JAR="$(ls server/build/MExtensionServer-*.jar)"
echo "$SRC/$JAR"
shasum -a 256 "$JAR"
