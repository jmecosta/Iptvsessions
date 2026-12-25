#!/data/data/com.termux/files/usr/bin/bash
# Kanalisto LG TV installer for Termux.
# Usage: bash install-kanalisto-tv.sh [path-to.ipk]
#
# Default: installs the HIGHEST VERSION found in Downloads, extracting
# the X.Y.Z version from any filename — canonical
# com.kanalisto.app_X.Y.Z_all.ipk, renamed downloads such as
# "Kanalisto LG v0.4.1.ipk", and extension-less "Kanalisto LG v0.4.1"
# (Muse chat downloads strip the .ipk extension, so Kanalisto* files
# are matched regardless of extension). Candidates must carry the ar
# archive magic ("!<arch>") every real .ipk starts with, so a stray
# screenshot or text file named like a build is never installed.
# Canonical names win version ties, then .ipk over extension-less; a
# higher renamed build beats an older canonical one. Never selected by
# modification time, which proved unreliable.
# Explicit path arg overrides. DOWNLOADS_DIR overrides the scan folder.
set -euo pipefail
TV_IP="${TV_IP:-192.168.0.33}"
DOWNLOADS_DIR="${DOWNLOADS_DIR:-$HOME/storage/downloads}"
KEY="$HOME/.ssh/lgtvdev_rsa"
SSH_OPTS="-T -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa -i $KEY -p 9922"

# A real .ipk is an ar archive: first 8 bytes are "!<arch>\n".
is_ipk() { [ -f "$1" ] && [ "$(head -c 7 "$1" 2>/dev/null)" = '!<arch>' ]; }

if [ $# -ge 1 ]; then
  IPK="$1"
  [ -f "$IPK" ] || { echo "No such .ipk: $IPK"; exit 1; }
  is_ipk "$IPK" || { echo "Not an .ipk (missing ar archive header): $IPK"; exit 1; }
else
  shopt -s nullglob
  # *.ipk plus Kanalisto* with any/no extension (Muse downloads strip
  # .ipk, leaving e.g. "Kanalisto LG v0.4.1"). Dedupe the overlap.
  declare -A seen=()
  candidates=()
  for candidate in "$DOWNLOADS_DIR"/*.ipk "$DOWNLOADS_DIR"/Kanalisto*; do
    [ -f "$candidate" ] || continue
    [ -n "${seen[$candidate]:-}" ] && continue
    seen[$candidate]=1
    candidates+=("$candidate")
  done
  IPK="" best_version="" best_rank=-1 rejected=()
  for candidate in "${candidates[@]}"; do
    base=$(basename "$candidate")
    version=$(printf '%s' "$base" | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | sort -V | tail -1 || true)
    if [ -z "$version" ]; then
      rejected+=("$candidate (no version in filename)")
      continue
    fi
    if ! is_ipk "$candidate"; then
      rejected+=("$candidate (not an .ipk archive)")
      continue
    fi
    # Tie-break rank: canonical name > .ipk extension > extension-less.
    rank=0
    case "$base" in
      com.kanalisto.app_*_all.ipk) rank=2 ;;
      *.ipk) rank=1 ;;
    esac
    if [ -z "$IPK" ]; then
      IPK="$candidate" best_version="$version" best_rank="$rank"
      continue
    fi
    highest=$(printf '%s\n%s\n' "$best_version" "$version" | sort -V | tail -1)
    if { [ "$version" != "$best_version" ] && [ "$highest" = "$version" ]; } ||
       { [ "$version" = "$best_version" ] && [ "$rank" -gt "$best_rank" ]; }; then
      IPK="$candidate" best_version="$version" best_rank="$rank"
    fi
  done
  if [ -z "$IPK" ]; then
    echo "No versioned Kanalisto .ipk found in $DOWNLOADS_DIR — download the latest build first (filename must contain a version like 0.4.1; a missing .ipk extension is fine)."
    if [ "${#rejected[@]}" -gt 0 ]; then
      echo "Skipped:"
      printf '  %s\n' "${rejected[@]}"
    else
      echo "No .ipk or Kanalisto* files found there at all."
    fi
    exit 1
  fi
fi
echo "Installing: $IPK"

if [ ! -f "$KEY" ]; then
  echo "Downloading TV key (Key Server must be ON in Developer Mode)..."
  mkdir -p ~/.ssh
  curl -f "http://$TV_IP:9991/webos_rsa" -o "$KEY"
  chmod 600 "$KEY"
fi

tv() { ssh $SSH_OPTS "prisoner@$TV_IP" "$1" </dev/null; }

echo "Closing Kanalisto on TV (update fails while it runs)..."
tv "/usr/bin/luna-send-pub -n 1 -f luna://com.webos.applicationManager/close '{\"id\":\"com.kanalisto.app\"}'" >/dev/null 2>&1 || true
sleep 1

echo "Copying to TV $TV_IP (passphrase = code on TV screen, if asked)"
cat "$IPK" | ssh $SSH_OPTS "prisoner@$TV_IP" "cat > /media/developer/temp/kanalisto.ipk"
tv "/usr/bin/luna-send-pub -n 1 -f luna://com.webos.appInstallService/dev/install '{\"id\":\"com.kanalisto.app\",\"ipkUrl\":\"/media/developer/temp/kanalisto.ipk\",\"subscribe\":true}'"
sleep 3
tv "/usr/bin/luna-send-pub -n 1 -f luna://com.webos.applicationManager/launch '{\"id\":\"com.kanalisto.app\"}'" \
  || { sleep 3; tv "/usr/bin/luna-send-pub -n 1 -f luna://com.webos.applicationManager/launch '{\"id\":\"com.kanalisto.app\"}'"; }
echo "Done. Kanalisto launched on TV."
