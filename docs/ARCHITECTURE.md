# Kanalisto architecture — phone-first onboarding, pairing + phone remote

## Principle: zero backend catalogue metadata

**The backend never stores or logs playlist credentials, provider
hostnames, or catalogue metadata** — no channel/movie/series names,
groups, tvg-ids, logos/posters, stream templates, provider hashes,
favourites, or now-playing titles. Sole plaintext exception: account
sync preferences — strict allowlist of country/topic/order choices
only, duplicated locally on phone/TVs, last-write-wins — so they
restore after reinstall/re-pair. The TV does
the heavy lifting: the phone browser pairs and sends the playlist URL
(or a phone-parsed import) encrypted to the TV key through the
ciphertext relay; LG's packaged JS service or Samsung's in-app Xtream
fetch downloads natively, parses/indexes locally, and stores the
catalogue + credentials encrypted on the TV only. There is **no backend
playlist fetch** and no catalogue ingest endpoint (legacy catalogue
endpoints answer 410; legacy server catalogues/legacy plaintext
preferences/title trending are deleted on migration).

Phone browse/customize/remote work from an **encrypted catalogue
snapshot**: the TV encrypts slim rows (logo/poster URLs for phone thumbnails and country prefs inside the ciphertext; no templates/credentials)
to the phone's registered public key and uploads ciphertext chunks
(TTL 24h, deleted on phone ack); the phone decrypts and stores them
encrypted locally. Preferences and play/favourite commands are likewise
encrypted phone->TV; only non-metadata controls (pause/stop/channel
up/down/request_snapshot) travel as a bare type. Country/topic/order
sync preferences are the one plaintext record (generic codes/topics,
no titles). Backend storage leak = account/device records + ciphertext
+ blinded trending tokens + country/topic choices, no catalogue, no
playable URLs, no logins, no provider list.

## Data stored / not stored

| Data | Backend | TV | Phone/browser |
|---|---|---|---|
| Channel/movie/series names, groups, tvg-id | ❌ never (ciphertext snapshot chunks only, TTL/ack-delete) | encrypted local | encrypted local snapshot |
| Stream path templates | ❌ never | ✅ local | ❌ (slim snapshot omits) |
| Provider hostname / hash | ❌ never (ciphertext only) | ✅ local only | transient on import; artwork (logo/poster) URLs in encrypted snapshot for thumbnails |
| Playlist username/password | ❌ (ciphertext relay only, TTL + single delivery) | ✅ encrypted local | transient on add |
| TV/phone private keys | ❌ never (public JWKs only) | ✅ encrypted local | ✅ encrypted local |
| Raw M3U playlist | ❌ never | ❌ | transient parse on upload/paste |
| Logo/poster URLs | ❌ never | local only | ❌ in snapshot |
| Full preferences/favourites/now-playing | ❌ plaintext (encrypted prefs blob only) | ✅ local | ✅ encrypted local |
| Sync preferences (country/topic/order only) | ✅ allowlisted subset, AES-GCM at rest | ✅ local duplicate, merged on poll | ✅ local duplicate, push/pull |
| Trending | blinded epoch token + day counts, >=5 threshold | computes tokens locally | computes tokens locally |
| Kanalisto account email | HMAC hash + AES-GCM copy | ❌ | sign-in form |
| Session/device tokens (no Kanalisto passwords exist) | hashes only | device token | session token |
| Video | ❌ never through backend | provider -> TV-local proxy/direct -> player | — |

## Blinded trending

Opt-in, default off, **server-enforced consent** (account/device flag).
Weekly epoch: server derives `epochKey = HMAC(secret, epochId)` and
returns it only to authenticated session/device clients with the top
tokens. Client token = `SHA256(epochKey + ':' + normalizedTitle)`
(normalization strips country/quality/punctuation, so variants merge).
Play events send `{epochId, token}` only. Server stores
`{epochId, token, days, total}`, decays 0.85/day inside the epoch,
publishes only tokens with >=5 counted plays, deletes other-epoch
tokens, and never stores title/group/exact timestamp/identity in the
aggregate (actor keys hashed in memory for rate limiting only).
Clients match top tokens against their **local** catalogue and display
titles from their own list; titles not in your catalogue never show.
Residual risk: an authenticated user with the epoch key and a guessed
title list could dictionary-test top tokens — mitigated by auth-only
keys, weekly rotation, threshold, and no group/time fields. A true
OPRF would remove this but cannot batch-match a 57k catalogue feasibly.

