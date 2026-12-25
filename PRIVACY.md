# Kanalisto — Privacy Policy (DRAFT)

> **DRAFT — not in force.** Complete [brackets] and get legal review
> before public launch. Engineering controls below are implemented;
> legal text still needs a controller identity and contact.

Last updated: 2026-12-25 (draft)
Data controller: [TODO: legal name / business ID / address / privacy email]

## Data minimization by design

- **Email is never stored in plaintext.** Accounts store an
  HMAC-SHA256 lookup hash of the email (keyed by a server-side pepper
  that is not in the database) plus an AES-256-GCM encrypted display
  copy. A database leak alone does not reveal email addresses.
- **Google sign-in:** only the Google account subject id, stored as an
  HMAC hash, and the encrypted email display copy. Provider access
  tokens are used once and discarded. Scope is `openid email` only —
  no profile/name. Google accounts are email-verified by Google.
  Facebook login is disabled/hidden; no Facebook data is collected.
- **Passwords** are scrypt hashes. **Session/device/pairing tokens**
  are stored hash-only. **2FA secrets** are AES-GCM encrypted;
  recovery codes are HMAC hashes, shown once. Email-confirmation
  tokens are hashed, single-use, 24h expiry.
- **All database documents are AES-256-GCM encrypted at rest**
  (app-level, key in server env only): accounts, devices (incl. TV
  names), catalogues (channel metadata + path templates),
  preferences, trending aggregates, relays.
- **Playlist credentials, provider hostnames, raw playlists and video
  are never stored or logged.** Default flow: the playlist URL is
  encrypted to your TV; the TV downloads/parses it and syncs only
  metadata + `{username}/{password}` path templates. One transient
  fallback (TVs without a native service): the server downloads the
  playlist once in memory, keeps metadata only, encrypts your login
  to the TV, discards the URL/login. Upload/paste avoids even that.
- **Trending is opt-in (default off).** If you enable "Share
  trending", play events send only title + group; the server stores
  anonymous per-day aggregate counts (7-day window), no identity.
- **No payment card data ever touches Kanalisto** (docs/PAYMENTS.md):
  future billing is hosted checkout (Stripe/Paddle); we would store
  only processor customer/subscription IDs and plan status.
- **Audit logs contain no PII**: event name, timestamp, peppered
  actor hash, outcome. No email/IP/token/URL/channel titles.
- **Two-factor authentication (TOTP) is required for every
  account**; recovery codes are stored hash-only. Resetting 2FA
  (lost authenticator) requires password, a recovery code, or
  Google reauthentication, invalidates the old secret/codes, and
  is audited. **Admin access**
  is an email allowlist, shows
  pseudonymous accounts (no plaintext emails), and every admin
  action is audited.

## Lawful bases

Account/device/catalogue data: contract (providing the service).
Trending sharing: consent (opt-in, withdraw in Settings).
Security/audit logs: legitimate interests. [TODO: confirm with counsel]

## Subprocessors (set EU regions where offered)

| Processor | Purpose | Data | Region guidance |
|---|---|---|---|
| Render | app hosting | encrypted DB docs in transit, logs | choose EU (Frankfurt) |
| Neon | Postgres | AES-GCM ciphertext documents | EU (Frankfurt, eu-central-1) |
| Google | sign-in (optional) | subject id + email at login | Google terms |
| Resend or SMTP provider | confirmation email (if configured) | email address + link | choose EU region |
| Stripe/Paddle (future) | hosted checkout | card data goes to them, never us | — |

No sale of personal data. No advertising trackers.

## Retention

Account/catalogue/preferences: until you delete them. Sessions: 7
days. Pairing codes: 5 min. Credential relays: minutes, deleted on
ack. Trending aggregates: 7-day rolling window. Audit/host logs:
[TODO: set, e.g. 30 days]. Backups: [TODO: processor retention;
deletions propagate on backup rotation].

## Your rights

- **Export**: Account → Export my data, or `GET /auth/me/export`
  (JSON; excludes secrets and anonymous trending).
- **Delete**: Account → Delete account, or `DELETE /auth/me` —
  cascades devices, catalogues, preferences, identities, sessions.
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
