# Kanalisto — IPTV Cloud Prototype

Validation prototype for Jorge's cloud-cached IPTV player service.
**Prove one thing: huge list in → fast server-side search → tiny filtered playlist out.**

Bring-your-own-playlist accelerator. **No channels are included, no accounts are
shared, and video is never proxied** — streams go provider → TV directly.
All sample data is fake (`example.com` URLs).

Zero dependencies. Node.js ≥ 18 only.

## Run it

```bash
cd iptv-cloud-prototype
node server.js            # http://localhost:3000, sample catalogue auto-loaded
npm test                  # 48 tests, node:test runner
node generate-sample.js   # regenerate sample.m3u (200 fake channels)
```

## Try it

```bash
curl localhost:3000/health
curl localhost:3000/catalogues/sample/groups
curl "localhost:3000/catalogues/sample/search?q=sports&limit=5"

# Filtered playlist of path templates (TV/client adds provider base + credentials locally):
curl "localhost:3000/catalogues/sample/playlist.m3u?group=Sports&limit=50"

# Credential-free ingest: metadata + path templates + hashed provider identity.
# Clients strip credentials/hostname locally first; backend rejects credential fields.
curl -X POST -H 'Content-Type: application/json' -d '{"name":"My catalogue","providerHash":"<sha256-hex>","channels":[{"name":"Sports One","group":"Sports","streamUrlTemplate":"/live/{username}/{password}/42.m3u8"}]}' \
  localhost:3000/catalogues/metadata

# Account auth (Kanalisto account only; playlist credentials never sent):
curl -X POST -H 'Content-Type: application/json' -d '{"email":"you@example.fi","password":"long-enough-1"}' localhost:3000/auth/register
# -> {user, token, expiresAt}; send token as Authorization: Bearer <token>

# Phone-first onboarding (see ../docs/ARCHITECTURE.md): TV registers its
# public key with the pairing code; phone claims, then adds the playlist
# (metadata + credentials encrypted to the TV — ciphertext relay only).
curl -X POST -H 'Content-Type: application/json' -d '{"deviceName":"LG TV","platform":"webos","publicKeyJwk":{...}}' localhost:3000/pairing
curl -X POST -H 'Content-Type: application/json' -H 'Authorization: Bearer <session-token>' -d '{"code":"ABC123"}' localhost:3000/pairing/claim
curl -X POST -H 'Content-Type: application/json' -H 'Authorization: Bearer <session-token>' -d '{"name":"My playlist","providerHash":"<sha256>","channels":[...],"encryptedCredentials":{...}}' localhost:3000/devices/<id>/playlist
```

**Credential-free:** the backend never accepts, stores, or logs playlist
credentials or provider hostnames, and never fetches credentialed playlist
URLs. Raw M3U POST (`POST /catalogues`) is demo-only and stripped to path
templates before storage. SOLID layering is mandatory — see `../AGENTS.md`:
`server.js` composition root, `src/http/routes.js` thin HTTP,
`src/services/*` use-cases, `src/repositories/*` storage interfaces.

## API

| Endpoint | Purpose |
|---|---|
| `GET /` | Phone PWA (sign in, pair, add playlist, remote), same-origin API |
| `GET /` | Public landing page (signed-in browsers go to `/app`) |
| `GET /app` | Phone PWA: sign in, pair TV, add playlist, remote |
| `GET /landing` | Landing page alias |
| `GET /health` | Liveness + catalogue/device counts (public) |
| `POST /auth/register` / `login` / `logout`, `GET`/`DELETE /auth/me` | Account auth; delete cascades devices + private catalogues |
| `POST /catalogues/metadata` | Signed-in credential-free ingest, private to owner |
| `POST /catalogues` | Signed-in raw M3U, demo-only, stripped before storage |
| `GET /catalogues` / `GET /catalogues/:id/groups` | Public demo + own private catalogues / groups |
| `GET /catalogues/:id/search?q=&group=&limit=` | Ranked search (demo public, private owner-only); path templates only |
| `GET /catalogues/:id/playlist.m3u?group=&q=&limit=` | Filtered M3U of path templates, no credentials |
| `POST /pairing` / `POST /pairing/claim` | TV pairing code + public key (5 min, single-use) / signed-in phone claim |
| `POST /devices/:id/playlist` | Phone adds playlist: metadata + encrypted credentials, assigns catalogue to TV |
| `GET /devices/:id/onboarding` / `POST …/onboarding/ready` | TV status poll / ready confirm |
| `POST`/`GET /devices/:id/credential-relay`, `POST …/ack` | Ciphertext relay: upload (owner), single delivery (TV), ack deletes |
| `GET /devices/:id/catalogue` | TV loads assigned catalogue metadata page |
| `GET /devices/:id` / `PUT /devices/:id/public-key` | Owner device view / TV key rotation |
| `GET /devices` / `DELETE /devices/:id` | List / revoke own TVs |
| `POST /devices/:id/commands` | Owner session: play/pause/resume/stop/channel_up/channel_down/favourite |
| `GET /devices/:id/commands?wait=` | TV long-poll for commands |
| `POST /devices/:id/commands/:id/ack` | TV acknowledges command |
| `POST`/`GET /devices/:id/state` | TV reports / phone reads now-playing state |
| `GET /trending?limit=` | Anonymous aggregate play counts (public, title+group only) |
| `POST /trending/play`, `POST /devices/:id/trending/play` | Anonymous play event (session/device, rate-limited, client opt-out) |