## Account auth

Passwordless accounts (Google primary, Apple/Microsoft/GitHub OAuth,
magic-link email), hash-only session tokens, TOTP 2FA optional for
users and mandatory for admins, admin allowlist (AGENTS.md/PRIVACY.md).
Authorization: a user controls only their own devices/blobs (others
answer 404). Public without account: `GET /health`, `POST /pairing`.
GDPR erasure deletes account, sessions, devices, encrypted blobs/prefs.

## Onboarding flow (phone-first — no typing on the TV)

Backend URL baked into clients (`https://kanalisto.onrender.com`).

```
TV: keypair, POST /pairing {publicKeyJwk}, show code+QR
Phone: sign in, claim code, register phone public key
Phone: paste playlist URL -> encrypt {playlistUrl,login} to TV key
       or upload/paste M3U -> parse on phone -> encrypt {channels,login}
POST /devices/:id/playlist {mode:tv-fetch|encrypted-import, ciphertext}
TV: fetch credential-relay (single delivery), decrypt, ack (deleted)
TV: download/parse/index locally (LG service / Samsung in-app Xtream),
    store encrypted, POST onboarding/ready
TV: encrypted slim snapshot -> phone key (chunks, TTL/ack-delete)
Phone: decrypt snapshot, browse/search/customize locally,
       encrypted prefs + encrypted play commands -> TV
```

Credential relay: ciphertext only, plaintext credential/provider fields
rejected, 10-min TTL, single delivery, deleted on ack, private JWK
components rejected. No WebCrypto = no plaintext fallback.

## Remote / relay protocol

| Endpoint | Role | Purpose |
|---|---|---|
| `POST /devices/:id/commands` | session owner | `{encryptedCommand}` or bare control type |
| `GET /devices/:id/commands?wait=` / ack | device | long-poll + ack |
| `POST /devices/:id/state` `{status}` | device | status only, no titles/favourites |
| `POST /devices/:id/playlist` | session owner | tv-fetch / encrypted-import ciphertext |
| `GET/POST/ack credential-relay` | device/session | single-delivery ciphertext |
| `PUT /devices/:id/preferences` | session owner | encrypted prefs blob |
| `GET /devices/:id/preferences` | device | encrypted prefs blob |
| `GET/PUT /auth/me/sync-preferences` | session | country/topic/order sync subset, last-write-wins |
| `GET/PUT /devices/:id/sync-preferences` | device | same account sync subset for paired TV (restore after reinstall) |
| `PUT /auth/me/phone-key` | session | register phone public key |
| `GET /devices/:id/phone-key` | device | paired phone public key |
| `POST /devices/:id/snapshot/chunks` | device | encrypted snapshot chunks |
| `GET/DELETE /devices/:id/snapshot` | session owner | download / ack-delete |
| `PUT /devices/:id/sync-bundle` | device | device-sync bundle encrypted to phone key (7d TTL relay) |
| `GET/DELETE /devices/:id/sync-bundle` | session owner | download ciphertext / ack-delete after phone decrypts |
| `POST credential-relay {purpose:"device-sync"}` | session owner | phone-approved restore/sync bundle encrypted to that TV |
| `GET /trending` | session/device | epoch key + blinded top tokens >=5 |
| `POST /trending/play`, `/devices/:id/trending/play` | session/device | `{epochId,token}`, consent required |
| `PUT /auth/me/trending-consent`, `/devices/:id/trending-consent` | session/device | opt-in/out |
| `/catalogues*`, `/devices/:id/catalogue*`, playlist/fetch | — | 410 Gone (zero-metadata) |

