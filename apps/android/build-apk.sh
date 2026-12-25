#!/usr/bin/env bash
# Build Kanalisto debug APK without Gradle: aapt2 + javac + d8 + zipalign + apksigner.
# Requires: JDK 17 (JAVA_HOME) and Android SDK platform 34 + build-tools 34 (ANDROID_HOME).
set -euo pipefail
cd "$(dirname "$0")"
: "${JAVA_HOME:?set JAVA_HOME to a JDK 17}"
: "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
export PATH="$JAVA_HOME/bin:$PATH"
BT=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
ANDROID_JAR=$(ls "$ANDROID_HOME"/platforms/*/android.jar | sort -V | tail -1)
node ../../backend/scripts/generate-icons.js >/dev/null || true
OUT=build
rm -rf "$OUT"; mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"

"$BT/aapt2" compile --dir res -o "$OUT/res.zip"
"$BT/aapt2" link -o "$OUT/unsigned.apk" -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml --java "$OUT/gen" "$OUT/res.zip"

find src "$OUT/gen" -name '*.java' > "$OUT/sources.txt"
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 11 -target 11 -classpath "$ANDROID_JAR" \
  -d "$OUT/classes" @"$OUT/sources.txt"

"$BT/d8" --lib "$ANDROID_JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
cd "$OUT/dex" && zip -q ../unsigned.apk classes.dex && cd ../..

if [ ! -f debug.keystore ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore debug.keystore -storepass android \
    -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Kanalisto,C=FI" >/dev/null 2>&1
fi
"$BT/zipalign" -f 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
"$BT/apksigner" sign --ks debug.keystore --ks-pass pass:android \
  --out ../kanalisto-debug.apk "$OUT/aligned.apk"
"$BT/apksigner" verify --verbose ../kanalisto-debug.apk | head -3
ls -lh ../kanalisto-debug.apk
