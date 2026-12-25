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
# awaited (-n 50): real LG emits MANY progress responses (statusValue
# 35 ipk verifying, 36/37 parsing, 13 installing, 17 complete, 30 all
# complete, details.state/simpleStatus). -n 1/5/10 stopped mid-install
# on the real TV. STUB_INSTALL_FAIL=1 makes the TV report
# returnValue:false + errorText instead.
cat > "$TMP/bin/ssh" <<'STUB'
#!/bin/sh
echo "$@" >> "$SSH_LOG"
case "$*" in
  *applicationManager/listApps*)
    echo "{\"returnValue\":true,\"apps\":[{\"id\":\"com.other.app\",\"version\":\"1.0.0\"},{\"id\":\"com.kanalisto.app\",\"version\":\"${STUB_INSTALLED_VERSION:-0.10.0}\"}]}"
    ;;
  *dev/install*)
    if [ "${STUB_INSTALL_DISCONNECT:-}" = "1" ]; then
      echo '{"subscribed": true, "returnValue": true}'
      echo '{"id":"com.kanalisto.app","statusValue":13,"details":{"state":"installing : start"}}'
      echo 'Connection to TV closed by remote host.' >&2
      exit 255
    elif [ "${STUB_INSTALL_FAIL:-}" = "1" ]; then
      echo '{"subscribed": true, "returnValue": true}'
      echo '{"errorCode": -102, "returnValue": false, "errorText": "app is locked"}'
    else
      echo '{"subscribed": true, "returnValue": true}'
      for sv in 35 36 37 11 12 13 13 17 27 29 30; do
        case $sv in
          35) st="ipk verifying" ;; 36) st="ipk parsing" ;;
          37) st="ipk parsing complete" ;; 13) st="installing : start" ;;
          17) st="installed" ;; 30) st="installed" ;;
          *) st="installing" ;;
        esac
        echo "{\"id\":\"com.kanalisto.app\",\"statusValue\":$sv,\"details\":{\"progress\":100,\"simpleStatus\":\"install\",\"state\":\"$st\",\"ipkFile\":\"/media/developer/temp/kanalisto.ipk\"}}"
      done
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
cat > "$TMP/bin/timeout" <<'STUB'
#!/bin/sh
echo "timeout $1" >> "$SSH_LOG"
shift
exec "$@"
STUB
chmod +x "$TMP/bin/ssh" "$TMP/bin/curl" "$TMP/bin/sleep" "$TMP/bin/timeout"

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

# Install is awaited to completion (-n 50, not -n 1/5/10 which exit
# mid-progress and cancel the install), ssh warnings are suppressed,
# progress prints concisely (state lines, no full JSON), and launch
# follows a confirmed install.
: > "$SSH_LOG"
out=$(run)
case "$out" in
  *"TV: ipk verifying"*"TV: installed"*"TV reports Kanalisto v0.10.0 installed"*"Installed. Launching..."*"Done. Kanalisto launched"*)
    echo "ok: install awaited + launched" ;;
  *) echo "FAIL: install/launch flow:"; echo "$out"; exit 1 ;;
esac
case "$out" in
  *'"statusValue"'*|*'"details"'*)
    echo "FAIL: full JSON leaked into output:"; echo "$out"; exit 1 ;;
  *) echo "ok: concise progress, no full JSON" ;;
esac
grep -q "luna-send-pub -n 50 .*dev/install" "$SSH_LOG" \
  || { echo "FAIL: install not awaited with -n 50"; cat "$SSH_LOG"; exit 1; }
grep -q "LogLevel=ERROR" "$SSH_LOG" \
  || { echo "FAIL: ssh LogLevel=ERROR missing"; cat "$SSH_LOG"; exit 1; }
echo "ok: -n 50 install + LogLevel=ERROR"
grep -q "^timeout 90$" "$SSH_LOG" \
  || { echo "FAIL: install timeout is not 90s"; cat "$SSH_LOG"; exit 1; }
grep -q "applicationManager/listApps" "$SSH_LOG" \
  || { echo "FAIL: installed version not verified via listApps"; cat "$SSH_LOG"; exit 1; }
echo "ok: 90s timeout + listApps version verify"

# Installed then disconnected: SSH drops mid-subscription, but listApps
# shows the expected version -> success + launch, not a hang/failure.
: > "$SSH_LOG"
out=$(STUB_INSTALL_DISCONNECT=1 run)
case "$out" in
  *"TV disconnected during install, but v0.10.0 is installed"*"Done. Kanalisto launched"*)
    echo "ok: installed-then-disconnected is success" ;;
  *) echo "FAIL: disconnect flow:"; echo "$out"; exit 1 ;;
esac
grep -q "applicationManager/launch" "$SSH_LOG" \
  || { echo "FAIL: no launch after disconnect-success"; cat "$SSH_LOG"; exit 1; }

# Disconnect with only the old build present is still a loud failure.
: > "$SSH_LOG"
if out=$(STUB_INSTALL_DISCONNECT=1 STUB_INSTALLED_VERSION=0.9.0 run); then
  echo "FAIL: expected stale-version failure, got: $out"; exit 1
fi
case "$out" in
  *"TV still has v0.9.0, expected v0.10.0"*) echo "ok: stale version fails loudly" ;;
  *) echo "FAIL: unclear stale-version failure:"; echo "$out"; exit 1 ;;
esac

# TV-reported install failure fails loudly, non-zero, no launch attempt.
: > "$SSH_LOG"
if out=$(STUB_INSTALL_FAIL=1 STUB_INSTALLED_VERSION=0.9.0 run); then echo "FAIL: expected install failure, got: $out"; exit 1; fi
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
