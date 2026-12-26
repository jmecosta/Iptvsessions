# Passwordless sign-in — Google primary, Apple, Microsoft, GitHub, magic link

Kanalisto stores **no account passwords**. There is no password signup,
login, or reset (`POST /auth/register|login|password-reset/request`
answer `410 passwordless`). Legacy password hashes from before this
change are deleted on boot; those accounts keep working via a linked
provider or a magic link to the same email.

Sign-in methods, in UI order:

1. **Google** (primary, already configured in production).
2. **Apple** (Sign in with Apple, web).
3. **Microsoft** (Entra ID, personal + work/school accounts).
4. **GitHub** (OAuth App, scopes `read:user user:email`; private
   profile emails resolved via `/user/emails`, only a primary+verified
   address auto-links to an existing account).
5. **Email magic link** (secondary, below the provider buttons) — 15-minute single-use link, hashed at rest,
   confirm-tap required (mail scanners prefetch), creates the account
   on first confirm. Needs the mailer (`RESEND_API_KEY` + `MAIL_FROM`).

How OAuth works: PWA → `GET /auth/oauth/:provider/start` → provider →
`GET|POST /auth/oauth/:provider/callback` (state + nonce; PKCE S256 for
Google/Microsoft/GitHub; Apple uses `form_post`) → backend exchanges the code,
verifies the id_token where applicable (Apple/Microsoft JWKS RS256,
iss/aud/exp/nonce), reads the profile, discards provider tokens →
redirect to frontend with a one-time code → PWA
`POST /auth/oauth/exchange` → normal Kanalisto session. Only provider +
subject-id HMAC + encrypted email + timestamps are stored.
Verified-email provider sign-in auto-links to an existing account;
unverified-email providers (e.g. Microsoft without `xms_edov`) must be
linked from a signed-in session. Unlinking the last provider is safe:
the account email remains as a magic-link method.

## Two-factor (reconsidered)

Kanalisto TOTP is **optional for regular accounts** — Google/Apple/
Microsoft bring their own MFA and magic link proves mailbox control.
It is **mandatory for admins** (`ADMIN_EMAILS`): admins without TOTP
hit the setup gate and admin routes answer `403 totp_setup_required`.
If a regular account enables TOTP it is still required at sign-in;
they can turn it off with a current/recovery code, or reset it via
recovery code, provider reauthentication, or email link (after reset
a regular account is simply 2FA-off; an admin must set up again).

## Env vars (Render dashboard → Environment; no secrets in repo)

```
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
APPLE_CLIENT_ID=          # Services ID, e.g. com.kanalisto.web
APPLE_TEAM_ID=            # 10-char Apple Developer Team ID
APPLE_KEY_ID=             # Sign in with Apple key ID
APPLE_PRIVATE_KEY=        # .p8 contents; literal \n escapes accepted
MICROSOFT_CLIENT_ID=      # Entra app (client) ID
MICROSOFT_CLIENT_SECRET=
MICROSOFT_TENANT=common    # common | organizations | consumers | tenant GUID
GITHUB_CLIENT_ID=          # GitHub OAuth App client ID
GITHUB_CLIENT_SECRET=<redacted>
OAUTH_REDIRECT_BASE=https://kanalisto.onrender.com
OAUTH_FRONTEND_URL=https://kanalisto.onrender.com
RESEND_API_KEY=           # magic link + 2FA reset email
MAIL_FROM=
```

Redirect URIs (add each environment you use):

- `https://kanalisto.onrender.com/auth/oauth/google/callback`
- `https://kanalisto.onrender.com/auth/oauth/apple/callback`
- `https://kanalisto.onrender.com/auth/oauth/microsoft/callback`
- `https://kanalisto.onrender.com/auth/oauth/github/callback`
- `http://localhost:3000/auth/oauth/<provider>/callback` (local dev;
  Apple requires https + a verified domain, so no localhost Apple)

Buttons stay disabled until that provider's vars exist
(`GET /auth/providers` reports `enabled` per provider +
`magicLinkEnabled`).

## Google (free, already live)

console.cloud.google.com → OAuth consent screen (External, scopes
`openid email`) → Credentials → OAuth client ID (Web) → redirect URI
above → env vars. Publish the consent screen for everyone.

### One-click YouTube subscriptions (same Google client)

Playlist tab → YouTube → **Connect YouTube** uses Google Identity
Services in the browser with this same OAuth client and the
`https://www.googleapis.com/auth/youtube.readonly` scope. The access
token exists only in the phone browser, is used once to list the
user's subscriptions (`subscriptions.list?mine=true`), is revoked
immediately, and is **never sent to or stored by the Kanalisto
backend** (the backend only exposes the public client ID via
`GET /auth/providers`). Subscribed channels are sent to the TV as
ordinary source configs, end-to-end encrypted via the relay.

One-time Google Cloud setup for this to work:

