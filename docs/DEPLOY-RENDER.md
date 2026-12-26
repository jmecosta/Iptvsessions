# Deploy Kanalisto backend on Render (free)

One-click-ish via the Blueprint in `render.yaml` at the repo root. No code
changes needed: the backend is zero-dependency Node, binds `0.0.0.0:$PORT`
(PORT injected by Render), and `GET /health` works unauthenticated.

## Exact clicks

1. Go to [dashboard.render.com](https://dashboard.render.com) and sign in
   (create the free account yourself if you don't have one).
2. **New** (top right) → **Blueprint**.
3. **Connect GitHub** if prompted, and give Render access to the **private**
   repo `jmecosta/Iptvsessions` (only that repo).
4. Select `jmecosta/Iptvsessions`. Render reads `render.yaml` and shows one
   service: **kanalisto**, free plan, **no root directory** (builds from repo
   root so `apps/pwa/` + `web/landing/` ship with `backend/`).
5. Optional: social login env vars per `docs/AUTH-SOCIAL.md`
   (`OAUTH_REDIRECT_BASE=https://kanalisto.onrender.com`,
   `OAUTH_FRONTEND_URL=https://kanalisto.onrender.com/`). The phone PWA is
   same-origin, so no CORS origin setup is needed for it.
6. Click **Apply**. First deploy takes a few minutes.
7. Expected URL: **https://kanalisto.onrender.com** (if the name is taken,
   Render appends a suffix — use whatever URL the dashboard shows).
8. Verify: open `https://kanalisto.onrender.com/health` → `{"status":"ok",…}`,
   then **https://kanalisto.onrender.com/** — public landing; **/app** is the phone app
   (sign in → pair TV → add playlist → remote), API same-origin.
   Landing alias: `/landing`. Demo search: `/catalogues/sample/search?q=sports`.

> **Existing service created with Root Directory = `backend`?** A Blueprint
> sync should clear it; if `/` 404s after deploy, open the service →
> Settings → clear **Root Directory**, confirm Build Command
> `node backend/scripts/generate-pwa-icons.js && cd backend && npm install --omit=dev`
> and Start Command `cd backend && npm start`, then Manual Deploy.
> PWA icons are generated in the build because binary PNGs do not travel
> in the text snapshot sync to GitHub.

## Free-tier limits — read this

- **Sleep/wake:** free web services spin down after ~15 minutes idle. The
  first request after that takes ~1 minute to wake. TV long-polling keeps it
  awake while a TV is paired and polling, but the first pairing/search of
  the day will feel slow.
- **In-memory data resets:** accounts, sessions, devices, and private
  catalogues are stored in memory in this prototype. Every restart, deploy,
  or sleep/wake cycle **wipes them** (the generic sample catalogue reseeds).
  Users would need to register/pair again. Fine for tester validation;
  production needs a real database behind the repository interfaces.
- 750 free instance-hours/month, 512 MB RAM — plenty for metadata-only
  traffic (video never goes through the backend).

## Apps are already pointed at it — nothing to type

Every client has `https://kanalisto.onrender.com` **baked in**
(`apps/*/js/config.js`, Android `TvCompanion.DEFAULT_API_BASE`). Users never
enter a server/API URL. **This one Blueprint deploy is the only step that
makes the baked URL live.** If Render assigns a different hostname (name
taken), update the config constants in one commit — do not make users type
it. An advanced override exists in app Settings for development only.

First run after deploy: open the TV app (pairing code appears) → phone
browser **https://kanalisto.onrender.com/** → sign in → Remote → enter
code → Add playlist. Install it from there (Install app) for the home
screen. While the free
tier wakes, apps show "Connecting… / Waking server…" and retry.

## Later (with revenue)

Paid instance (no sleep), managed Postgres/Redis behind the existing
repository interfaces, custom domain, `ALLOWED_ORIGINS` locked to the real
web origin, HTTPS everywhere (Render provides TLS on its domain already).
