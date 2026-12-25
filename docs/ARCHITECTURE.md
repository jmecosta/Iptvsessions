# Kanalisto architecture — phone-first onboarding, pairing + phone remote

## Principle

**The backend never stores or logs playlist credentials or provider
hostnames — and in the default flow never sees the playlist URL at all.**
The TV does the heavy lifting (Jorge, 2026-12-25): the phone browser only
pairs and sends the playlist URL encrypted to the TV key through the
ciphertext relay; the TV's packaged Node JS service
(`com.kanalisto.app.service`, Luna bus) downloads the playlist natively
(no browser CORS), parses/indexes locally, stores credentials TV-only,
and syncs only metadata/templates/providerHash to the backend. Upload/
paste (phone parses) is the other zero-see option. Backend transient
fetch remains only as a fallback for TVs without a native service
(Tizen — see below); there the backend sees the URL transiently in
memory, then discards it.
Either way the backend stores only catalogue metadata (channel
names/groups), stream *path templates*
(`/live/{username}/{password}/42.m3u8`), and a hashed provider identity.
Credentials and the provider base URL live only on the user's TV. If the
backend storage leaks, attackers get channel names and useless templates
— no playable URLs, no logins, no provider list.

## Data stored / not stored

| Data | Backend | TV | Phone/browser |
|---|---|---|---|
| Channel names, groups, tvg-id | ✅ metadata | cached | cached |
| Stream path templates `{username}/{password}` | ✅ | ✅ | sent in play commands |
| Provider hostname | ❌ stored (SHA-256 hash only); transient only in fallback backend fetch | ✅ local only | transient on import |
| Playlist username/password | ❌ stored (ciphertext relay only, TTL + single delivery); transient only in fallback backend fetch, then encrypted to TV + discarded | ✅ local only | transient on add, never stored |
| TV private key | ❌ never (public key JWK only) | ✅ local only | ❌ |
| Raw M3U playlist | ❌ stored; transient only in fallback backend fetch | ❌ never | transient parse on upload/paste |
| Logo URLs (can reveal provider host) | ❌ dropped | local only | local only |
| Kanalisto account email | ✅ | ❌ | sign-in form |
| Kanalisto account password | scrypt hash only | ❌ never typed on TV | sign-in form |
| Session tokens | hash only, 7-day expiry | ❌ | localStorage |
| Pairing/device/controller tokens | hash only | device token | controller token |
| Favourites, now-playing | channel ids/names only | ✅ | reads state |
| Video | ❌ never through backend | provider → TV-local proxy (127.0.0.1, in TV service) → player; direct fallback | — |

Pirate-data mitigation: no raw playlists, no provider hostnames, no
credentials, no user-to-user playlist sharing, private catalogues are
metadata-only, takedown process in `docs/LEGAL.md`. Residual risk: channel
names alone can hint at a package — positioning (speed tool, bring your own
playlist, no marketing to pirate communities) remains essential. Not legal advice.

## Account auth

