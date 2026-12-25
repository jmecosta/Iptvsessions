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
npm test                  # 16 tests, node:test runner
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

# Pairing + phone remote (see ../docs/ARCHITECTURE.md):
curl -X POST -H 'Content-Type: application/json' -d '{"deviceName":"LG TV","platform":"webos"}' localhost:3000/pairing
curl -X POST -H 'Content-Type: application/json' -d '{"code":"ABC123"}' localhost:3000/pairing/claim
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
| `GET /health` | Liveness + catalogue/device counts |
| `POST /catalogues/metadata` | Credential-free ingest (metadata + path templates + providerHash) |
| `POST /catalogues` | Raw M3U, demo-only, stripped before storage |
| `GET /catalogues` / `GET /catalogues/:id/groups` | List catalogues / groups |
| `GET /catalogues/:id/search?q=&group=&limit=` | Ranked search; results carry path templates only |
| `GET /catalogues/:id/playlist.m3u?group=&q=&limit=` | Filtered M3U of path templates, no credentials |
| `POST /pairing` / `POST /pairing/claim` | TV pairing code (5 min, single-use) / phone claim |
| `POST /devices/:id/commands` | Controller: play/pause/resume/stop/channel_up/channel_down/favourite |
| `GET /devices/:id/commands?wait=` | TV long-poll for commands |
| `POST /devices/:id/commands/:id/ack` | TV acknowledges command |
| `POST`/`GET /devices/:id/state` | TV reports / phone reads now-playing state |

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
- Production must add: authentication, rate limiting, per-user encrypted
  credential storage (Key Vault), GDPR data deletion, audit logging without
  secrets, and abuse controls on playlist-URL fetching (SSRF protection).
- Playlist URLs contain credentials: treat them as secrets everywhere.

## Intentionally not built yet

Auth/accounts, billing, EPG ingestion, favourites sync, web dashboard,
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
