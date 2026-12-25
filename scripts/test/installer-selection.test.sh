#!/usr/bin/env bash
# Stub test: installer picks highest semver from any Kanalisto filename
# in Downloads (chat attachments rename com.kanalisto.app_X.Y.Z_all.ipk
# to e.g. "Kanalisto LG v0.4.1.ipk", and Muse downloads strip the
# extension entirely: "Kanalisto LG v0.4.1"). Candidates must carry the
# ar archive magic; canonical name wins ties, then .ipk over
# extension-less; the no-candidate error lists what was skipped.
# ssh/curl/sleep stubbed.
set -euo pipefail
SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/install-kanalisto-tv.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/home/.ssh" "$TMP/bin" "$TMP/downloads"
touch "$TMP/home/.ssh/lgtvdev_rsa"
# ssh stub: records args, simulates luna responses. Install must be
# awaited (-n 10): first response is only {"subscribed":true}, then
# progress, then {"status":"installed"}. STUB_INSTALL_FAIL=1 makes the
# TV report returnValue:false + errorText instead.
cat > "$TMP/bin/ssh" <<'STUB'
#!/bin/sh
echo "$@" >> "$SSH_LOG"
case "$*" in
  *dev/install*)
    if [ "${STUB_INSTALL_FAIL:-}" = "1" ]; then
      echo '{"subscribed": true, "returnValue": true}'
      echo '{"errorCode": -102, "returnValue": false, "errorText": "app is locked"}'
    else
      echo '{"subscribed": true, "returnValue": true}'
      echo '{"status": "installing", "returnValue": true}'
      echo '{"status": "installed", "returnValue": true}'
    fi
    ;;
  *applicationManager/launch*)
    echo '{"returnValue": true}'
    ;;
  *)
    cat >/dev/null 2>&1 || true
    ;;
esac
exit 0
STUB
for stub in curl sleep; do
  printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/$stub"
done
chmod +x "$TMP/bin/ssh" "$TMP/bin/curl" "$TMP/bin/sleep"

export SSH_LOG="$TMP/ssh.log"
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
# A real .ipk starts with the ar archive magic.
mk_ipk() { printf '!<arch>\ndebian-binary\n' > "$TMP/downloads/$1"; }

# Renamed higher version beats older canonical + older renamed.
mk_ipk "com.kanalisto.app_0.2.0_all.ipk"
mk_ipk "Kanalisto LG v0.3.0.ipk"
mk_ipk "Kanalisto LG v0.4.1.ipk"
mk_ipk "Kanalisto LG app.ipk"
assert_installing "$(run)" "Kanalisto LG v0.4.1.ipk"

# Extension-less Muse download with the highest version wins.
mk_ipk "Kanalisto LG v0.5.0"
assert_installing "$(run)" "Kanalisto LG v0.5.0"

# A non-archive Kanalisto* file is never picked, however high its
# filename version (e.g. a screenshot or note).
printf 'not an ipk\n' > "$TMP/downloads/Kanalisto LG v9.9.9"
assert_installing "$(run)" "Kanalisto LG v0.5.0"

# Version compare is numeric, not lexical: 0.10.0 > 0.5.0.
mk_ipk "Kanalisto LG v0.10.0"
assert_installing "$(run)" "Kanalisto LG v0.10.0"

# .ipk extension beats extension-less on a version tie.
mk_ipk "Kanalisto LG v0.10.0.ipk"
assert_installing "$(run)" "Kanalisto LG v0.10.0.ipk"

# Canonical name wins a version tie.
mk_ipk "com.kanalisto.app_0.10.0_all.ipk"
assert_installing "$(run)" "com.kanalisto.app_0.10.0_all.ipk"

# Install is awaited to completion (-n 10, not -n 1 which exits after
# the subscribed response and cancels the install), ssh warnings are
# suppressed, and launch follows a confirmed install.
: > "$SSH_LOG"
out=$(run)
case "$out" in
  *"Installed. Launching..."*"Done. Kanalisto launched"*) echo "ok: install awaited + launched" ;;
  *) echo "FAIL: install/launch flow:"; echo "$out"; exit 1 ;;
esac
grep -q "luna-send-pub -n 10 .*dev/install" "$SSH_LOG" \
  || { echo "FAIL: install not awaited with -n 10"; cat "$SSH_LOG"; exit 1; }
grep -q "LogLevel=ERROR" "$SSH_LOG" \
  || { echo "FAIL: ssh LogLevel=ERROR missing"; cat "$SSH_LOG"; exit 1; }
echo "ok: -n 10 install + LogLevel=ERROR"

# TV-reported install failure fails loudly, non-zero, no launch attempt.
: > "$SSH_LOG"
if out=$(STUB_INSTALL_FAIL=1 run); then echo "FAIL: expected install failure, got: $out"; exit 1; fi
case "$out" in
  *"app is locked"*"INSTALL FAILED"*) echo "ok: install failure is loud" ;;
  *) echo "FAIL: unclear install failure:"; echo "$out"; exit 1 ;;
esac
if grep -q "applicationManager/launch" "$SSH_LOG"; then
  echo "FAIL: launched despite failed install"; exit 1
fi
echo "ok: no launch after failed install"

# No usable candidate: clear error listing skipped files, non-zero exit.
rm "$TMP"/downloads/*0.*
if out=$(run); then echo "FAIL: expected failure, got: $out"; exit 1; fi
case "$out" in
  *"No versioned Kanalisto .ipk"*"Kanalisto LG app.ipk"*"no version"*)
    echo "ok: error lists skipped files" ;;
  *) echo "FAIL: unclear error:"; echo "$out"; exit 1 ;;
esac

echo "installer-selection: all pass"
