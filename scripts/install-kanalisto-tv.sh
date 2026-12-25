#!/data/data/com.termux/files/usr/bin/bash
# Kanalisto LG TV installer for Termux. Usage: bash install-kanalisto-tv.sh [path-to.ipk]
set -euo pipefail
TV_IP="${TV_IP:-192.168.0.33}"
KEY="$HOME/.ssh/lgtvdev_rsa"
SSH_OPTS="-T -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa -i $KEY -p 9922"
if [ $# -ge 1 ]; then
  IPK="$1"
  [ -f "$IPK" ] || { echo "No such .ipk: $IPK"; exit 1; }
else
  # Always newest .ipk in Downloads, so a fresh download wins over old files.
  IPK=$(ls -t "$HOME"/storage/downloads/*.ipk 2>/dev/null | head -1 || true)
  [ -n "${IPK:-}" ] && [ -f "$IPK" ] || { echo "No .ipk found in Downloads"; exit 1; }
fi
if [ ! -f "$KEY" ]; then
  echo "Downloading TV key (Key Server must be ON in Developer Mode)..."
  mkdir -p ~/.ssh
  curl -f "http://$TV_IP:9991/webos_rsa" -o "$KEY"
  chmod 600 "$KEY"
fi
echo "Installing $IPK to TV $TV_IP (passphrase = code on TV screen)"
cat "$IPK" | ssh $SSH_OPTS "prisoner@$TV_IP" "cat > /media/developer/temp/kanalisto.ipk"
ssh $SSH_OPTS "prisoner@$TV_IP" "/usr/bin/luna-send-pub -n 1 -f luna://com.webos.appInstallService/dev/install '{\"id\":\"com.kanalisto.app\",\"ipkUrl\":\"/media/developer/temp/kanalisto.ipk\",\"subscribe\":true}'"
ssh $SSH_OPTS "prisoner@$TV_IP" "/usr/bin/luna-send-pub -n 1 -f luna://com.webos.applicationManager/launch '{\"id\":\"com.kanalisto.app\"}'"
echo "Done. Kanalisto launched on TV."