Email + password Kanalisto accounts (`AuthService`, SOLID: injected
`UserRepository`/`SessionRepository` interfaces; Postgres implementations
when `DATABASE_URL` is set, in-memory otherwise (docs/PERSISTENCE.md),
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
show big 6-char code           sign in (email/Google)       code (5 min)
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

Stale-state recovery (without `DATABASE_URL` backend storage is in-memory
and a free-tier restart wipes accounts + devices; with Postgres this is
only a fallback): the TV treats 401/404 while polling as "device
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

### TV does the heavy lifting: webOS JS service (default)

Providers serve the M3U without CORS headers, so phone- and TV-browser
`fetch(playlistUrl)` both fail on real hardware (verified 2026-12-25),
and backend fetching was slow/fragile (provider blocks, long requests).
Default flow: phone pastes the M3U URL, encrypts
`{playlistUrl, providerBase, username, password}` to the TV public key,
and posts `{mode:"tv-fetch", encryptedCredentials}` — backend relays
ciphertext only, never sees the URL. The TV app decrypts locally and
hands the payload to the packaged Node JS service
(`apps/webos-service/com.kanalisto.app.service/`, service id begins with
the app id per LG rules; `services.json` commands are not public;
packaged with `ares-package apps/webos apps/webos-service`, which emits
`usr/palm/services/com.kanalisto.app.service/` + generated
`packageinfo.json`). The service (`lib/fetcher.js` native http/https,
redirects, gzip/deflate/brotli, 64 MB / 120 s caps, Xtream + scheme
retry variants, safe error codes) downloads directly from the provider,
`lib/playlist.js` parses to metadata + path templates and builds a
token index for local search, `lib/store.js` persists credentials +
index TV-only (`/media/internal/kanalisto` per LG jail guidance,
fallbacks if read-only), and `lib/sync.js` posts only
metadata/templates/providerHash to `POST /devices/:id/catalogue`
(wake-retry for free-tier sleep). Progress is real
(downloading bytes → parsing → syncing → done) via subscribable
`getStatus`; the phone polls `GET /devices/:id/onboarding` (now with
`channelCount`) until ready/error. TV search is local (service index +
app catalogue); trending still comes from the API. If the service is
unavailable (older package), the TV app falls back to in-browser fetch.

**Tizen equivalent:** Samsung web apps have no packaged Node JS service
equivalent for sideloaded/store web apps (native service needs a
separate native app + partner privileges). Tizen therefore keeps the
fallback: backend transient fetch (`POST /devices/:id/playlist/fetch`,
SSRF-hardened `SafePlaylistFetcher`, rate limited, plaintext discarded,
never stored/logged) or phone upload/paste zero-see. The endpoint stays
for that reason; the phone PWA no longer uses it by default.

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
| `POST /devices/:id/playlist` | session (owner) | phone adds playlist: metadata + encrypted credentials (upload/paste zero-see), or `{mode:"tv-fetch"}` encrypted playlist URL for the TV service (default) |
| `POST /devices/:id/playlist/fetch` | session (owner, rate limited) | fallback add by URL (Tizen/no TV service): transient SSRF-hardened backend fetch, metadata-only storage, credentials encrypted to TV, plaintext discarded/never logged |
| `POST /devices/:id/catalogue` | device | TV uploads metadata/templates it parsed locally (tv-fetch) |
| `POST /devices/:id/onboarding/error` | device | TV reports tv-fetch failure (sanitized) for the phone |
| `POST /devices/:id/credential-relay` | session (owner) | upload ciphertext relay |
| `GET /devices/:id/credential-relay` | device | single-delivery ciphertext fetch |
| `POST /devices/:id/credential-relay/ack` | device | ack deletes relay |
| `GET /devices/:id/catalogue?offset=&limit=` | device | assigned catalogue metadata page |
| `POST /devices/:id/onboarding/ready` | device | TV confirms loaded + ready |
| `POST /auth/register` / `login` / `logout`, `GET`/`DELETE /auth/me` | session for me/logout/delete | account auth (see above) |
| `GET /trending?limit=` | public | anonymous aggregate play counts (title+group, 7-day decay) |
| `POST /trending/play` / `POST /devices/:id/trending/play` | session / device | anonymous play event, rate-limited, opt-in in client Settings, default off |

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
backend/src/repositories/         storage interfaces + in-memory/Postgres implementations
backend/src/catalogue.js          domain: indexing/ranking, template storage
backend/src/parser.js             M3U parsing, templating, provider hashing
backend/src/validation.js         credential-free payload validation
backend/src/tokens.js             token generation/hashing
apps/tizen, apps/webos            pair screen first, onboarding poll, decrypt relay, TV-fetch M3U + local parse, local injection (js/config.js, js/crypto-relay.js, js/playlist-fetch.js, js/poster.js)
apps/pwa                          phone companion: sign in, pair, add playlist, search, tap-to-play, controls
apps/android                      CredentialTemplates extracted; UI in MainActivity
```

## TV spatial navigation (webOS + Tizen)

Explicit row model (`apps/{webos,tizen}/js/focus-nav.js`, shared verbatim;
pure `FocusModel` + thin DOM `FocusManager`, SOLID):

```
sidenav (left icon column: Home/Live/Movies/Series/Search/Pair/Settings)
  | toolbar (country selector + search) -> group row -> hero -> rails
results grid = one row per visual row (5 cards)
```

- Left/right move inside a row (clamped, no wrap); up/down move to the
  adjacent row restoring that row's remembered item (focus memory), so
  cards -> up returns to the same hero/chip instead of trapping.
- Initial browse focus is hero Play. Search is a button: the text input
  and TV keyboard open only when the user selects it. Enter/Down from
  typing closes the keyboard to first result / selected chip; Back closes
  keyboard, then clears search/filter, then navigates back.
- Re-renders (trending refresh, chip select) preserve focus by id.
- Sidenav is a column: up/down inside it, right exits to remembered
  content, left from the first content item enters it; content up/down
  skips it. Home is Netflix-style: compact flag+name country selector
  (dropdown row), one horizontal group row, hero, rails — no chip walls.
  Sections filter by stream kind (live/movie/series templates).

## TV-local stream proxy (webOS 0.5.6)

Direct HLS in the webOS `<video>` element fails for many providers
(User-Agent gates, redirects, relative segments). The TV JS service
therefore runs a localhost-only HTTP proxy (`lib/stream-proxy.js`,
signed URLs, 127.0.0.1): the app plays a `127.0.0.1` URL, the service
fetches the provider stream natively with player-like headers
(SmartOne-style UA, Referer/Origin), follows redirects, rewrites HLS
playlist segment/key/variant URLs through the proxy, and pipes TS
segments (Range passthrough for VOD). Diagnostics
(`getStreamDiagnostics`) expose only status/content-type/safe code —
never URL/host/credentials — and the player shows them on failure.
Direct HLS/.ts/no-extension remains the fallback when the proxy is
unavailable or fails. Video never touches the Kanalisto backend;
credentials stay on the TV.
- Key-sequence tests: `node apps/tv/test/focus-nav.test.js`.

## Restore, countries, customization (webOS 0.5.3, PWA 2026.12.25.8)

- **Instant start (webOS 0.6.29):** a small TV-only snapshot
  (`kanalisto.startCache.v1`, `apps/webos/js/start-cache.js`) persists
  the relevant-country live first page (≤600 combined rows with
  variants), the saved preferences, and just those rows' logo URLs in
  `localStorage`. Boot renders it immediately with no splash, then
  refreshes the full catalogue, preferences and logos behind Home.
  Stream entries are path templates with `{username}/{password}`
  placeholders (scheme/host stripped); no credentials are stored.
  The snapshot is rewritten (coalesced) on catalogue set/merge,
  preferences apply and logo merge, and cleared on unpair/reset.
  All relevant-country live icons are preloaded behind Home
  (queued, 3 concurrent, paused during playback) into the TV
  service disk image cache plus the browser image cache; cards
  swap to the localhost disk-cache proxy URL as each icon lands,
  so scrolling and the next launch paint artwork instantly.
  Only a proven non-image marks an icon permanently broken.
- **Restore before pairing:** without a snapshot, TV boot tries the
  JS-service store (`getCredentials` + paged `getChannels`), then the
  backend catalogue cache, and only then shows pairing. Large
  catalogues are never written to `localStorage` (38k channels
  overflow it — the original died-back-to-pairing bug); only the
  instant-start slice and other small catalogues persist there.
  A backend restart (in-memory free tier) no longer kicks a working TV
  to the pairing screen: it keeps browsing locally and re-pairs in the
  background (new code in the Pair tab).
- **Countries:** shared `country.js` detector (group/name prefixes
  `FI:`/`|UK|`/`[PT]`, full names, Suomi/UK/USA aliases) annotates
  channels in the TV service, backend catalogue, TV app and PWA.
  Flag chips + country rails, Finland first/default when present,
  hide-other-countries toggle.
- **Phone customization:** PWA Customize card (Remote tab) edits visible
  countries, country order, hidden groups, hide-other, favourites
  (catalogue search picker) via `PUT /devices/:id/preferences`
  (session owner; TV reads with device token, polls 20 s, applies live).
  `GET /devices/:id/catalogue/summary|search` feed the UI. Preferences
  are display-only, sanitized/capped, no credentials.

## Limitations (prototype)

- **Polling, not push:** TV long-polls (10 s wait + 2 s interval). Production:
  WebSockets/SSE behind `RemoteService`, plus DB persistence with TTLs.
- **In-memory backend:** restart clears accounts/sessions/devices/private
  catalogues except the public sample (see `docs/DEPLOY-RENDER.md`).
- **TV credential storage:** `localStorage` is plaintext on the TV (playlist
  credentials and the TV private-key JWK). Production should use platform
  secure storage / non-extractable IndexedDB keys where available.
- **TV JS service on real hardware:** packaging structure is verified
  (ares-package emits app + `usr/palm/services/...` + packageinfo), but
  Luna registration, jail storage writability (`/media/internal`), Node
  version quirks, and service lifetime on Jorge's LG model are unverified
  until the 0.5.0 ipk is installed. App falls back to in-browser fetch
  (CORS-limited) if the service does not answer. Large playlists
  (tens of MB / 60k-channel cap) parse in TV memory — slow TVs may take
  a while; progress is reported to TV + phone.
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

## Playback + card geometry (webOS 0.6.0)

- Cards are fixed 242x136px art everywhere (home rails + results):
  older webOS Chromium ignores `aspect-ratio`, and flex/grid
  min-content sizing let large logo images blow cards up to half the
  screen. Titles/meta are single-line ellipsised at card width.
- Variant order is strict: all non-HEVC variants before any HEVC
  variant, regardless of remembered quality; only an explicit
  quality-picker selection may put HEVC first. HEVC-only channels
  still play HEVC.
- Native playback uses the LG Starfish pipeline correctly: HLS
  `<source>` type is `application/vnd.apple.mpegurl;mediaOption=` +
  `encodeURI(JSON.stringify({mediaTransportType:"HLS",option:{...}}))`
  (LG mediaOption guide). No DRM/Widevine block is set for clear
  bring-your-own streams. Chain per variant: proxy HLS native ->
  proxy HLS hls.js/MSE (bundled `hls.light.min.js` 1.5.18,
  Apache-2.0, license in `apps/webos/js/vendor/`) -> direct HLS
  native -> direct HLS MSE -> proxy TS -> direct TS/bare.
- Proxy diagnostics reset on every `prepareStream`, are polled live
  during proxy attempts, and always render status/code/content-type/
  request/playlist/segment/byte counters (or "player has not
  requested proxy yet"). Proxy answers HEAD/OPTIONS and sends
  Content-Length for playlists.
- Settings has "Play test stream" (public Mux H.264 HLS) to verify
  the player independently of any provider.

## Provider stream-access probe (webOS 0.6.1)

- Test stream plays, real channels stall => player fine, provider
  access unknown. Before playback the TV service (`lib/stream-probe.js`,
  Luna `probeStream`) probes sequentially (connection limits):
  `player_api.php` user_info (`allowed_output_formats`,
  `max_connections`, `active_cons`, auth/status), then staged stream
  combos — ext (m3u8/ts/none, allowed formats first) x scheme
  (original/flipped) x path (`/live/user/pass/id` vs `user/pass/id`)
  x User-Agent (SmartOne/VLC/IPTV Smarters/browser) x headers
  (Referer/Origin vs minimal), capped at 28 attempts, 3 s each,
  first-bytes sampled only. A playlist counts as working only if its
  first variant/segment also answers playable (dead-segment playlists
  are rejected with segment status/kind recorded).
- Winning combo is cached 24 h per providerHash in TV-local
  `stream-profile.json` (no credentials/host), applied to every
  channel URL and to the proxy UA/headers; a cached profile that
  fails playback triggers one forced re-probe. No winner => full
  fallback chain as before.
- Diagnostics overlay retains the probe attempt list (variant/UA/
  headers/status/content-type/kind/bytes/redirects/segment) and the
  proxy attempt results across prepares — safe fields only, never
  URL/host/credentials.
