# Muse instructions — Kanalisto

Follow `AGENTS.md` (mandatory) and `CONTRIBUTING.md`. Summary:

## SOLID — mandatory for everything
- Single Responsibility: services = use-cases, repositories = storage,
  HTTP routes thin, `backend/server.js` = composition root only.
  Apps separate UI / network / player / storage.
- Open/Closed: new implementations of existing interfaces over modifying
  working code.
- Liskov Substitution: implementations honour interface contracts exactly.
- Interface Segregation: small, focused interfaces.
- Dependency Inversion: inject dependencies (repositories, clock, config)
  via constructors; depend on abstractions. **No god objects.**
  Storage/external services always behind injected interfaces.

## Credential-free rule
Backend never receives/stores/logs playlist credentials, provider hostnames,
raw M3U playlists, or video. Metadata + stream path templates
(`/live/{username}/{password}/…`) + hashed provider identity only.
Credentials live only on the user's TV, injected locally at play time.
Bring-your-own-playlist: no channels included, no shared accounts, no proxying.
Tokens stored only as hashes; no secrets in code.

## Private code
Private proprietary repo (see `LICENSE`). Keep code and user data private.

## Testing
- `cd backend && npm test` must pass; add service-level unit tests with
  injected fakes/clock for new behaviour.
- Credential-free assertions required for storage/ingest changes.
- `node --check` TV/PWA JS; Android builds via `apps/android/build-apk.sh`.
- Generic fictional sample data only (`example.com`), never real brands,
  credentials, or provider URLs.