1. **Enable the YouTube Data API v3** in the same Google Cloud
   project: console.cloud.google.com → APIs & Services → Library →
   "YouTube Data API v3" → Enable. (Until then the app shows a clear
   "not enabled" message and paste-links still works.)
2. Same OAuth client → **Authorized JavaScript origins** must include
   `https://kanalisto.onrender.com` (and the real domain later;
   `http://localhost:3000` for local dev).
3. OAuth consent screen → add scope
   `https://www.googleapis.com/auth/youtube.readonly`. This is a
   sensitive scope: while the consent screen is in Testing, only
   test users can grant it; public use may need Google verification.

## GitHub (free)

github.com → Settings → Developer settings → OAuth Apps → New OAuth
App: Homepage `https://kanalisto.onrender.com`, Authorization
callback URL `https://kanalisto.onrender.com/auth/oauth/github/callback`
→ copy Client ID, generate a client secret → Render env
`GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`. One callback URL per
OAuth App, so local dev needs a second app pointing at localhost.

## Twitch followed channels (free, optional)

Sources tab → Twitch → **Connect Twitch** uses Twitch's **device
code grant flow** in the phone browser with scope
`user:read:follows`. This is required: Kanalisto's Twitch app is a
**public client**, and Twitch limits public clients to the device
code flow (implicit grant is rejected for them — that mismatch is
why Connect Twitch never worked before 0.6.92). Flow: phone POSTs
`id.twitch.tv/oauth2/device`, shows an **Approve on Twitch** link
(`verification_uri`, user code embedded) plus the copyable code,
polls `/oauth2/token` (`authorization_pending` / `slow_down` /
`expired_token` / `access_denied`), validates the token
(`GET /oauth2/validate`, `Authorization: OAuth <token>`), then reads
`helix/users`, `helix/channels/followed` and
`helix/streams/followed` (cursor pagination, `first=100`) plus
batched `helix/users?id=…` profile images. The token is revoked and
discarded after the one sync — **never sent to or stored by the
Kanalisto backend** (the backend only exposes the public client ID
via `GET /auth/providers` → `sourceConnect.twitchClientId`).
Channels (live first, with profile/live metadata) go to the TV as
ordinary source configs, end-to-end encrypted via the relay;
reconnecting prunes unfollowed channels. Playback uses the hosted
`/embed/#channel=…` wrapper, which sets Twitch's required
`parent=<embedding hostname>` dynamically.

One-time setup: dev.twitch.tv/console → Register Your Application
→ Client Type **Public** (no secret exists or is needed; device flow
needs no redirect URI — the previously registered
`https://kanalisto.onrender.com/` redirect is harmless to keep) →
copy the **Client ID** into Render env `TWITCH_CLIENT_ID`. Until
then the button explains and paste-names still works.

Plex (PIN/link) and Jellyfin (Quick Connect) need no Kanalisto-side
registration at all: the phone talks to plex.tv / the user's own
server directly, and only the resulting source config travels
encrypted to the TV.

## Apple ($99/year Apple Developer Program required)

1. developer.apple.com → Certificates, Identifiers & Profiles →
   Identifiers → register an **App ID** with Sign in with Apple, then a
   **Services ID** (this is `APPLE_CLIENT_ID`) → configure Sign in with
   Apple: primary App ID, domain `kanalisto.onrender.com` (later the
   real domain), return URL = Apple callback above. Apple verifies
   domain ownership with a file/association — a custom domain makes
   this much easier; until then the Apple button can stay disabled.
2. Keys → create a key with Sign in with Apple → download the `.p8`
   once. `APPLE_KEY_ID` = key ID, `APPLE_TEAM_ID` = Team ID,
   `APPLE_PRIVATE_KEY` = `.p8` file contents.
3. Note: Apple may return a private-relay email and only shares
   name/email on first consent; the account is keyed by subject id.

## Microsoft (free)

portal.azure.com → Microsoft Entra ID → App registrations → New:
supported account types "personal + work/school" (= `common`), redirect
URI (Web) = Microsoft callback above → Certificates & secrets → client
secret → env vars. API permissions: `openid email profile` (delegated,
no admin consent for these).

## Reviewer / store test account

No Kanalisto password exists to hand over. Give reviewers either:

- a dedicated **Google test account** (credentials shared through the
  store console's review notes; that account's password is Google's,
  not stored by Kanalisto), pre-paired with the synthetic test
  playlist (`docs/test-playlist.m3u`), or
- a **magic link**: reviewer enters an email they control in the app
  and taps the link — no pre-created account needed.

Reviewer account must not be in `ADMIN_EMAILS` (admins require TOTP
setup, which reviewers should not have to do).

## Verify

1. `curl https://kanalisto.onrender.com/auth/providers` → enabled flags.
2. PWA → Continue with Google/Apple/Microsoft/GitHub → back signed in;
   or email → magic link → confirm → signed in.
3. Account page shows linked providers; link/unlink works.
