# Persistence — accounts & data survive restarts (Postgres)

Without a database the backend is **in-memory**: every Render restart/sleep
wipes accounts, sessions, paired TVs, encrypted blobs and trending tokens,
so users keep having to create a new account and re-pair. Setting
`DATABASE_URL` switches storage to Postgres behind the same repository
interfaces; nothing else changes.

What is stored: Kanalisto users (passwordless — no password hashes), session token
hashes, devices + pairing codes, OAuth identities, encrypted credential
relays, encrypted preference/snapshot blobs (ciphertext only, snapshot
TTL 24h), blinded trending tokens (token + day counts, weekly epoch,
threshold >=5), and account sync preferences (allowlisted
country/topic/order subset only). **Zero catalogue metadata:** playlist
credentials, provider hostnames, channel/movie/series
names/groups/logos/templates, provider hashes, favourites and
now-playing are **never** stored (see `docs/ARCHITECTURE.md`). Legacy
`catalogues`, legacy plaintext `preferences` and title-based
`trending` rows are deleted on first boot of the zero-metadata build.

Tables are created automatically at boot (`CREATE TABLE IF NOT EXISTS`):
`users`, `sessions`, `devices`, `pairing_codes`, `claim_failures`,
`trending` (blinded tokens), `oauth_identities`, `credential_relays`,
`encrypted_blobs`, `sync_preferences` (country/topic/order subset).
Legacy
`catalogues` rows are deleted by migration. Check it worked: `GET /health` returns
`"storage": "postgres"` (vs `"memory"`).

## Free setup: Neon Postgres + Render (5 minutes, $0)

1. Go to <https://neon.tech> → sign up (GitHub/Google login works, free
   plan, no card).
2. Create a project, e.g. `kanalisto`, region closest to the Render
   service (EU/Frankfurt if Render is in Frankfurt).
3. On the project dashboard, copy the **connection string**. It looks like
   `postgresql://user:password@ep-xxxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`
   — keep the `?sslmode=require` part.
4. Render dashboard → the `kanalisto` service → **Environment** →
   **Add Environment Variable**: key `DATABASE_URL`, value = the Neon
   connection string. Save (this triggers a redeploy).
5. After deploy, open `https://kanalisto.onrender.com/health` and confirm
   `"storage":"postgres"`. Register an account, restart/redeploy the
   service, and log in again with the same account to verify.

**Never commit the connection string** — it contains the database
password. It lives only in Render's environment (and Neon's dashboard).
`render.yaml` declares `DATABASE_URL` with `sync: false` so Blueprint
syncs never overwrite or expose it.

## Notes

- Neon free tier: 0.5 GB storage, compute sleeps when idle and wakes on
  first query (a second or two). No catalogues are stored; only transient
  encrypted snapshot chunks (deleted on ack / 24h TTL) use space.
- If `DATABASE_URL` is set but unreachable, the server exits with a clear
  log line instead of silently falling back to memory (which would lose
  new accounts). Fix the URL in Render and redeploy.
- Local dev: leave `DATABASE_URL` unset for in-memory, or point it at a
  local Postgres (`postgresql://localhost:5432/kanalisto` — TLS is
  auto-disabled for localhost).
- Backups/exports are Neon's job (dashboard → branches/backups on paid
  plans); on free tier, the data is small enough to re-create by
  re-pairing TVs, but accounts would need re-registering if Neon data is
  lost — export periodically if that matters.


## Data-protection env vars (required in production)

The server **refuses to boot in production** without both (set in
Render → Environment, never commit):

| Var | Value |
|---|---|
| `DATA_PEPPER` | 32+ random chars. Keys email/subject/source HMAC hashes. |
| `DATA_ENCRYPTION_KEY` | 32-byte base64/hex. AES-256-GCM for all DB documents. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `ADMIN_EMAILS` | Comma-separated admin allowlist (hashed at boot). TOTP 2FA is optional for users, mandatory for admins. |
| `RESEND_API_KEY` + `MAIL_FROM` | Email confirmation + 2FA reset email via Resend (or `SMTP_URL` + `MAIL_FROM`). Unverified limits apply once configured; without it, Send reset email returns a clear 503. |

**Losing `DATA_ENCRYPTION_KEY` = database is unreadable ciphertext.**
Back it up in a password manager. Losing/changing `DATA_PEPPER`
breaks email/subject lookup hashes (accounts cannot be found).

**Key rotation:** set `DATA_ENCRYPTION_KEY` to the new key and
`DATA_ENCRYPTION_KEY_PREVIOUS` to the old key (comma-separated for
several). Rows decrypt with either and re-encrypt with the new key on
write/load-migration; remove the previous key after a full rewrite
(e.g. after all rows have been touched or a maintenance re-save).

**Migration:** pre-hardening plaintext email/subject rows are transformed
and re-encrypted on first boot; legacy catalogues/legacy plaintext
preferences/title trending are deleted. Legacy accounts are grandfathered as
email-verified.

**EU region:** create Neon + Render in EU/Frankfurt. Keep the
database and app in the EEA; document any change in PRIVACY.md.

## Uninstall / reinstall (TV)

webOS clears the app's localStorage/IndexedDB on uninstall, but the
jailed JS service data dir (`/media/internal/kanalisto`, encrypted
catalogue/credentials/logos) is not removed by the OS. The service
therefore binds its data to an install ID kept in app localStorage:
on first ping after a reinstall the ID differs and the service wipes
all playlist/user data (catalogue, credentials, logos, profiles,
caches, key) before answering. Upgrades keep localStorage and data.
Settings → reset also wipes everything immediately. Samsung has no
native service; its data is in app storage cleared on uninstall.
