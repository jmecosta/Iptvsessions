#!/data/data/com.termux/files/usr/bin/bash
# Kanalisto LG TV installer for Termux.
# Usage: bash install-kanalisto-tv.sh [path-to.ipk]
#
# Default: installs the HIGHEST VERSION in Downloads, selected by filename
# version sort (com.kanalisto.app_X.Y.Z_all.ipk, sort -V) — never by
# modification time, which proved unreliable. Every build increments the
# version + filename, so the highest version is always the latest build.
# Explicit path arg overrides.
set -euo pipefail
TV_IP="${TV_IP:-192.168.0.33}"
KEY="$HOME/.ssh/lgtvdev_rsa"
SSH_OPTS="-T -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa -i $KEY -p 9922"

if [ $# -ge 1 ]; then
  IPK="$1"
  [ -f "$IPK" ] || { echo "No such .ipk: $IPK"; exit 1; }
else
  IPK=$(ls "$HOME"/storage/downloads/com.kanalisto.app_*_all.ipk 2>/dev/null | sort -V | tail -1 || true)
  [ -n "${IPK:-}" ] && [ -f "$IPK" ] || {
    echo "No com.kanalisto.app_X.Y.Z_all.ipk found in Downloads — download the latest build first."
    exit 1
  }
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
