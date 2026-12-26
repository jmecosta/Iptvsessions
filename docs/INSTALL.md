# Installing Kanalisto

Kanalisto installs **from the website** — no app store, no fees. The phone/
desktop app is a PWA (`apps/pwa/`); Samsung/LG TVs get native apps via free
Developer Mode. Positioning unchanged: bring your own playlist, no channels
included, credentials never stored on the backend.

> Requirement: the PWA must be served over **HTTPS** (or `localhost`) for the
> install prompt and service worker. Plain HTTP on a LAN IP will not offer
> install in Chrome.

## First run (all platforms) — no typing on the TV, no server URL

1. Open the TV app: it shows a big pairing code. Nothing to type, no
   server/API address to enter — the backend URL
   (`https://kanalisto.onrender.com`) is baked into every app.
2. On your phone, open Kanalisto → **Remote** → sign in (email or
   Google/Facebook) → enter the TV code.
3. **Add playlist** on the phone: paste M3U URL, upload the file, or paste
   its text. The TV loads it automatically and shows your channels.

Owner TODO: the baked URL goes live with **one Render Blueprint deploy**
(`docs/DEPLOY-RENDER.md` — Render → New → Blueprint → connect the private
repo → Apply). That is the only step; users never type a URL. While the
free tier sleeps, apps show "Connecting… / Waking server…" and retry.

## Phone

### Android (Chrome/Edge)
1. Open the Kanalisto web app URL.
2. Tap **Install app** on the App tab — or browser menu (⋮) →
   **Install app / Add to Home screen**.
3. Kanalisto appears on the home screen and opens full-screen (standalone).

If no install button/prompt appears: the browser may need a moment, the app
may already be installed, or the page isn't HTTPS. The in-app card always
shows the manual menu route for your platform.

### iPhone / iPad (Safari only)
1. Open the web app URL in **Safari** (Chrome/Firefox on iOS cannot install).
2. **Share** button → **Add to Home Screen** → Add.
3. Opens full-screen from the home-screen icon. iOS has no automatic install
   prompt — this manual step is the only route.

## Desktop (Chrome/Edge)
Open the web app → **Install app** button in Kanalisto, or the install icon
in the address bar → **Install Kanalisto**. It gets its own window/taskbar
icon and works offline for the app shell (search/remote still need the
backend). Firefox/Safari on desktop: bookmark instead; no PWA install.

## Share / get it onto another device
In the PWA install card: **Share / copy link**. Send the link to your phone
or open it on the TV. (No QR code is generated in-app — zero-dependency
rule; use your phone camera/browser share sheet if you want a QR from the
copied link.)

## TV browser (LG webOS / Samsung Tizen) — honest limits
TV browsers **generally cannot install PWAs**: no `beforeinstallprompt`, no
home-screen web-app install, weaker codecs/remote-key handling, and browser
storage can be cleared by the TV. What works today:

- **LG:** open the web app URL in the TV browser → bookmark it (★) / add to
  home if offered. Good for testing TV Mode + phone pairing.
- **Samsung:** open the URL in the TV browser → bookmark it. Same limits.

For a real launcher app on the TV, use the native builds below. That's the
product; the TV-browser route is a test/demo path.

## Native TV apps (free Developer Mode)

### LG webOS
Full steps: `apps/webos/README.md`. Summary: free LG developer account →
Developer Mode app on TV (Dev Mode ON, restart) → on a computer
`npm install -g @webosose/ares-cli`, `ares-setup-device`,
`ares-novacom --getkey`, then package app + JS service together
(the service does native playlist download/parse on the TV):
`ares-package apps/webos apps/webos-service` → `ares-install …ipk` →
`ares-launch com.kanalisto.app`. Packaging `apps/webos` alone produces
an ipk without the service (browser-fetch fallback only).
Dev-mode installs expire and must be renewed; store distribution needs LG
review/seller registration later.

