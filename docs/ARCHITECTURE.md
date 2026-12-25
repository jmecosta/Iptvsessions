# Kanalisto architecture — phone-first onboarding, credential-free pairing + phone remote

## Principle

**The backend never sees playlist credentials or provider hostnames.**
Credentials and the provider base URL live only on the user's TV. The backend
stores catalogue metadata (channel names/groups), stream *path templates*
(`/live/{username}/{password}/42.m3u8`), and a hashed provider identity for
shared-cache matching. If the backend leaks, attackers get channel names and
useless templates — no playable URLs, no logins, no provider list.

## Data stored / not stored

| Data | Backend | TV | Phone/browser |
|---|---|---|---|
| Channel names, groups, tvg-id | ✅ metadata | cached | cached |
| Stream path templates `{username}/{password}` | ✅ | ✅ | sent in play commands |
| Provider hostname | ❌ (SHA-256 hash only) | ✅ local only | transient on import |
| Playlist username/password | ❌ ciphertext relay only, TTL + single delivery | ✅ local only | transient on add, never stored |
| TV private key | ❌ never (public key JWK only) | ✅ local only | ❌ |
| Raw M3U playlist | ❌ | ❌ never | transient parse on phone |
| Logo URLs (can reveal provider host) | ❌ dropped | local only | local only |
| Kanalisto account email | ✅ | ❌ | sign-in form |
| Kanalisto account password | scrypt hash only | ❌ never typed on TV | sign-in form |
| Session tokens | hash only, 7-day expiry | ❌ | localStorage |
| Pairing/device/controller tokens | hash only | device token | controller token |
| Favourites, now-playing | channel ids/names only | ✅ | reads state |
| Video | ❌ never proxied | provider → TV direct | — |

Pirate-data mitigation: no raw playlists, no provider hostnames, no
credentials, no user-to-user playlist sharing, private catalogues are
metadata-only, takedown process in `docs/LEGAL.md`. Residual risk: channel
names alone can hint at a package — positioning (speed tool, bring your own
playlist, no marketing to pirate communities) remains essential. Not legal advice.

## Account auth

Email + password Kanalisto accounts (`AuthService`, SOLID: injected
`UserRepository`/`SessionRepository` interfaces, in-memory implementations,
rate limiters, clock, mailer). Passwords are scrypt-hashed with per-password
salt (`src/passwords.js`), never stored/logged in plaintext. Session bearer
tokens are random, stored hash-only, expire after 7 days, are revoked on
logout, and rotate on login (a new login revokes previous sessions). Login
and register are rate-limited; errors are generic (no user enumeration,
dummy-hash verify for unknown emails). Minimum password length 10.

This is **Kanalisto account auth only** — IPTV playlist credentials still
never reach the backend.

