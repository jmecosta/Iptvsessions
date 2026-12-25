# Social login — Google setup (Facebook disabled/hidden for now)

> Facebook provider code is retained but disabled/hidden: it is not
> listed by `GET /auth/providers`, its UI is removed, and begin/callback
> return 404 until re-enabled in `OAuthService.enabledProviders`.

Code is done. Buttons stay disabled until Jorge creates the provider apps
and sets env vars. No secrets in repo, ever.

How it works: PWA → `GET /auth/oauth/:provider/start` → provider login →
`GET /auth/oauth/:provider/callback` (state + PKCE for Google) → backend
exchanges code, reads profile, discards provider token → redirect to
frontend with a one-time code → PWA `POST /auth/oauth/exchange` → normal
Kanalisto session. Verified-email (Google) auto-links to an existing
account; Facebook email is unverified, so sign in with password first and
link from the account page. Unlink in account page (blocked if it is your
only sign-in method).

## Env vars (Render dashboard → Environment, or local shell)

```
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
FACEBOOK_CLIENT_ID=
FACEBOOK_CLIENT_SECRET=
OAUTH_REDIRECT_BASE=https://kanalisto.onrender.com
OAUTH_FRONTEND_URL=https://your-pwa-origin.example
```

- `OAUTH_REDIRECT_BASE` = public backend base. Redirect URIs are
  `$OAUTH_REDIRECT_BASE/auth/oauth/google/callback` and
  `$OAUTH_REDIRECT_BASE/auth/oauth/facebook/callback`.
- `OAUTH_FRONTEND_URL` = where the browser lands after login (PWA origin).
  Defaults to `OAUTH_REDIRECT_BASE` if unset.
- Local dev: `OAUTH_REDIRECT_BASE=http://localhost:3000`,
  `OAUTH_FRONTEND_URL=http://localhost:8080` (wherever the PWA is served).

## Google (free)

1. console.cloud.google.com → create/select project "Kanalisto".
2. APIs & Services → OAuth consent screen: External, app name Kanalisto,
   support email, developer email. Scopes: `openid`, `email` (minimized, no profile)
   (non-sensitive; no Google verification review needed for these).
   While in Testing mode only listed test users can sign in — click
   **Publish app** for everyone.
3. APIs & Services → Credentials → Create credentials → OAuth client ID →
   Web application.
4. Authorized redirect URIs — add each environment you use:
   - `http://localhost:3000/auth/oauth/google/callback`
   - `https://kanalisto.onrender.com/auth/oauth/google/callback`
   - `https://api.yourdomain.example/auth/oauth/google/callback` (later)
5. Copy Client ID + Client secret into env vars above. Redeploy/restart.
6. Consent screen needs a privacy policy URL + homepage once public:
   use the Kanalisto site + `PRIVACY.md` hosted page.

## Facebook (free, review needed for public)

1. developers.facebook.com → My Apps → Create App → type "Consumer" /
   use case "Authenticate and request data from users with Facebook Login".
2. Add product **Facebook Login** → Settings:
   - Valid OAuth Redirect URIs:
     - `http://localhost:3000/auth/oauth/facebook/callback`
     - `https://kanalisto.onrender.com/auth/oauth/facebook/callback`
     - custom domain variant later
   - Client OAuth Login: Yes. Web OAuth Login: Yes.
3. Settings → Basic: App ID = `FACEBOOK_CLIENT_ID`,
   App Secret = `FACEBOOK_CLIENT_SECRET`. Add **Privacy Policy URL**
   (required) and app icon/category.
4. Roles → add yourself/testers. In **Development mode** only
   admins/developers/testers can log in.
5. Public: App Review → request `email` + `public_profile` (usually
   standard access, but Meta may require screencast + privacy policy),
   then switch app to **Live mode**. Until then Facebook button works
   only for testers — that is Meta's gate, not a code problem.

## Verify

1. `curl https://kanalisto.onrender.com/auth/providers`
   → both `"enabled": true`.
2. Open PWA → Continue with Google → consent → back signed in.
3. Account page shows linked provider; unlink works (set a password
   first if it is your only sign-in method).

## Notes / limits

- Provider access tokens are never stored; only provider + subject id,
  email, timestamps (`IdentityRepository`).
- Facebook may return no email (user declined / phone-only account):
  sign-in then fails with a clear message; use Google or password.
- In-memory storage: Render restart/sleep wipes accounts + identities
  until a real database lands (same limit as password auth).
