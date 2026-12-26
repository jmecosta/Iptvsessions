# Kanalisto — Privacy Policy (DRAFT)

> **DRAFT — not in force.** Complete [brackets] and get legal review
> before public launch. Engineering controls below are implemented;
> legal text still needs a controller identity and contact.

Last updated: 2026-12-26 (draft)
Data controller: [TODO: legal name / business ID / address / privacy email]

## Privacy & Data Handling

### 1. Local-only media processing

Kanalisto is designed to keep your media configuration on your devices.
Playlists, stream URLs, playback credentials, channel/movie/series lists
and guide metadata are downloaded, indexed and stored locally on your TV;
an encrypted snapshot may be stored locally on your phone. Credentials are
encrypted on your devices and are never sent to, stored on, or accessed by
our servers in plaintext. All video playback connects directly between
your chosen provider and your TV — Kanalisto does not host or proxy video.

### 2. Ephemeral QR pairing relay

When you pair a phone with your TV using a QR code or pairing code, your
playlist configuration is encrypted end-to-end on your device before
transmission. Our pairing relay only passes this encrypted ciphertext
temporarily to complete the handshake, then discards it on delivery,
acknowledgement or expiry. We cannot decrypt pairing payloads and do not
log their contents. The same ciphertext-only rule applies to encrypted
catalogue snapshots, preferences and remote play commands.

### 3. Optional "Popular in your list" (opt-in)

Kanalisto includes an optional popularity feature that surfaces popular
items strictly within your own locally loaded playlist.

- **Consent (ePrivacy & GDPR):** disabled by default. It only activates
  if you explicitly turn on "Share anonymous popularity" in the app, and
  you can withdraw consent at any time in the same place. The server
  enforces the consent flag on your account/device before accepting a
  token.
- **Blinded rotating tokens:** when enabled, the app submits a
  cryptographically blinded weekly token derived from a normalized title.
  The stored aggregate contains only the token and per-day counts — no
  title, group, stream URL, provider, account/device identifier, IP
  address or exact play timestamp. (The request itself is authenticated
  so consent and rate limits can be enforced; identity is not stored with
  the aggregate.)
- **Threshold & decay:** nothing is shown below 5 counted plays, scores
  decay daily, epochs rotate weekly and old-epoch tokens are deleted.
  Tokens are matched locally on your device against the playlist you
  already have loaded; titles outside your list never display.
- **No correlation logging:** the app writes no access log and does not
  retain IP addresses or timing-correlation logs for the trending
  endpoint. Host/platform log retention must still be minimized before
  launch [TODO: confirm host setting].

### 4. Account data we do keep

To run accounts, pairing, security and billing entitlement, the backend
stores only the following account/device data (database documents are
AES-256-GCM encrypted at rest):

- account id, email lookup HMAC hash + AES-GCM encrypted email display
  copy, email-verified flag, account creation and last-login times;
- sign-in provider subject-id HMACs (Google/Apple/Microsoft/GitHub) — no
  Kanalisto password is accepted or stored; email magic-link tokens
  are single-use, HMAC-hashed, 15-minute expiry
  hash (Google sign-in; provider tokens are discarded);
- optional 2FA state (mandatory for admins): AES-GCM encrypted TOTP
  secret, recovery-code
  hashes, and hashed single-use confirmation/reset tokens with expiry;
- hashed session, device and controller tokens; paired TV name,
  platform, creation/last-seen times, onboarding status and TV/phone
  public keys used for end-to-end encryption;
- your popularity-sharing consent flags (account and per TV);
- **sync preferences (country/topic/order only):** your default/visible
  country codes, country order, hide-other-countries flag, hidden
  generic topics and topic order — stored so these choices sync
  between your phone and TVs and restore after reinstall/re-pair.
  Every device also keeps its own local duplicate. This record never
  contains channel/movie/series titles, favourites, provider groups,
  playlist URLs or credentials; those stay on your devices (full
  preferences travel only as end-to-end ciphertext). Included in
  data export; deleted with your account;
