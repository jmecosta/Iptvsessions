# Kanalisto for LG webOS TV

Free developer build of the Kanalisto TV app: cloud-cached, bring-your-own-playlist
IPTV accelerator for LG TVs. No channels included, no shared accounts, no video
proxying — streams go provider → TV directly.

First screen is the tool: search (with timing), group chips, channel grid,
OK to play. Magic Remote pointer and D-pad both work; Back (keyCode 461) returns.

## What's inside

- `appinfo.json` — id `com.kanalisto.app`, type `web`, main `index.html`
- `index.html`, `css/style.css`, `js/app.js` — app (no dependencies, ES5-friendly)
- `js/sample-data.js` — 200 fake sample channels (Finland/Sports/Movies/News/Kids,
  `example.com` URLs — they do not play, by design)
- `icon.png` (80×80), `largeIcon.png` (130×130), `assets/splash.png` (1920×1080)
- Features: fast local search with ms timing, group filter, HTML5 video playback
  (webOS plays HLS `.m3u8` natively), M3U URL/paste import with credential
  stripping (username/password → `{username}`/`{password}` placeholders, password
  never stored), filtered .m3u generation with credentials injected only into the
  generated text, optional Kanalisto backend API base URL + catalogue sync
  (`GET /catalogues/sample/search?q=&group=&limit=`).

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
3. On your computer install Node.js, then the webOS CLI:
   ```bash
   npm install -g @webosose/ares-cli
   ```
   (LG's current CLI package name; older docs use `@webos-tools/cli`. If one fails,
   check https://webostv.developer.lge.com/develop/tools/cli-introduction)
4. In the TV's Developer Mode app, note the TV IP and turn on **Key Server**, then
   register the TV on your computer:
   ```bash
   ares-setup-device   # add device: name e.g. livingroom, IP from TV, port 9922, user prisoner
   ares-novacom --device livingroom --getkey   # enter the passphrase shown on TV
   ```
5. Package and install from this folder:
   ```bash
   cd webos
   ares-package .                 # creates com.kanalisto.app_0.1.0_all.ipk
   ares-install --device livingroom com.kanalisto.app_0.1.0_all.ipk
   ares-launch --device livingroom com.kanalisto.app
   ```
6. Kanalisto appears in the TV launcher. Import your own M3U URL in the app to
   test real playback.

No ares CLI available in the build environment where this was made, so no `.ipk`
is included — `kanalisto-webos.zip` (next to this folder) contains this exact app
folder; unzip and run `ares-package .` as above. Packaging is one command once
the free CLI is installed.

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

## Limitations (v0.1.0)

- Sample streams are fake and will show a stream error — import a real playlist.
- M3U URL fetch can fail if the provider blocks the TV user-agent or CORS;
  paste import and backend sync are fallbacks. A production build should fetch
  via the Kanalisto backend instead.
- Playback depends on webOS native codecs: HLS H.264/AAC works broadly;
  HEVC, AC3, DRM, and some Xtream variants vary by TV model/year.
- Catalogue is stored in localStorage (metadata + credential templates only);
  very large lists (30k+) should live in the backend cache, with the TV asking
  for search results — that is the Kanalisto architecture.
- No EPG, favourites sync, auth, or billing in this build.
- Dev-mode installs expire and are single-TV; store distribution needs review.

## Verify locally

```bash
node --check js/app.js && node --check js/sample-data.js
python3 -m json.tool appinfo.json
python3 -m http.server 8080   # then open http://localhost:8080 in a browser
```
