# AGENTS.md — mandatory engineering rules for Kanalisto

These rules apply to **all** code in this repo, human- or AI-written, no exceptions.
Read this file before changing anything. See also `CONTRIBUTING.md` and
`.github/muse-instructions.md` (same mandate, other tools).

## SOLID — mandatory for everything

1. **Single Responsibility:** one class/module, one reason to change.
   Backend: services (`backend/src/services/`) own use-cases, repositories
   (`backend/src/repositories/`) own storage, `backend/src/http/routes.js`
   is a thin HTTP layer, `backend/server.js` is only the composition root.
   Apps: separate UI, network, player, and storage responsibilities
   (modules/classes per responsibility; single-file TV/PWA apps keep clearly
   delimited sections per responsibility and split files when they grow).
2. **Open/Closed:** extend via new implementations of existing interfaces
   (e.g. a DB repository) instead of modifying working services.
3. **Liskov Substitution:** any repository/storage implementation must honour
   the documented interface contract exactly; services must not know which
   implementation they received.
4. **Interface Segregation:** small, focused interfaces. No client depends on
   methods it does not use.
5. **Dependency Inversion:** depend on interfaces/abstractions, inject
   dependencies (repositories, clock, config) through constructors.
   **No god objects, no service locators, no reaching into globals.**
   External services (storage, network, time) are always injected.

If a change would create a god object, a 500-line function, or business logic
in an HTTP route/UI handler, stop and refactor instead.

## Credential-free rule — non-negotiable

- Backend **never stores or logs** playlist credentials, provider
  hostnames, raw M3U playlists, or video, and never proxies video. **Zero backend catalogue metadata:** no channel/movie/series names,
  groups, tvg-ids, logos, stream templates, provider hashes, favourites,
  or now-playing titles may be stored or logged server-side.
  Catalogue/remote play payloads travel only as end-to-end ciphertext
  relay (phone<->TV public keys, TTL, ack-delete) or stay on the
  user's devices. Sole plaintext exception (2026-12-26): account sync
  preferences, strict allowlist of country/topic/order choices only
  (`defaultCountry`, `visibleCountries`, `countryOrder`,
  `hideOtherCountries`, `hiddenTopics`, `topicOrder` — generic topics,
  never titles/favourites/groups/credentials), duplicated locally on
  phone/TVs, last-write-wins, so they restore after reinstall/re-pair.
  Full preferences stay device-local / encrypted relay. No backend
  playlist fetch. Trending is blinded epoch tokens only (below).
- Credentials + provider base URL live **only on the user's TV/device** and
  are injected locally at play time. Clients strip credentials/hostname
  before any upload; backend validation rejects credential fields, absolute
  stream URLs, and non-placeholder credentials.
- Tokens are stored only as hashes. No secrets in code, tests use fake values.
- Positioning: bring-your-own-playlist speed tool. No channels included, no
  shared accounts, no playlist sharing between users, no video proxying.

## Data minimization / GDPR — non-negotiable

- Emails and OAuth subject ids are stored only as HMAC hashes
  (`DATA_PEPPER`) plus AES-GCM encrypted display copies; all Postgres
  documents are AES-256-GCM encrypted at rest (`DATA_ENCRYPTION_KEY`).
  Production refuses to boot without both. Never log PII; audit logs
  carry event + peppered actor hash only.
- Trending sharing is opt-in, default off, server-enforced consent;
  clients send only blinded epoch tokens (SHA-256 of epoch key +
  normalized title), server stores token/day-counts only, threshold >=5,
  weekly epoch rotation, no title/group/timestamp/identity in aggregate.
- Payment card data must never reach Kanalisto: hosted checkout only
  (Stripe/Paddle), store only customer/subscription IDs (docs/PAYMENTS.md).
- TOTP 2FA is mandatory for **every** account (email + Google):
  sessions without confirmed TOTP are blocked from pair/playlist/
  admin (`403 totp_setup_required`) until setup + recovery codes.
  Lost authenticator = Reset 2FA (password, recovery code, Google
  reauthentication, or single-use 30-min email link confirmed on the
  landing page; old secret/recovery invalidated, audited, setup
  gate returns) — never a disable path. Admin = `ADMIN_EMAILS`
  allowlist, pseudonymous
  lists, audited actions. Facebook login stays disabled/hidden until
  explicitly re-enabled.

## Third-party licenses

- Record every dependency/vendored file in `THIRD-PARTY-NOTICES.md` in
  the same change (name, version, license). Apps bundle no third-party
  code today — keep it that way unless recorded with its license text.
- Permissive licenses (MIT/ISC/BSD/Apache-2.0 with notices) are fine;
  copyleft (GPL/AGPL/LGPL) needs an explicit owner decision first.
- Hosted scripts (e.g. Paddle.js from its CDN) are never copied in.

## Private code

This repository is private and proprietary (see `LICENSE`). Keep it private.
Never paste code, credentials, or user data into public services/issues.

## Testing requirements

- Every behaviour change ships with tests. Backend: `cd backend && npm test`
  must pass (service-level unit tests with injected fakes/clock preferred).
- Credential-free assertions are mandatory for any storage/ingest change:
  stored JSON must contain no username, password, or provider hostname.
- JS syntax-check TV/PWA code (`node --check`); Android must still compile
  via `apps/android/build-apk.sh` (it compiles all of `src/`).
- No test may use real credentials, real provider URLs, or real channel brands
  in sample data (generic fictional names only).

## Style

- Minimal dependencies (backend is zero-dependency Node ≥18; keep it that way
  unless a dependency clearly pays for itself).
- Minimal user-facing text, premium dark UI, app-first (no marketing scroll).
- Document architecture decisions in `docs/ARCHITECTURE.md`; legal positioning
  in `docs/LEGAL.md`.
