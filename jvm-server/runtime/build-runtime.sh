#!/usr/bin/env bash
# Builds OpenJDKRuntime.framework (the on-device Java runtime) for iOS arm64 from OpenJDK source (J3.9, J0.4).
#
#   DEVELOPER_DIR=<Xcode>/Contents/Developer BOOT_JDK=<JDK 26 to 28 home> build-runtime.sh <empty work dir outside the repo>
#
# Inputs are pinned in runtime.lock; our own changes to the OpenJDK sources are in patches/ and published with the
# runtime (GPLv2 with the Classpath Exception). Nothing is downloaded that is not hash-checked, and no binary is
# committed: the output is the framework folder and manifest.txt (per-file sha256, then one hash of the whole).
# Needs macOS with a full Xcode, `brew install autoconf make`.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${1:?usage: build-runtime.sh <empty work dir>}"
: "${DEVELOPER_DIR:?set DEVELOPER_DIR to the Contents/Developer folder of Xcode}"
: "${BOOT_JDK:?set BOOT_JDK to a JDK 26 to 28 home}"
export DEVELOPER_DIR
[ -z "$(ls -A "$WORK" 2>/dev/null || true)" ] || { echo "work dir must be empty" >&2; exit 1; }
mkdir -p "$WORK"; WORK="$(cd "$WORK" && pwd)"

lock() { sed -n "s/^$1=//p" "$HERE/runtime.lock"; }
EPOCH="$(lock source_date_epoch)"
ISO="$(date -u -r "$EPOCH" +%Y-%m-%dT%H:%M:%SZ)"
STAMP="$(date -u -r "$EPOCH" +%Y%m%d%H%M.%S)"
MIN_IOS="$(lock ios_min_version)"
VERSION_OPT=ostrel1
SDK="$(xcrun --sdk iphoneos --show-sdk-path)"
GMAKE="$(command -v gmake || true)"; [ -n "$GMAKE" ] || { echo "install GNU make: brew install make" >&2; exit 1; }
command -v autoconf >/dev/null || { echo "install autoconf: brew install autoconf" >&2; exit 1; }
export PATH="$(dirname "$GMAKE"):$PATH"
export ZERO_AR_DATE=1 SOURCE_DATE_EPOCH="$EPOCH" TZ=UTC LC_ALL=C

fetch() { # url sha256 out
  curl -sSfL -o "$3" "$1"
  [ "$(shasum -a 256 "$3" | cut -d' ' -f1)" = "$2" ] || { echo "hash mismatch for $1" >&2; exit 1; }
}

echo "== 1. OpenJDK sources"
git init -q "$WORK/jdk"
git -C "$WORK/jdk" fetch -q --depth 1 "$(lock openjdk_mobile_url)" "$(lock openjdk_mobile_commit)"
git -C "$WORK/jdk" checkout -q FETCH_HEAD
git -C "$WORK/jdk" apply "$HERE"/patches/*.patch

echo "== 2. libffi for iOS arm64, from source"
fetch "$(lock libffi_url)" "$(lock libffi_sha256)" "$WORK/libffi.tar.gz"
mkdir "$WORK/libffi-src"; tar -xzf "$WORK/libffi.tar.gz" -C "$WORK/libffi-src" --strip-components=1
( cd "$WORK/libffi-src"
  ./configure --host=arm64-apple-darwin --build=aarch64-apple-darwin --prefix="$WORK/ffi" --disable-shared --enable-static \
    --disable-docs --disable-multi-os-directory \
    CC="$(xcrun --sdk iphoneos -f clang) -arch arm64 -isysroot $SDK -miphoneos-version-min=$MIN_IOS" CFLAGS="-O2 -fPIC" > "$WORK/libffi.log" 2>&1
  gmake -j"$(sysctl -n hw.ncpu)" >> "$WORK/libffi.log" 2>&1 && gmake install >> "$WORK/libffi.log" 2>&1 )

echo "== 3. CUPS headers (the desktop module will not configure without them; no CUPS code is built)"
fetch "$(lock cups_url)" "$(lock cups_sha256)" "$WORK/cups.tar.gz"
mkdir "$WORK/cups"; tar -xzf "$WORK/cups.tar.gz" -C "$WORK/cups" --strip-components=1

echo "== 4. native macOS JDK, used only as the build JDK and as the host of jmod and jlink"
# Apple's Metal shader tools no longer ship with Xcode; the desktop GUI pipeline of this build-only JDK needs them to
# exist, not to work, so stand-ins that write empty outputs are used. This JDK is never shipped.
mkdir -p "$WORK/stubs"
cat > "$WORK/stubs/metal" <<'STUB'
#!/bin/sh
case "$1" in --version) echo "metal stub 1.0"; exit 0;; esac
out=""; while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; fi; shift; done
[ -n "$out" ] && : > "$out"
exit 0
STUB
chmod +x "$WORK/stubs/metal"; cp "$WORK/stubs/metal" "$WORK/stubs/metallib"
( cd "$WORK/jdk"
  PATH="$WORK/stubs:$PATH" bash configure --with-boot-jdk="$BOOT_JDK" --with-source-date="$EPOCH" --with-version-opt=$VERSION_OPT \
    --with-vendor-name=Ostrel --with-native-debug-symbols=none --disable-warnings-as-errors --with-conf-name=macos-build-jdk > "$WORK/configure-mac.log" 2>&1
  PATH="$WORK/stubs:$PATH" gmake CONF=macos-build-jdk images > "$WORK/make-mac.log" 2>&1 )
MACJDK="$WORK/jdk/build/macos-build-jdk/images/jdk"

echo "== 5. OpenJDK for iOS: the Zero VM and the static libraries"
( cd "$WORK/jdk"
  bash configure --disable-warnings-as-errors --openjdk-target=aarch64-macos-ios --with-boot-jdk="$BOOT_JDK" \
    --with-build-jdk="$MACJDK" --with-libffi-include="$WORK/ffi/include" --with-libffi-lib="$WORK/ffi/lib" \
    --with-cups-include="$WORK/cups" --with-sysroot="$SDK" --enable-headless-only --with-source-date="$EPOCH" \
    --with-version-opt=$VERSION_OPT --with-vendor-name=Ostrel --with-native-debug-symbols=none --disable-fallback-linker \
    --with-extra-cflags="-miphoneos-version-min=$MIN_IOS" --with-extra-cxxflags="-miphoneos-version-min=$MIN_IOS" \
    --with-extra-ldflags="-miphoneos-version-min=$MIN_IOS" > "$WORK/configure-ios.log" 2>&1
  gmake CONF=ios-aarch64-zero-release static-libs-image > "$WORK/make-ios.log" 2>&1 )
IOS="$WORK/jdk/build/ios-aarch64-zero-release"
echo "== 6. the Java classes of the iOS target, and the modules image (jmod and jlink of the macOS build JDK)"
# The iOS target compiles different Java sources from the macOS one (for example no polling watch service), so the
# image is made from the iOS target's own classes. Native libraries are linked statically below, so they are not part of it.
MODULES="$(tr -d ' \n' < "$HERE/modules.txt")"
"$MACJDK/bin/jlink" --module-path "$WORK/jdk/build/macos-build-jdk/images/jmods" --add-modules "$MODULES" --no-header-files --no-man-pages --output "$WORK/closure" > /dev/null
CLOSURE="$("$WORK/closure/bin/java" --list-modules | sed 's/@.*//' | sort)"
TARGETS=""; for m in $CLOSURE; do TARGETS="$TARGETS $m-java"; done
( cd "$WORK/jdk" && gmake CONF=ios-aarch64-zero-release $TARGETS java.base-copy java.base-gendata > "$WORK/make-ios-classes.log" 2>&1 )
mkdir -p "$WORK/jmods"
for m in $CLOSURE; do
  # The build leaves bookkeeping files (_the.*: command lines, dependency lists with paths and times) beside the classes;
  # they are not part of the module and would make the image differ from one build to the next.
  mkdir -p "$WORK/modclasses/$m"; rsync -a --exclude '_the.*' "$IOS/jdk/modules/$m/" "$WORK/modclasses/$m/"
  "$MACJDK/bin/jmod" create --module-version 28-$VERSION_OPT --class-path "$WORK/modclasses/$m" --date "$ISO" --target-platform macos-aarch64 "$WORK/jmods/$m.jmod"
