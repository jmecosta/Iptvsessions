# Kanalisto for LG webOS TV

Free developer build of the Kanalisto TV app: cloud-cached, bring-your-own-playlist
IPTV accelerator for LG TVs. No channels included, no shared accounts, no video through
our servers — streams go provider → TV-local proxy → player.

First launch is the pair screen only: a big code, no typing on the TV, no
server URL to enter (backend baked in, `js/config.js`). Sign in on your phone,
enter the code, add your playlist there — the TV decrypts its login locally
and loads your channels. Demo channels are a secondary button. Magic Remote
pointer and D-pad both work; Back (keyCode 461) returns.

## What's inside

- `appinfo.json` — id `com.kanalisto.app`, type `web`, main `index.html`
- `index.html`, `css/style.css`, `js/app.js` — app (no dependencies, ES5-friendly)
- `js/config.js` — baked-in backend URL (single config module; users never type it)
- `js/crypto-relay.js` — TV keypair + decrypt one-time credential relay (WebCrypto)
- `js/sample-data.js` — 32 invented demo cards (playlist + YouTube/Twitch/
  Plex/Jellyfin/FAST/RSS/DLNA examples, one unique image per card,
  `example.com` URLs — they do not play, by design)
- `icon.png` (80×80), `largeIcon.png` (130×130), `assets/splash.png` (1920×1080)
- Features: phone-first onboarding (pair code → phone adds playlist →
  encrypted credential relay → catalogue auto-loads), fast local search with
  ms timing, group filter, HTML5 video playback (webOS plays HLS `.m3u8`
  natively), phone remote commands. No M3U import/typing on the TV; Settings
  has only demo/reset + a hidden advanced API override for development.

## Install free on your LG TV (Developer Mode)

You need: LG TV (webOS 4.0+ recommended), a free LG developer account, a computer
on the same network.

1. Create a free account at https://webostv.developer.lge.com and sign in on the TV
   with the same account.
2. On the TV, open **LG Content Store**, install the **Developer Mode** app, open it,
   sign in, turn **Dev Mode Status ON**, and restart the TV when asked.
   Note: dev-mode sessions expire (historically ~50 hours / limited renewals);
   reopen the Developer Mode app to extend. This is LG's free sideload route —
   apps installed this way are for your own TV, not distribution.
3. On your computer install Node.js, then the webOS CLI
   (`@webos-tools/cli`, verified working 2026-12-26):
   ```bash
   mkdir -p ~/workspace/tools/webos-cli && cd ~/workspace/tools/webos-cli
   npm init -y && npm install @webos-tools/cli
   ```
4. In the TV's Developer Mode app, note the TV IP and turn on **Key Server**, then
   register the TV on your computer:
   ```bash
   ares-setup-device   # add device: name e.g. livingroom, IP from TV, port 9922, user prisoner
   ares-novacom --device livingroom --getkey   # enter the passphrase shown on TV
   ```
5. Package app + JS service together (the TV service downloads/parses
   the playlist natively — packaging the app alone loses it). Use the
   repo script — it runs `ares-package` and verifies the `.ipk`:
   ```bash
   node backend/scripts/package-webos.js   # writes ../apps/com.kanalisto.app_<version>_all.ipk
   ares-install --device livingroom com.kanalisto.app_<version>_all.ipk
   ares-launch --device livingroom com.kanalisto.app
   ```
   **Never hand-rebuild an `.ipk`** (tar/ar by hand): 0.6.94/0.6.95 were
   rebuilt that way, inherited workspace permissions (dirs 770, files
   660), and the TV could not read the app — installer stuck, app never
   started. The script rejects any package that is not world-readable.
6. Kanalisto appears in the TV launcher. Open it: it shows a pairing code.
   On your phone, sign in to Kanalisto → Remote → enter the code → Add
   playlist. Channels appear on the TV automatically.

## LG Content Store submission (later, when selling)

Outline only — verify current terms at https://webostv.developer.lge.com:
1. Developer account + seller registration (business/tax details; app review).
2. Package release `.ipk` with `ares-package`, test on real webOS versions/models
   (LG provides remote test labs / emulator via webOS TV SDK).
3. Submit via LG Seller Lounge: app metadata, icons/screenshots, age rating,
   privacy policy URL, content/rights declaration.
4. Positioning matters: submit as a bring-your-own-playlist player with no content
   included. IPTV apps face extra scrutiny; expect questions about content sources,
   credential handling, and rights. Never market with provider/channel logos.
5. Review, fix feedback, publish; updates ship as new versioned `.ipk` uploads.

## Limitations (v0.5.2)

- Demo streams are fake and will show a stream error — add a real playlist
  from your phone.
- Onboarding needs WebCrypto (RSA-OAEP or ECDH) in the TV browser; if absent
  the app says so and never falls back to plaintext credentials. Unverified
  per webOS version/model yet.
- Playback depends on webOS native codecs: HLS H.264/AAC works broadly;
  HEVC, AC3, DRM, and some Xtream variants vary by TV model/year.
- Playlist download/parse/index runs in the packaged Node JS service
  (`../webos-service/com.kanalisto.app.service/`, Luna
  `com.kanalisto.app.service`): native fetch (no CORS), credentials +
  index stored TV-only (`/media/internal/kanalisto`); zero catalogue
  metadata syncs to the backend (encrypted snapshot/prefs only). Unverified on
  real LG hardware yet; if the service does not answer, the app falls
  back to in-browser fetch (provider CORS may block it).
- No EPG or billing in this build; account auth lives on the phone companion.
- Dev-mode installs expire and are single-TV; store distribution needs review.

## Verify locally

```bash
node --check js/app.js && node --check js/sample-data.js
python3 -m json.tool appinfo.json
python3 -m http.server 8080   # then open http://localhost:8080 in a browser
```
