# Contributing to Kanalisto

Private, proprietary project. Read `AGENTS.md` first — it is mandatory.
This file repeats the mandate for human contributors.

## SOLID — mandatory for everything

- **Single Responsibility:** one class/module per responsibility. Backend
  services own use-cases, repositories own storage, HTTP routes stay thin,
  `server.js` is only the composition root. Apps separate UI / network /
  player / storage.
- **Open/Closed:** add new implementations of existing interfaces; don't
  modify working services to bolt on behaviour.
- **Liskov Substitution:** implementations must honour their interface
  contract; callers must not care which implementation they got.
- **Interface Segregation:** small focused interfaces only.
- **Dependency Inversion:** depend on abstractions, inject dependencies
  (repositories, clock, config) via constructors. **No god objects.**
  Storage and external services are always behind injected interfaces.

## Credential-free rule

Backend never stores/logs playlist credentials, provider hostnames, raw
playlists, video, or catalogue metadata — ciphertext relay + blinded trending tokens only
only. Default: the TV JS service downloads the playlist natively; the
phone sends the URL encrypted to the TV and the backend never sees it.
Sole exception: fallback backend playlist-URL fetch (Tizen/no TV
service) sees the URL transiently in memory (SSRF-hardened, rate
limited), encrypts credentials to the TV, and discards plaintext;
upload/paste is the other zero-see path.
Credentials live only on the user's TV and are injected locally.
Bring-your-own-playlist only: no channels, no shared accounts, no proxying.

## Private code

Keep this repo and its code private (see `LICENSE`). No public pastes,
issues, or gists with code or user data.

## Testing

- `cd backend && npm test` must pass; add service-level unit tests with
  injected fakes for new behaviour.
- Storage/ingest changes need credential-free assertions (no username,
  password, or hostname in stored data).
- `node --check` TV/PWA JS; Android builds via `apps/android/build-apk.sh`.
- Fake sample data only — generic fictional channel names, `example.com`.