#### LG from your phone (Termux script, no computer)
`scripts/install-kanalisto-tv.sh` automates the wireless install: it
downloads the TV SSH key if missing, copies the `.ipk` to the TV over SSH,
installs it, and launches Kanalisto. Phone and TV must be on the same home
network; the TV needs Developer Mode ON.

One-time Termux setup (install Termux from F-Droid, not Play Store):
```bash
pkg update && pkg install curl openssh
termux-setup-storage
```
Download the latest Kanalisto `.ipk` to the phone's Downloads folder
(every build increments the version; chat attachments may rename the file
to e.g. `Kanalisto LG v0.4.1.ipk`, and Muse downloads strip the extension
entirely, leaving `Kanalisto LG v0.4.1` — both are fine, no renaming
needed), then fetch and run the installer:
```bash
curl -fO https://kanalisto.onrender.com/downloads/install-kanalisto-tv.sh
bash install-kanalisto-tv.sh
```
With no argument it installs the **highest version** among
`Downloads/*.ipk` and `Downloads/Kanalisto*` (any or no extension),
extracting the `X.Y.Z` version from the filename and verifying the file
really is an `.ipk` archive (canonical `com.kanalisto.app_X.Y.Z_all.ipk`
wins version ties, then `.ipk` over extension-less) — never by
modification time, which proved unreliable and kept reinstalling an old
build. If nothing usable is found, it lists the files it skipped and
stops. It closes Kanalisto on the TV first (updates fail while it runs),
installs (90s timeout; if the TV disconnects after installing, the
script verifies the installed version via the TV app list and treats
that as success), verifies the installed version, and relaunches. Pass a path to install a specific file instead:
`bash install-kanalisto-tv.sh ~/storage/downloads/com.kanalisto.app_0.4.1_all.ipk`.
Default TV address is `192.168.0.33`; override per run with
`TV_IP=192.168.1.50 bash install-kanalisto-tv.sh`.

Key Server note: before the first run (and whenever the key stops working),
open the Developer Mode app on the TV, turn **Key Server ON**, and leave
that screen open while the script downloads the key — it turns off when you
leave the app. When SSH asks for a passphrase, enter the code shown on the
TV Developer Mode screen. Later runs reuse the saved key in `~/.ssh/`.

### Samsung Tizen
Full steps: `apps/tizen/README.md`. Summary: Tizen Studio + TV Extensions →
TV Apps, press **1 2 3 4 5**, Developer Mode ON + computer IP, restart →
Device Manager connect → free Samsung certificate → import `apps/tizen/`,
Run As → Tizen Web Application. Unsigned packages won't install on retail
TVs; dev installs expire and are re-run from Tizen Studio.

### Android phone/TV
`apps/android/` builds a debug APK (`build-apk.sh`) for sideload testing.
Play Store distribution is a later, paid step — the PWA install above is the
free route for phones.

## What install does/doesn't cache
- Service worker (`apps/pwa/sw.js`, scope = site root `/` when served by
  the backend) caches **only the
  static shell**: index, install.js, js/config.js, js/crypto-relay.js,
  js/poster.js, js/qr.js, js/pairing-state.js,
  manifest, icons — offline start.
- **Never cached:** auth/API responses, pairing/remote traffic, playlists,
  credentials, tokens, video. Non-GET, cross-origin, `Authorization`-header,
  and `/auth|/devices|/pairing|/catalogues|/health` requests bypass the
  cache entirely.
- Uninstall: long-press icon → Uninstall/Remove (Android/iOS), or browser
  app settings on desktop. This clears the shell cache; your Kanalisto
  account/devices live on the backend, playlist credentials only on the TV.

## Deployment note
Same-origin deploy: the backend serves the phone PWA at
**https://kanalisto.onrender.com/** (landing; app at `/app`, alias `/landing`)
(landing install links point at `/`), and the Termux TV installer at
`/downloads/install-kanalisto-tv.sh` (only `.sh` files are served from
`scripts/`). See `docs/DEPLOY-RENDER.md`.