done
"$MACJDK/bin/jlink" --module-path "$WORK/jmods" --output "$WORK/image" --strip-debug --no-header-files --no-man-pages --compress zip-6 \
  --add-modules "$MODULES"

echo "== 7. the framework"
L="$IOS/images/static-libs/lib"
F="$WORK/OpenJDKRuntime.framework"
mkdir -p "$F/lib/lib/security"
xcrun --sdk iphoneos clang++ -dynamiclib -arch arm64 -isysroot "$SDK" -miphoneos-version-min="$MIN_IOS" \
  -install_name @rpath/OpenJDKRuntime.framework/OpenJDKRuntime -o "$F/OpenJDKRuntime" \
  -Wl,-force_load,"$L/zero/libjvm.a" -Wl,-force_load,"$L/libjava.a" -Wl,-force_load,"$L/libzip.a" -Wl,-force_load,"$L/libnet.a" \
  -Wl,-force_load,"$L/libnio.a" -Wl,-force_load,"$L/libjimage.a" -Wl,-force_load,"$L/libverify.a" "$WORK/ffi/lib/libffi.a" \
  -lz -lc++ -framework CoreFoundation -framework Foundation -framework SystemConfiguration -Wl,-reproducible
cp -R "$IOS/jdk/conf" "$F/lib/conf"; rm -rf "$F/lib/conf/bash-completion"
cp "$WORK/image/lib/modules" "$F/lib/lib/modules"
cp "$IOS/jdk/lib/tzdb.dat" "$F/lib/lib/tzdb.dat"
cp "$IOS/jdk/lib/security/cacerts" "$IOS/jdk/lib/security/public_suffix_list.dat" "$IOS/jdk/lib/security/blocked.certs" "$F/lib/lib/security/"
sed "s/@MIN_IOS@/$MIN_IOS/" "$HERE/Info.plist.in" > "$F/Info.plist"
mkdir -p "$F/legal"
for f in "$HERE"/licences/*.txt; do cp "$f" "$F/legal/$(basename "$f" | sed 's/\.txt$//').txt"; done
cp "$HERE/NOTICES.md" "$F/legal/NOTICES.md"
cp "$WORK/libffi-src/LICENSE" "$F/legal/LIBFFI_LICENSE.txt"

echo "== 8. manifest (fixed timestamps, per-file hashes, one hash of the whole)"
find "$F" -exec touch -h -t "$STAMP" {} +
( cd "$F" && find . -type f | LC_ALL=C sort | while read -r f; do printf '%s  %s\n' "$(shasum -a 256 "$f" | cut -d' ' -f1)" "$f"; done ) > "$WORK/manifest.txt"
TOTAL="$(shasum -a 256 "$WORK/manifest.txt" | cut -d' ' -f1)"
echo "framework: $F"
echo "manifest sha256: $TOTAL"
