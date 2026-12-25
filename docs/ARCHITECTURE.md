# Kanalisto architecture — credential-free pairing + phone remote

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
| Playlist username/password | ❌ never | ✅ local only | ❌ never stored |
| Raw M3U playlist | ❌ | transient parse | transient parse |
| Logo URLs (can reveal provider host) | ❌ dropped | local only | local only |
| Pairing/controller tokens | hash only | device token | controller token |
| Favourites, now-playing | channel ids/names only | ✅ | reads state |
| Video | ❌ never proxied | provider → TV direct | — |

Pirate-data mitigation: no raw playlists, no provider hostnames, no
credentials, no user-to-user playlist sharing, private catalogues are
metadata-only, takedown process in `docs/LEGAL.md`. Residual risk: channel
names alone can hint at a package — positioning (speed tool, bring your own
playlist, no marketing to pirate communities) remains essential. Not legal advice.

## Pairing flow

1. TV app → `POST /pairing {deviceName, platform}` → `{deviceId, deviceToken, pairingCode, expiresAt}`.
   Code: 6 chars, unambiguous alphabet, **5-minute expiry, single-use**.
2. TV shows the code big. Phone/browser companion → Remote tab → enter code →
   `POST /pairing/claim {code, controllerName}` → `{deviceId, controllerToken}`.
   Claim failures rate-limited (10 per source per 10 min → 429).
3. Tokens are bearer tokens (`Authorization: Bearer …`); backend stores only
   SHA-256 hashes. Device token ≠ controller token (separate roles).
4. Optional future: encrypted credential relay (phone encrypts to TV public
   key, backend relays ciphertext) — stub only, not implemented; typing
   credentials on the TV once is the current path.

## Remote protocol

| Endpoint | Role | Purpose |
|---|---|---|
| `POST /devices/:id/commands` `{type, channel?}` | controller | enqueue `play/pause/resume/stop/channel_up/channel_down/favourite` |
| `GET /devices/:id/commands?wait=10000` | device | long-poll pending commands (max wait 25 s) |
| `POST /devices/:id/commands/:commandId/ack` | device | acknowledge executed command |
| `POST /devices/:id/state` `{status, nowPlaying, favourites}` | device | report now-playing |
| `GET /devices/:id/state` | either | phone reads TV state |

`play`/`favourite` channel payload: `{id, name, group, streamUrlTemplate}`
(path template only — backend rejects credential fields, absolute URLs, and
non-placeholder Xtream credentials with 400). TV resolves the channel locally
or uses the template, prepends its local provider base, injects its local
credentials, plays provider → TV directly, acks, and reports state.

Catalogue ingest (preferred): client strips credentials + hostname locally,
uploads `POST /catalogues/metadata {name, providerHash, channels:[…templates]}`.
Server-side fetching of credentialed playlist URLs is disabled. Raw M3U POST
remains demo-only and is stripped to path templates before storage.

## Code structure (SOLID — see AGENTS.md)

```
backend/server.js                 composition root only (DI wiring + listen)
backend/src/http/routes.js        thin HTTP layer, no business logic
backend/src/services/             PairingService, RemoteService, CatalogueService
backend/src/repositories/         storage interfaces + in-memory implementations
backend/src/catalogue.js          domain: indexing/ranking, template storage
backend/src/parser.js             M3U parsing, templating, provider hashing
backend/src/validation.js         credential-free payload validation
backend/src/tokens.js             token generation/hashing
apps/tizen, apps/webos            pairing screen, command polling, local injection
apps/pwa                          phone companion: pair, search, tap-to-play, controls
apps/android                      CredentialTemplates extracted; UI in MainActivity
```

## Limitations (prototype)

- **Polling, not push:** TV long-polls (10 s wait + 2 s interval). Production:
  WebSockets/SSE behind `RemoteService`, plus DB persistence with TTLs.
- **In-memory backend:** restart clears devices/catalogues except sample.
- **TV credential storage:** `localStorage` is plaintext on the TV. Production
  should use platform secure storage where available and warn users.
- **Volume control:** not implemented — TV volume is usually controlled by the
  physical remote/IR and is not reliably exposed to web apps (Tizen/webOS).
  Play/pause/stop/channel/favourite are supported.
- **No account auth/billing yet:** pairing tokens are the only auth. Production
  needs user accounts, token revocation/rotation, HTTPS everywhere, and
  per-device rate limits beyond claim failures.
- Sample catalogue is fake (`example.com` path templates) and will not play.
