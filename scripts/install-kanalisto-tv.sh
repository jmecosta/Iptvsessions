#!/data/data/com.termux/files/usr/bin/bash
# Kanalisto LG TV installer for Termux.
# Usage: bash install-kanalisto-tv.sh [path-to.ipk]
#
# Default: installs the HIGHEST VERSION among Downloads/*.ipk, extracting
# the X.Y.Z version from any filename — canonical
# com.kanalisto.app_X.Y.Z_all.ipk or renamed downloads such as
# "Kanalisto LG v0.4.1.ipk" (chat attachments rename files). Canonical
# names win version ties; a higher renamed build beats an older canonical
# one. Never selected by modification time, which proved unreliable.
# Explicit path arg overrides. DOWNLOADS_DIR overrides the scan folder.
set -euo pipefail
TV_IP="${TV_IP:-192.168.0.33}"
DOWNLOADS_DIR="${DOWNLOADS_DIR:-$HOME/storage/downloads}"
KEY="$HOME/.ssh/lgtvdev_rsa"
SSH_OPTS="-T -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa -i $KEY -p 9922"

if [ $# -ge 1 ]; then
  IPK="$1"
  [ -f "$IPK" ] || { echo "No such .ipk: $IPK"; exit 1; }
else
  shopt -s nullglob
  candidates=("$DOWNLOADS_DIR"/*.ipk)
  IPK="" best_version="" best_canonical=-1
  for candidate in "${candidates[@]}"; do
    base=$(basename "$candidate")
    version=$(printf '%s' "$base" | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | sort -V | tail -1 || true)
    [ -n "$version" ] || continue
    canonical=0
    case "$base" in com.kanalisto.app_*_all.ipk) canonical=1 ;; esac
    if [ -z "$IPK" ]; then
      IPK="$candidate" best_version="$version" best_canonical="$canonical"
      continue
    fi
    highest=$(printf '%s\n%s\n' "$best_version" "$version" | sort -V | tail -1)
    if { [ "$version" != "$best_version" ] && [ "$highest" = "$version" ]; } ||
       { [ "$version" = "$best_version" ] && [ "$canonical" -gt "$best_canonical" ]; }; then
      IPK="$candidate" best_version="$version" best_canonical="$canonical"
    fi
  done
  if [ -z "$IPK" ]; then
    echo "No versioned Kanalisto .ipk found in $DOWNLOADS_DIR — download the latest build first (filename must contain a version like 0.4.1)."
    if [ "${#candidates[@]}" -gt 0 ]; then
      echo "Found .ipk files without a version:"
      printf '  %s\n' "${candidates[@]}"
    else
      echo "No .ipk files found there at all."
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