- trial/subscription entitlement: plan, trial end, and — when Paddle
  billing is used — Paddle customer/subscription IDs, subscription
  status, current period end and last webhook event id;
- encrypted relay ciphertext (pairing, snapshot, preferences, commands)
  only until delivery/acknowledgement/expiry as described below;
- security audit events with timestamp, outcome and a peppered actor
  hash — no email, IP address, token or title.

We do **not** store playlist credentials, provider hostnames, raw
playlists, catalogue metadata (names, groups, logos, templates,
favourites, now-playing), or video. The only preferences stored in
plaintext are the country/topic/order sync choices listed above.

### 5. Payments & licensing (Paddle)

Paid licences are processed by Paddle acting as merchant of record when
billing is enabled. We do not collect, process, or store payment card
details. Billing, tax, or contact information you provide during Paddle
checkout is governed by Paddle's privacy policy; Kanalisto stores only
the entitlement fields listed above.

### 6. Contact & data rights

For privacy inquiries, data-protection questions, or GDPR requests
relating to your account or licensing records, contact
[TODO: privacy@yourdomain.com]. Export and account deletion are also
available in the app (see "Your rights" below).

## Implementation detail

- **Email is never stored in plaintext.** Accounts store an
  HMAC-SHA256 lookup hash of the email (keyed by a server-side pepper
  that is not in the database) plus an AES-256-GCM encrypted display
  copy. A database leak alone does not reveal email addresses.
- **Provider sign-in (Google/Apple/Microsoft/GitHub):** only the provider
  subject id, stored as an HMAC hash, and the encrypted email display
  copy. Provider access/id tokens are used once and discarded. Scopes
  are minimized (`openid email`, Microsoft adds `profile`).
- **No Kanalisto passwords** are accepted or stored (legacy hashes
  were deleted). Email magic-link tokens are single-use, HMAC-hashed,
  15-minute expiry. **Session/device/pairing tokens**
  are stored hash-only. **2FA secrets** are AES-GCM encrypted;
  recovery codes are HMAC hashes, shown once. Email-confirmation
  tokens are hashed, single-use, 24h expiry.
- **All database documents are AES-256-GCM encrypted at rest**
  (app-level, key in server env only): accounts, devices (incl. TV
  names), encrypted preference/snapshot relay ciphertext, blinded
  trending tokens, relays. No catalogue metadata documents exist.
- **Playlist credentials, provider hostnames, raw playlists and video
  are never stored or logged — and neither is catalogue metadata**
  (channel/movie/series names, groups, logos, stream templates,
  provider identity, favourites, now-playing). The playlist URL/import
  is encrypted to your TV; the TV downloads/parses/indexes locally.
  Phone catalogue snapshots, full preferences and play commands pass
  through the server only as end-to-end ciphertext (TTL, deleted on
  acknowledgement). Legacy server catalogues, legacy plaintext
  preferences and title trending are deleted on migration; the
  allowlisted country/topic/order sync preferences are the sole
  plaintext preference record (AES-GCM encrypted at rest like every
  database document).
- **Trending is opt-in (default off).** If you enable "Share
  anonymous popularity", your device sends only a blinded token (hash of a weekly
  epoch key + normalized title); the server stores token + per-day
  counts only, shows nothing below 5 counted plays, rotates the epoch
  weekly and deletes old-epoch tokens. No title, group, exact time or
  identity is stored in the aggregate. Residual risk: someone with the
  epoch key and a guessed title list could test guesses against top
  tokens, so epoch keys are authenticated-only and short-lived.
- **No payment card data ever touches Kanalisto** (docs/PAYMENTS.md):
  billing is Paddle hosted checkout; we store only Paddle
  customer/subscription IDs, plan/status/period and trial fields.