## How it works

```
Provider playlist (10k-50k entries, slow on TV)
        |  ingest once per provider, shared by all users on that provider
        v
+-------------------+      normalize + dedupe (tvg-id, else name+group)
| Shared catalogue  |      tokenized in-memory search index
| cache (metadata)  |      stream URLs stored ONLY as templates:
+-------------------+      https://provider/live/{username}/{password}/ch.m3u8
        |
        |  search / groups / filtered playlist request
        v
+-------------------+      inject THIS user's own credentials at
| Dynamic playlist  |----> generation time -> tiny M3U (e.g. 50 channels)
| generator         |      Samsung/LG app loads it in seconds
+-------------------+
        |
        v
TV streams video directly from provider (Azure never touches video)
```

Key design points:

- **Shared:** channel names, groups, logos, tvg-ids, search index — the expensive
  loading/indexing happens once per provider catalogue, not on every TV.
- **Never shared:** accounts and credentials. On ingest, credential-looking URL
  parts (`/live/<user>/<pass>/`, `?username=&password=`) are rewritten to
  `{username}`/`{password}` placeholders. Each user's own credentials are
  injected only when their personal playlist is generated.
- **Search** is tokenized with diacritic folding (`paa` matches `Pää`),
  prefix + substring matching, and simple ranking. Sample search: ~1 ms.

## Mapping to Azure (production)

| Prototype piece | Azure service |
|---|---|
| `server.js` HTTP API | Azure Functions (HTTP triggers) or App Service (Node) |
| In-memory catalogue + index | Azure SQL / Cosmos DB for metadata; index rebuilt in memory per instance, or Azure Cache for Redis later |
| Raw playlist snapshots | Blob Storage (private containers, no public URLs) |
| Per-user credentials | Azure Key Vault + envelope encryption; never in logs, never in URLs |
| Scheduled catalogue refresh | Timer-triggered Function (every 6–24 h per provider) |
| Global low-latency playlist delivery | Azure Front Door / CDN in front of the API |
| Auth + billing | Entra External ID / custom JWT; Stripe for subscriptions |

See `infra/main.bicep` for a deployment skeleton (not deployed; review costs
and security before use).

## Security / positioning notes

- Sell **speed**, not content: "fast player/catalogue accelerator for your own
  playlist". No channels included.
- Never proxy video, never share accounts, never market through pirate sellers.
- Account auth is implemented (scrypt passwords, hash-only sessions, rate
  limits, own-device/catalogue authorization, GDPR account deletion).
  Production must still add: email verification/password reset (mailer
  stub), DB persistence, HTTPS, audit logging without secrets. Playlist
  credentials are never stored server-side — no Key Vault needed for them.
- Playlist URLs contain credentials: treat them as secrets everywhere.

## Intentionally not built yet

Billing, EPG ingestion, favourites sync, web dashboard, email
verification/password reset (mailer interface stub only),
custom Tizen/webOS TV app (Phase 2: true server-side search in a thin client),
Xtream Codes API ingestion, persistence (catalogues live in memory; restart
clears them except the auto-loaded sample).

## Files

```
server.js             HTTP API (zero dependencies)
src/parser.js         M3U parser + credential templatize/inject
src/catalogue.js      Normalize, dedupe, token index, ranked search
src/playlist.js       Dynamic filtered M3U generation
generate-sample.js    Builds sample.m3u (200 fake channels, 5 groups)
sample.m3u            Fake demo catalogue, auto-loaded as id "sample"
test/                 node:test suite (parser, dedupe, search, injection)
infra/main.bicep      Azure deployment skeleton
```