Authorization: pairing claim, controller commands, catalogue ingest, and
private catalogues require a session; a user can only control/revoke their
own devices (`GET /devices`, `DELETE /devices/:id`) and read their own
private catalogues (other users' devices/catalogues answer 404). Public
without an account: `GET /health`, the generic demo catalogue search, and
`POST /pairing` (TV creates a code). TV device tokens are separate scoped
tokens issued at pairing; the TV never types a password.

GDPR erasure: `DELETE /auth/me {password}` deletes the account, its
sessions, its devices, and its private catalogues.

Production TODOs: email verification + password reset are interface stubs
(`src/services/mailer.js` `NoopMailer` sends nothing — no fake email);
`POST /auth/password-reset/request` already answers generically. Real
transactional email, DB persistence, HTTPS, and per-IP limits behind a
trusted proxy are required before launch. Session tokens in PWA
`localStorage` are XSS-sensitive; httpOnly cookies are a production option
once web + API share a domain.

## Onboarding flow (phone-first — no typing on the TV)

The backend URL is **baked into every client**
(`https://kanalisto.onrender.com`, single config module per client:
`apps/*/js/config.js`, `TvCompanion.DEFAULT_API_BASE` on Android). Users
never type a server/API URL; an advanced override exists in Settings for
development only. **TODO(owner): one Render Blueprint deploy**
(`docs/DEPLOY-RENDER.md`) makes the baked URL live. Until then / while the
free tier sleeps, clients show a friendly "Connecting… / Waking server…"
retry state instead of asking for a URL.

```
TV first launch                Phone (PWA/Android)              Backend
---------------                -------------------              -------
generate keypair (WebCrypto)
POST /pairing {publicKeyJwk} ------------------------------->  device +
show big 6-char code           sign in (email/Google/FB)       code (5 min)
                               POST /pairing/claim {code} --->  TV linked to
  status: paired, waiting      Add playlist: paste URL /       account
  for playlist                 upload / paste M3U text
                               parse ON PHONE, strip creds
                               + hostname -> metadata +
                               path templates + providerHash
                               encrypt {providerBase,
                                 username, password} to
                                 TV public key (hybrid
                                 RSA-OAEP-256+A256GCM or
                                 ECDH-ES+A256GCM)
                               POST /devices/:id/playlist --->  private catalogue
                                 {metadata, ciphertext}         assigned to TV,
poll GET .../onboarding <------------------------------------  relay stored
GET .../credential-relay  <--- ciphertext, single delivery
decrypt locally, store creds
only on TV, POST .../ack  ---------------------------------->  relay deleted
GET .../catalogue (pages) <--- metadata + templates
POST .../onboarding/ready ---------------------------------->  status: ready
Browse/search, remote commands, play provider -> TV direct
```

Device `onboardingStatus`: `waiting_pair` → `paired_waiting_playlist` →
`loading_catalogue` → `ready`. Re-adding a playlist from the phone returns
the TV to `loading_catalogue`; the TV picks it up on its next poll.
Pairing codes remain 6 chars, **5-minute expiry, single-use**, claim
rate-limited; an expired code is auto-refreshed by the TV. Claim returns
the TV `publicKeyJwk` so the phone can encrypt to it. The TV also shows a
QR encoding `https://kanalisto.onrender.com/?pair=CODE` (generated
on-device by the shared zero-dependency `js/qr.js`; no external QR service
sees the code) — scanning it opens the phone app with the code prefilled
and auto-pairs after sign-in. The phone Remote tab always shows the
1 Pair / 2 Add playlist / 3 Watch steps with the pair + sync sections
visible.

Stale-state recovery (backend storage is in-memory; a free-tier restart
wipes accounts + devices): the TV treats 401/404 while polling as "device
record gone", re-registers, and shows a fresh code + QR instead of
spinning on "Connecting…". The phone verifies its saved TV against
`GET /devices/:id/onboarding` (and the account device list); on 404 it
clears the saved pairing and returns to step 1 with a plain message.

Credential relay rules (`CredentialRelayService`): ciphertext only —
plaintext credential/provider fields are rejected with 400 and nothing is
logged; **10-minute TTL**, **single delivery** (second fetch → 410),
**deleted on ack**; upload requires the owner's session, fetch/ack require
the TV's device token; other accounts' devices answer 404. Public-key JWKs
with private components are rejected, so a private key can never be
uploaded. If the TV has no WebCrypto, onboarding stops with a clear error —
there is deliberately **no plaintext fallback** (documented fallback:
newer TV/firmware, or demo channels only).

### TV-fetch fallback (provider blocks phone-browser CORS)

Many providers serve the M3U without CORS headers, so the phone PWA's
`fetch(playlistUrl)` fails even though the URL is valid. The phone then
automatically falls back: it encrypts
`{playlistUrl, providerBase, username, password}` to the TV public key and
posts `POST /devices/:id/playlist {mode:"tv-fetch", encryptedCredentials}`
(relay `purpose:"tv-fetch"`). The TV decrypts, downloads the M3U directly
from the provider (`js/playlist-fetch.js`), parses locally, uploads only
metadata + path templates + `providerHash` via
`POST /devices/:id/catalogue` (device token), then loads channels and
reports ready. The phone polls onboarding status and shows progress.
On TV fetch/parse failure the TV posts `POST /devices/:id/onboarding/error`
(sanitized message, URLs stripped server-side), status returns to
`paired_waiting_playlist`, and the phone offers upload/paste instead.
Backend invariants unchanged: plaintext `playlistUrl`/hostname/credential
fields are rejected 400; stored relay/device/catalogue JSON contains none
of them (asserted in tests). Whether `fetch()` from a packaged webOS/Tizen
app bypasses provider CORS is platform/version dependent and **unverified
on real hardware** — upload/paste remains the guaranteed path.

## Remote protocol

| Endpoint | Role | Purpose |
|---|---|---|
| `POST /devices/:id/commands` `{type, channel?}` | session (owner) | enqueue `play/pause/resume/stop/channel_up/channel_down/favourite` |
| `GET /devices/:id/commands?wait=10000` | device | long-poll pending commands (max wait 25 s) |
| `POST /devices/:id/commands/:commandId/ack` | device | acknowledge executed command |
| `POST /devices/:id/state` `{status, nowPlaying, favourites}` | device | report now-playing |
| `GET /devices/:id/state` | session (owner) or device | phone reads TV state |
| `GET /devices` / `DELETE /devices/:id` | session | list / revoke own TVs |
| `GET /devices/:id` | session (owner) | device + `publicKeyJwk` + onboarding status |
| `PUT /devices/:id/public-key` | device | register/rotate TV public key |
| `GET /devices/:id/onboarding` | device or session (owner) | onboarding status poll |
| `POST /devices/:id/playlist` | session (owner) | phone adds playlist: metadata + encrypted credentials, or `{mode:"tv-fetch"}` ciphertext-only TV download |
| `POST /devices/:id/catalogue` | device | TV uploads metadata/templates it parsed locally (tv-fetch) |
| `POST /devices/:id/onboarding/error` | device | TV reports tv-fetch failure (sanitized) for the phone |
| `POST /devices/:id/credential-relay` | session (owner) | upload ciphertext relay |
| `GET /devices/:id/credential-relay` | device | single-delivery ciphertext fetch |
| `POST /devices/:id/credential-relay/ack` | device | ack deletes relay |
| `GET /devices/:id/catalogue?offset=&limit=` | device | assigned catalogue metadata page |
| `POST /devices/:id/onboarding/ready` | device | TV confirms loaded + ready |
| `POST /auth/register` / `login` / `logout`, `GET`/`DELETE /auth/me` | session for me/logout/delete | account auth (see above) |
| `GET /trending?limit=` | public | anonymous aggregate play counts (title+group, 7-day decay) |
| `POST /trending/play` / `POST /devices/:id/trending/play` | session / device | anonymous play event, rate-limited, opt-out in client Settings |

Trending + posters: clients are cinematic (hero, Trending / Continue
watching / My List / group rails, poster cards). Poster art is the user's
own `tvg-logo` when available, else a generated gradient initial tile —
no copyrighted artwork. Logo privacy: backend stores `logoPathTemplate`
only (path, no host); TV/phone reconstructs `providerBase + template`
locally, and full logo URLs (external CDNs) are kept device-local only
(`kanalisto.localLogos`), never uploaded. Trending aggregate stores
normalized title+group day-bucket counts only; actor keys are hashed for
rate limiting and never persisted in the aggregate. No video over API.

`play`/`favourite` channel payload: `{id, name, group, streamUrlTemplate}`
(path template only — backend rejects credential fields, absolute URLs, and
non-placeholder Xtream credentials with 400). TV resolves the channel locally
or uses the template, prepends its local provider base, injects its local
credentials, plays provider → TV directly, acks, and reports state.

Catalogue ingest (preferred, signed-in): client strips credentials +
hostname locally, uploads
`POST /catalogues/metadata {name, providerHash, channels:[…templates]}`;
the catalogue is private to that account.
Server-side fetching of credentialed playlist URLs is disabled. Raw M3U POST
remains demo-only and is stripped to path templates before storage.

## Code structure (SOLID — see AGENTS.md)

```
backend/server.js                 composition root only (DI wiring + listen)
backend/src/http/routes.js        thin HTTP layer, no business logic
backend/src/services/             AuthService, OAuthService + providers, PairingService, RemoteService, CatalogueService, OnboardingService, CredentialRelayService, TrendingService, mailer stub
backend/src/repositories/         storage interfaces + in-memory implementations
backend/src/catalogue.js          domain: indexing/ranking, template storage
backend/src/parser.js             M3U parsing, templating, provider hashing
backend/src/validation.js         credential-free payload validation
backend/src/tokens.js             token generation/hashing
apps/tizen, apps/webos            pair screen first, onboarding poll, decrypt relay, TV-fetch M3U + local parse, local injection (js/config.js, js/crypto-relay.js, js/playlist-fetch.js, js/poster.js)
apps/pwa                          phone companion: sign in, pair, add playlist, search, tap-to-play, controls
apps/android                      CredentialTemplates extracted; UI in MainActivity
```

## Limitations (prototype)

- **Polling, not push:** TV long-polls (10 s wait + 2 s interval). Production:
  WebSockets/SSE behind `RemoteService`, plus DB persistence with TTLs.
- **In-memory backend:** restart clears accounts/sessions/devices/private
  catalogues except the public sample (see `docs/DEPLOY-RENDER.md`).
- **TV credential storage:** `localStorage` is plaintext on the TV (playlist
  credentials and the TV private-key JWK). Production should use platform
  secure storage / non-extractable IndexedDB keys where available.
- **TV-fetch CORS:** whether a packaged webOS/Tizen app's `fetch()` can
  download a provider M3U that blocks phone-browser CORS is unverified on
  Jorge's LG model; failure is reported to the phone with upload/paste
  guidance. Large playlists (tens of MB / 60k-channel cap) are parsed in
  TV memory — slow TVs may take a while.
- **WebCrypto on TVs:** RSA-OAEP/ECDH availability varies by webOS/Tizen
  version and is unverified on Jorge's LG model yet; the app errors clearly
  and never falls back to plaintext. Android companion encrypts RSA only
  (EC-key TVs: add playlist from the web app).
- **Volume control:** not implemented — TV volume is usually controlled by the
  physical remote/IR and is not reliably exposed to web apps (Tizen/webOS).
  Play/pause/stop/channel/favourite are supported.
- **Auth limits:** no email verification/password reset yet (mailer stub),
  no billing, single active session per account (login rotates), rate
  limits keyed on socket address (needs trusted-proxy handling in prod).
- Sample catalogue is fake (`example.com` path templates) and will not play.