- **Audit logs contain no PII**: event name, timestamp, peppered
  actor hash, outcome. No email/IP/token/URL/channel titles.
- **No IP/log correlation**: the app writes no access log, never logs
  IP addresses, and never joins host/platform logs to trending tokens
  or relay blobs. Trending rate limiting is a keyed HMAC held in memory
  only and never receives IP addresses. Host log retention must be set
  to the minimum available before launch [TODO: confirm host setting].
- **Ephemeral relay discard**: credential-relay ciphertext is wiped
  from storage on delivery and the record deleted on ack/TTL; remote
  commands are deleted on ack and expire unacked after 15 minutes;
  snapshot chunks are deleted on phone ack or after 24 h. Encrypted
  preferences persist only as ciphertext until replaced/deleted.
- **Neutral, own-list popularity UI**: "Popular in your list" is
  matched on your device against your own playlist only; titles
  outside your list never display, and demo data never shows it.
- **Two-factor authentication (TOTP) is optional for regular
  accounts and required for admins**; recovery codes are stored
  hash-only. Resetting 2FA (lost authenticator) requires a recovery
  code, provider reauthentication, or an email link, invalidates the
  old secret/codes, and is audited. **Admin access**
  is an email allowlist, shows
  pseudonymous accounts (no plaintext emails), and every admin
  action is audited.

## Lawful bases

Account/device data, country/topic/order sync preferences and
ciphertext relay: contract (providing the service).
Trending sharing: consent (opt-in, withdraw in Settings).
Security/audit logs: legitimate interests. [TODO: confirm with counsel]

## Subprocessors (set EU regions where offered)

| Processor | Purpose | Data | Region guidance |
|---|---|---|---|
| Render | app hosting | encrypted DB docs in transit, logs | choose EU (Frankfurt) |
| Neon | Postgres | AES-GCM ciphertext documents | EU (Frankfurt, eu-central-1) |
| Google | sign-in (optional) | subject id + email at login | Google terms |
| Resend or SMTP provider | confirmation email (if configured) | email address + link | choose EU region |
| Paddle | hosted checkout / merchant of record | card data goes to Paddle, never us; we receive customer/subscription IDs + status | Paddle terms |

No sale of personal data. No advertising trackers.

## Retention

Account/devices: until you delete them. Sessions: 7 days. Pairing
codes: 5 min. Credential relays: minutes, ciphertext wiped on delivery, deleted
on ack/TTL. Remote commands: deleted on ack, expire unacked in 15 min. Encrypted
preference blobs: until replaced/deleted. Sync preferences
(country/topic/order only): until replaced or account deleted. Encrypted catalogue
snapshot chunks: max 24h, deleted on phone acknowledgement. Blinded
trending tokens: current weekly epoch only. Audit/host logs:
[TODO: set, e.g. 30 days]. Backups: [TODO: processor retention;
deletions propagate on backup rotation].

## Your rights

- **Export**: Account → Export my data, or `GET /auth/me/export`
  (JSON; excludes secrets and anonymous trending).
- **Delete**: Account → Delete account, or `DELETE /auth/me` —
  cascades devices, encrypted blobs/preferences, sync preferences,
  identities, sessions.
- Access/correction/restriction/objection/portability and consent
  withdrawal: [TODO: privacy email]. Response within one month.
- Complaint: Finnish Data Protection Ombudsman (tietosuoja.fi).

## Breach process

On suspected personal-data breach: contain (rotate
`DATA_PEPPER`/`DATA_ENCRYPTION_KEY` per docs/PERSISTENCE.md, revoke
sessions), assess scope from audit logs, notify the supervisory
authority within 72 hours if required (GDPR Art. 33), notify affected
users without undue delay if high risk (Art. 34), record the incident.

## Cookies / local storage

No tracking cookies. The app stores your session token, pairing and
preferences in browser local storage (strictly necessary).

## Changes

Material changes notified in-app/email before taking effect. [TODO]
