#!/usr/bin/env bash
# Stub test: installer picks highest semver from any .ipk filename in
# Downloads (chat attachments rename com.kanalisto.app_X.Y.Z_all.ipk to
# e.g. "Kanalisto LG v0.4.1.ipk"), canonical name wins ties, and the
# no-versioned-file error lists what was found. ssh/curl/sleep stubbed.
set -euo pipefail
SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/install-kanalisto-tv.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/home/.ssh" "$TMP/bin" "$TMP/downloads"
touch "$TMP/home/.ssh/lgtvdev_rsa"
printf '#!/bin/sh\ncat >/dev/null 2>&1 || true\nexit 0\n' > "$TMP/bin/ssh"
for stub in curl sleep; do
  printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/$stub"
done
chmod +x "$TMP/bin/ssh" "$TMP/bin/curl" "$TMP/bin/sleep"

run() {
  HOME="$TMP/home" DOWNLOADS_DIR="$TMP/downloads" PATH="$TMP/bin:$PATH" \
    bash "$SCRIPT" 2>&1
}
assert_installing() {
  case "$1" in
    *"Installing: $TMP/downloads/$2"*) echo "ok: $2" ;;
    *) echo "FAIL: expected Installing $2, got:"; echo "$1"; exit 1 ;;
  esac
}

# Renamed higher version beats older canonical + older renamed.
touch "$TMP/downloads/com.kanalisto.app_0.2.0_all.ipk" \
      "$TMP/downloads/Kanalisto LG v0.3.0.ipk" \
      "$TMP/downloads/Kanalisto LG v0.4.1.ipk" \
      "$TMP/downloads/Kanalisto LG app.ipk"
assert_installing "$(run)" "Kanalisto LG v0.4.1.ipk"

# Version compare is numeric, not lexical: 0.10.0 > 0.4.1.
touch "$TMP/downloads/Kanalisto LG v0.10.0.ipk"
assert_installing "$(run)" "Kanalisto LG v0.10.0.ipk"

# Canonical name wins a version tie.
rm "$TMP/downloads/Kanalisto LG v0.10.0.ipk"
touch "$TMP/downloads/com.kanalisto.app_0.4.1_all.ipk"
assert_installing "$(run)" "com.kanalisto.app_0.4.1_all.ipk"

# No versioned .ipk: clear error listing found files, non-zero exit.
rm "$TMP"/downloads/*0.*.ipk
if out=$(run); then echo "FAIL: expected failure, got: $out"; exit 1; fi
case "$out" in
  *"No versioned Kanalisto .ipk"*"Kanalisto LG app.ipk"*)
    echo "ok: error lists unversioned files" ;;
  *) echo "FAIL: unclear error:"; echo "$out"; exit 1 ;;
esac

echo "installer-selection: all pass"
