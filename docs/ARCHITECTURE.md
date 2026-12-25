# Kanalisto architecture — account auth, credential-free pairing + phone remote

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

## Pairing flow

1. TV app → `POST /pairing {deviceName, platform}` → `{deviceId, deviceToken, pairingCode, expiresAt}`.
   Code: 6 chars, unambiguous alphabet, **5-minute expiry, single-use**.
2. TV shows the code big. Signed-in phone/browser companion → Remote tab →
   enter code → `POST /pairing/claim {code, controllerName}` (session token)
   → `{deviceId, controllerToken}`; the TV is linked to that account.
   Claim failures rate-limited (10 per source per 10 min → 429). A device
   owned by another account cannot be re-claimed.
3. Tokens are bearer tokens (`Authorization: Bearer …`); backend stores only
   SHA-256 hashes. Device token ≠ controller token (separate roles).
4. Optional future: encrypted credential relay (phone encrypts to TV public
   key, backend relays ciphertext) — stub only, not implemented; typing
   credentials on the TV once is the current path.

## Remote protocol

| Endpoint | Role | Purpose |
|---|---|---|
| `POST /devices/:id/commands` `{type, channel?}` | session (owner) | enqueue `play/pause/resume/stop/channel_up/channel_down/favourite` |
| `GET /devices/:id/commands?wait=10000` | device | long-poll pending commands (max wait 25 s) |
| `POST /devices/:id/commands/:commandId/ack` | device | acknowledge executed command |
| `POST /devices/:id/state` `{status, nowPlaying, favourites}` | device | report now-playing |
| `GET /devices/:id/state` | session (owner) or device | phone reads TV state |
| `GET /devices` / `DELETE /devices/:id` | session | list / revoke own TVs |
| `POST /auth/register` / `login` / `logout`, `GET`/`DELETE /auth/me` | session for me/logout/delete | account auth (see above) |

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
backend/src/services/             AuthService, OAuthService + providers, PairingService, RemoteService, CatalogueService, mailer stub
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
- **In-memory backend:** restart clears accounts/sessions/devices/private
  catalogues except the public sample (see `docs/DEPLOY-RENDER.md`).
- **TV credential storage:** `localStorage` is plaintext on the TV. Production
  should use platform secure storage where available and warn users.
- **Volume control:** not implemented — TV volume is usually controlled by the
  physical remote/IR and is not reliably exposed to web apps (Tizen/webOS).
  Play/pause/stop/channel/favourite are supported.
- **Auth limits:** no email verification/password reset yet (mailer stub),
  no billing, single active session per account (login rotates), rate
  limits keyed on socket address (needs trusted-proxy handling in prod).
- Sample catalogue is fake (`example.com` path templates) and will not play.