Multi-TV/multi-brand: every TV downloads/indexes its own catalogue
locally; phone encrypts prefs/commands per TV and receives a snapshot
per TV. Country/topic/order sync preferences restore automatically on
pairing (TV polls with its device token; phone pulls on
sign-in/customize/re-pair and merges over its local duplicate,
preserving favourites/groups).

Device-to-device sync (0.6.97): sources, playlist login, favourites,
hidden items and full Customize preferences sync between the user's
own devices, never through a server copy. Each TV bundles them,
encrypts to the paired phone's key, and relays the ciphertext
(`PUT /devices/:id/sync-bundle`, 7-day TTL); the phone decrypts it
into its encrypted local store (the canonical copy), ack-deletes the
relay, and re-encrypts the bundle to other TVs via the credential
relay (`purpose:"device-sync"`, single delivery, ack-delete).
Already-set-up TVs sync automatically (last-write-wins by bundle
timestamp); a newly paired TV is restored only after the user
approves on the phone. Phone-originated changes (source/playlist add,
Customize save) fold into the canonical copy and forward the same
way. If every device is gone there is nothing to restore from — by
design, no readable or long-lived encrypted copy sits on Kanalisto
servers.

## Code structure (SOLID — see AGENTS.md)

```
backend/server.js                 composition root only (DI wiring + listen)
backend/src/http/routes.js        thin HTTP layer, no business logic
backend/src/services/             AuthService, OAuthService + providers, PairingService, RemoteService, OnboardingService, CredentialRelayService, EncryptedBlobService, TrendingService, mailer stub
backend/src/repositories/         storage interfaces + in-memory/Postgres implementations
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
  JS-service store (`getCredentials` + paged `getChannels`), then pairing. Large
  catalogues are never written to `localStorage` (38k channels
  overflow it — the original died-back-to-pairing bug); only the
  instant-start slice and other small catalogues persist there.
  A backend restart (in-memory free tier) no longer kicks a working TV
  to the pairing screen: it keeps browsing locally and re-pairs in the
  background (new code in the Pair tab).
- **Countries:** shared `country.js` detector (group/name prefixes
  `FI:`/`|UK|`/`[PT]`, full names, Suomi/UK/USA aliases) annotates
  channels in the TV service, TV app and PWA (never backend).
  Flag chips + country rails, Finland first/default when present,
  hide-other-countries toggle.
- **Phone customization:** PWA Customize card (Remote tab) edits visible
  countries, country order, hidden groups, hide-other, favourites
  (local snapshot search picker) via `PUT /devices/:id/preferences`
  with `encryptedPreferences` ciphertext only (session owner; TV reads
  with device token, decrypts, applies live). Customize summary/search
  derive from the phone's decrypted local snapshot; no catalogue API.

## Limitations

- **Polling, not push:** TV long-polls commands; preferences/snapshot
  sync by poll/request. Relay ciphertext is ephemeral: credential relay
  wipes on delivery + ack/TTL delete, commands delete on ack and expire
  unacked in 15 minutes, snapshot chunks delete on phone ack or 24 h TTL.
- **Persistence:** Postgres (encrypted documents) in production;
  in-memory mode is dev/test only. No server catalogue exists to lose.
- **TV credential storage:** encrypted at rest (AES-GCM vault, non-
  extractable IndexedDB key where available; LG service AES-256-GCM
  store). No SubtleCrypto = memory-only, never plaintext persistence.
  Recent/resume titles remain TV-local only and are never sent backend.
- **Samsung:** no native service/proxy; in-app Xtream fetch + AVPlay.
  Large Tizen catalogues reload from provider on reboot (local blob cap).
- **WebCrypto on TVs:** RSA-OAEP/ECDH availability varies; the app errors
  clearly and never falls back to plaintext credentials.
- **Logs/IP:** app writes no access log and never logs IP, titles, or
  playlist data; audit = event + peppered actor hash. Trending rate
  limiting is keyed-HMAC, memory-only, and never receives IP addresses.
  Host/platform logs are outside the app — keep retention minimal and
  never join them to trending tokens (see PRIVACY.md).
- Sample/demo data is fake, local-only, and will not play.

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
  direct HLS native -> proxy TS -> direct TS/bare. Native-only since
  0.6.34 (no hls.js/MSE); the unused bundled hls.js copy was removed
  in 0.6.68 — see `THIRD-PARTY-NOTICES.md`.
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

## Bring-your-own sources (0.6.64, easy onboarding PWA .54)

Phone onboarding is one card per source showing only that source's
fields (no name field — names are automatic). One-click connect
where the provider allows it, manual fields as fallback, tokens
obtained in the phone browser and never sent to/stored by the
backend: YouTube subscriptions (below); Twitch followed channels
(device code grant — Twitch public clients cannot use implicit;
`user:read:follows`, validate + followed channels/streams
pagination, public `TWITCH_CLIENT_ID`, token revoked after sync);
Plex PIN with callback (Auth App `forwardUrl` back to
`/app/?plex=callback`, code prefilled — no typing; code + Copy
button + plex.tv/link as fallback; free Plex providers always
added — VOD (`vod.provider.plex.tv` hubs, free movies/shows) and
EPG (`epg.provider.plex.tv` hubs/grid, free Live TV) — plus owned
servers auto-discovered when present, account token encrypted to
the TV only, region/ads decided by Plex; TV fetches provider hubs
directly, native service carrying allowlisted X-Plex headers);
Jellyfin Quick Connect (server URL only, code approved in Jellyfin,
session token + user id encrypted to the TV). Emby is server URL +
login (no Quick Connect equivalent); FAST/RSS/DLNA are URL only
(bare hostnames get a scheme added). YouTube one-click:
Connect YouTube runs Google Identity Services in the phone browser
with the existing Google OAuth client and `youtube.readonly` scope;
the token is used once to list subscriptions, revoked, and never
sent to or stored by the backend (requires YouTube Data API v3
enabled in the Google project — see docs/AUTH-SOCIAL.md).
Paste channel/playlist links or Takeout subscriptions.csv/OPML
upload remains as fallback. Either way the phone sends each channel
as its own encrypted source config to the TV.

Beyond M3U/Xtream, the phone can add Plex, Jellyfin/Emby, YouTube
(channel/playlist RSS, embed playback), Twitch (embed), legal FAST
HLS/M3U, RSS/podcast feeds and DLNA/NAS ContentDirectory. Configs
(server URL, login, token) travel phone→TV end-to-end encrypted via
the existing relay and live only in the TV encrypted vault; rows
carry `{sourceToken}` placeholders injected at play time. The TV
fetches each source directly and merges titles into the unified
catalogue. Unified UX (0.6.64): every source is categorized into
Live / Movies / Series / Videos (playlist+FAST+Twitch live,
playlist+Plex/Jellyfin movies/series, YouTube/RSS/DLNA videos)
and mixed round-robin across sources in one Home (Live now /
Movies / Series / Videos rails) and one search; provenance is a
small source badge on the card, never a per-source section/rail.
Encrypted phone snapshot carries kind + source type inside the
ciphertext for the same badge/categories on the phone. Backend stores no source metadata, hosts or credentials.
Embed playback (0.6.75): the TV app's local file origin sends no
HTTP Referer, so direct YouTube embeds fail with Error 153 and
Twitch's parent check fails likewise. The TV rewrites embed rows
at play time to a hosted wrapper, `/embed/#v=<id>` /
`#channel=<name>` (fragment only — never sent to the server, so
zero backend metadata holds); `web/embed/index.html` iframes the
player with `referrerpolicy="strict-origin"` from the real https
origin. That mount alone is frameable (no `frame-ancestors` /
`X-Frame-Options`, player-host-only `frame-src`); every other
response stays unframeable + `no-referrer`.
Netflix/HBO-style services have no public API/DRM playback and are
not integrated.
