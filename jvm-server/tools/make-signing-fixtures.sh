#!/usr/bin/env bash
# Regenerates the signing fixtures for the APK inspector tests with the JDK's keytool and jarsigner (test keys only,
# generated here and thrown away; only the certificates' hashes are kept). Needs JAVA_HOME to be a JDK.
set -euo pipefail
: "${JAVA_HOME:?set JAVA_HOME to a JDK}"
OUT="$(cd "$(dirname "$0")/.." && pwd)/overlay/server/src/test/resources/signing"
mkdir -p "$OUT"; rm -f "$OUT"/*
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
cd "$WORK"
KT="$JAVA_HOME/bin/keytool"; JS="$JAVA_HOME/bin/jarsigner"
for k in a b; do
  "$KT" -genkeypair -alias $k -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=test $k" -keystore ks.p12 -storetype PKCS12 -storepass testpass -keypass testpass >/dev/null 2>&1
  "$KT" -exportcert -alias $k -keystore ks.p12 -storepass testpass -file $k.der >/dev/null 2>&1
  shasum -a 256 $k.der | cut -d' ' -f1 > "$OUT/signer-$k.sha256"
done
"$KT" -genkeypair -alias e -keyalg EC -groupname secp256r1 -validity 3650 -dname "CN=test e" -keystore ks.p12 -storetype PKCS12 -storepass testpass -keypass testpass >/dev/null 2>&1
"$KT" -exportcert -alias e -keystore ks.p12 -storepass testpass -file e.der >/dev/null 2>&1
shasum -a 256 e.der | cut -d' ' -f1 > "$OUT/signer-e.sha256"
"$KT" -genkeypair -alias w1024 -keyalg RSA -keysize 1024 -validity 3650 -dname "CN=weak test" -keystore "$OUT/weak-keys.p12" -storetype PKCS12 -storepass testpass -keypass testpass >/dev/null 2>&1 # a deliberately weak key: the verifier must refuse it
cp ks.p12 "$OUT/test-keys.p12" # throw-away test keys (password: testpass), used to sign test archives
mkdir -p content/dir
printf 'first entry\n' > content/a.txt
head -c 3000 /dev/urandom > content/dir/b.bin
printf 'not really dex\n' > content/classes.dex
python3 -I - <<'PY'
import zipfile
def make(path, entries):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in entries: z.writestr(name, data)
make("plain.apk", [(n, open("content/" + n, "rb").read()) for n in ("a.txt", "dir/b.bin", "classes.dex")])
PY
cp plain.apk signed.apk
"$JS" -keystore ks.p12 -storetype PKCS12 -storepass testpass -sigalg SHA256withRSA -digestalg SHA-256 signed.apk a >/dev/null
cp signed.apk two-signers.apk
"$JS" -keystore ks.p12 -storetype PKCS12 -storepass testpass -sigalg SHA256withRSA -digestalg SHA-256 two-signers.apk b >/dev/null
python3 -I - <<'PY'
import zipfile
def rewrite(src, dst, change=None, extra=None):
    with zipfile.ZipFile(src) as zi, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zo:
        for item in zi.infolist():
            data = zi.read(item.filename)
            if change and item.filename == change[0]: data = change[1]
            zo.writestr(item, data)
        if extra: zo.writestr(extra[0], extra[1])
rewrite("signed.apk", "tampered.apk", change=("a.txt", b"first entry, changed\n"))
rewrite("signed.apk", "extra-entry.apk", extra=("evil.dex", b"unsigned code\n"))
PY
cp signed.apk plain.apk tampered.apk two-signers.apk extra-entry.apk "$OUT"/
printf 'this is not a zip file\n' > "$OUT/not-a-zip.apk"
ls -l "$OUT"
