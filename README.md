# Kanalisto

Fast bring-your-own-playlist IPTV player accelerator for Samsung (Tizen) and LG (webOS) TVs, plus Android and web.

**Positioning: sell speed, not content.** Kanalisto includes no channels, proxies no video, and shares no accounts. Users bring their own playlist/subscription. **Zero backend catalogue metadata:** catalogues are downloaded, indexed and cached only on the user's TV/phone (encrypted at rest); the backend stores no channel names/groups/templates/provider hashes/favourites — only account/device records, ciphertext relay blobs, blinded trending tokens, and allowlisted country/topic/order sync preferences (duplicated locally on phone/TVs, restore after reinstall). **Credentials and provider hostnames never reach the backend** — they live only on the user's TV and are injected locally at play time. Users have passwordless Kanalisto accounts (Google primary, Apple, Microsoft, GitHub, or email magic link — no passwords stored; see `docs/AUTH-SOCIAL.md`; session tokens hash-only, provider tokens never stored). Onboarding is phone-first with **no typing on the TV and no server URL to enter** (backend URL baked in: `https://kanalisto.onrender.com`; one Render Blueprint deploy by the owner makes it live — `docs/DEPLOY-RENDER.md`): TV shows a pairing code + registers its public key, signed-in phone claims it, adds the playlist on the phone (playlist URL/import encrypted to the TV and relayed as ciphertext only, single delivery + TTL; phone catalogue snapshot/prefs/commands likewise end-to-end encrypted), TV decrypts locally and loads its catalogue. Phone then remote-controls it: search on phone, tap, plays on TV. See `docs/ARCHITECTURE.md`.

> **Engineering mandate:** SOLID principles are mandatory for all code here — see [`AGENTS.md`](AGENTS.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), and [`.github/muse-instructions.md`](.github/muse-instructions.md).

## Architecture

```
Provider playlist (M3U / Xtream)        User's own credentials
            |                                     |
            v                                     v (injected only at generation)
  +-------------------+   search/filter   +----------------------+
  |  Backend catalogue | ----------------> | Tiny filtered .m3u   |
  |  cache + index     |                   | or search results    |
  +-------------------+                   +----------------------+
            ^                                     |
            | shared metadata                     v
  All users on same provider            TV app (Tizen/webOS/Android/web)
                                                  |
                                                  v
                                        Stream: provider -> TV directly
                                        (Kanalisto never proxies video)
```

- Ingest rewrites credential-bearing stream URLs (`/live/<user>/<pass>/`, `?username=&password=`, userinfo) to `{username}`/`{password}` templates before caching. A test asserts stored catalogue JSON contains neither username nor password.
- Search is tokenized (diacritic folding, prefix + substring, ranked) and runs in ~1 ms on the sample catalogue.
- Dynamic filtered playlists let existing TV player apps download a small list instead of 20,000–50,000 entries. Advertising/demo data is invented and generic only; no real channel names, logos, artwork, or playlist-provider claims.

## Repo map

| Path | What |
|---|---|
| `backend/` | Zero-dependency Node.js prototype: M3U parser, shared catalogue cache, search index, dynamic filtered playlist API, sample data, tests, Azure Bicep skeleton (`backend/infra/`) |
| `web/landing/` | Public landing page at `/` (logged-out; signed-in -> `/app`) (single HTML file, no dependencies) |
| `apps/tizen/` | Samsung Tizen TV app (remote/D-pad navigation) |
| `apps/webos/` | LG webOS TV app (Magic Remote + D-pad) |
| `apps/android/` | Native Android app (framework-only Java, single Activity) + build script |
| `apps/pwa/` | Installable PWA fallback |
| `docs/` | MVP plan/architecture PDF, free deployment guide, tester recruitment plan, name/domain check |

Prebuilt binaries are intentionally **not** in this repo: `kanalisto-debug.apk`, `kanalisto-tizen.wgt`, and `kanalisto-webos.zip` live outside the repo (build artifacts). Rebuild from source per app README.

## Run it

### Backend
```bash
cd backend
node server.js            # http://localhost:3000, sample catalogue auto-loaded
npm test                  # 48 tests
curl "localhost:3000/catalogues/sample/search?q=sports"
curl "localhost:3000/catalogues/sample/playlist.m3u?group=Sports&limit=50"
```
Requires Node.js >= 18. No dependencies to install.

### Phone app + landing page (same origin as API)
Backend serves the landing at `/` (alias `/landing`) and the PWA at `/app`:
**https://kanalisto.onrender.com/** is the phone flow (sign in → pair TV →
add playlist → remote). Locally: `node backend/server.js`, open
`http://localhost:3000/`. Deploy: `docs/DEPLOY-RENDER.md`.

### TV / phone apps
See each app's README for free developer-mode install:
- Samsung: `apps/tizen/README.md` (Tizen Studio + Developer Mode)
- LG: `apps/webos/README.md` (Developer Mode app + `ares-package`)
- Android: `apps/android/README.md` (`build-apk.sh`, sideload debug APK)
- PWA: open https://kanalisto.onrender.com/ on the phone, tap **Install app** (install-from-website, no store)
- Full install guide (phone/desktop/TV browser/native): `docs/INSTALL.md`

## Status and limitations (v0.1 prototype)

- Sample/demo catalogue is 32 invented example cards (`example.com` URLs, playlist + YouTube/Twitch/Plex/Jellyfin/FAST/RSS/DLNA examples, one unique image per card) — they do not play, by design. Add a real playlist from the phone companion to test with real channels.
- Backend is in-memory: restart clears accounts/sessions/devices/private catalogues except the public sample. No persistence yet (Render free deploy: `docs/DEPLOY-RENDER.md`, `render.yaml`).
- Account auth implemented (register/login/logout/delete, rate limits, own-device/own-catalogue authorization); email verification/password reset are stubs, no billing/EPG/Xtream yet. Remote control is long-poll (production: WebSockets/SSE + DB persistence).
- Pricing: 7-day free trial, then €7.99/year annual-only, multi-device (all your screens).
- Validation target: 20 testers, 10 playlist imports, 5 clear "would pay" before building payments/store submissions. See `docs/tester-recruitment.md`.

## Ownership

Private/proprietary project owned by Jorge. All rights reserved — see `LICENSE`. Keep this repository private until a deliberate open-source decision is made. Third-party software and licenses are recorded in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md): the TV/phone apps bundle no third-party code; backend npm dependencies are permissive (MIT/MIT-0/ISC).
