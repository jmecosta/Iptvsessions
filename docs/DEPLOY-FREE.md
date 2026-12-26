# Kanalisto — free deployment (€0)

Goal: landing page live at `kanalisto.pages.dev`, backend prototype live at
`kanalisto.onrender.com`, total cost **€0**. No domain purchase, no card.
Buy `kanalisto.com` later, from revenue (it was free at the RDAP check on
2026-12-25; see `name-and-domain-check.md`).

Packages ready to upload:

- `kanalisto-landing.zip` — landing page (`index.html` + README)
- `kanalisto-prototype.zip` — backend prototype (Node, zero dependencies)

What Jorge must do himself: create the two free accounts below and click
through the dashboards (accounts can't be created for you). Everything else
— code, zips, commands, settings — is ready in this file.

---

## 1) Landing page → Cloudflare Pages (`kanalisto.pages.dev`)

1. Go to <https://dash.cloudflare.com/sign-up> and create a free account
   (email + password; no card).
2. In the dashboard: **Workers & Pages → Create → Pages → Upload assets**.
3. Project name: `kanalisto` → this gives `https://kanalisto.pages.dev`.
   If the name is taken, use `kanalisto-tv` or `getkanalisto` (subdomain
   availability is first-come, only confirmable at creation).
4. Upload `kanalisto-landing.zip` (or drag the `landing-page` folder).
   `index.html` must be at the root of the upload — it is, in the zip.
5. Click **Deploy site**. Done in under a minute; free SSL included.

Limits: free plan, unlimited static requests, 500 builds/month — far more
than validation needs. Note: the tester signup form is client-side only
(validates + thank-you, sends nothing). Add a real form backend + GDPR
consent wording before collecting real emails (see `landing-page/README.md`).

To update later: Workers & Pages → kanalisto → Create deployment → upload
the new zip.

## 2) Backend prototype → Render free web service

Render deploys from a Git repo (no direct zip upload for web services), so
the prototype first goes into a free GitHub repo:

1. Create free accounts: <https://github.com/signup> and
   <https://render.com> (sign up with GitHub — easiest).
2. On GitHub: **New repository** → name `kanalisto-prototype` → create.
   Then **uploading an existing file** link → drag in the *contents* of the
   unzipped `kanalisto-prototype.zip` (server.js, package.json, src/, …)
   → Commit. (Or `git init && git add . && git commit && git push` if you
   prefer the terminal.)
3. On Render: **New → Web Service** → connect the `kanalisto-prototype`
   repo. Settings:
   - Name: `kanalisto` → gives `https://kanalisto.onrender.com`
     (if taken: `kanalisto-api`)
   - Runtime: **Node**
   - Build command: `npm install` (zero dependencies; finishes instantly)
   - Start command: `npm start` (runs `node server.js`)
   - Instance type: **Free**
   - Environment variables: none needed. Render sets `PORT` automatically
     and `server.js` already reads `process.env.PORT` and binds `0.0.0.0`
     (verified locally with a custom PORT). Optional: `NODE_VERSION=20`.
4. **Create Web Service** → wait for the first deploy → open
   `https://kanalisto.onrender.com/health` → should return
   `{"status":"ok","catalogues":1,...}` (sample catalogue auto-loaded).

### Free-tier limits (know these before testing)

- **Sleeps after ~15 min idle**; next request wakes it in **~1 minute**.
  First TV load after idle will feel slow — that's Render, not Kanalisto.
  Wake it first by opening `/health` in a browser before a demo.
- 512 MB RAM, 750 free hours/month (enough for one always-on-ish service).
- **In-memory only:** catalogues you ingest are lost on sleep/restart; only
  the fake sample catalogue reloads. Re-ingest your playlist after a wake.
  Persistence (database) is a post-validation step.
- No auth yet: anyone with the URL can use the API. Fine for a private
  test with fake/sample data; do not put real customer credentials in it.

## 3) Test the playlist URL on your TV

1. Wake the backend: open `https://kanalisto.onrender.com/health`.
2. Ingest your real playlist once (from your computer; replace the file
   and name). Your credentials in stream URLs are rewritten to
   placeholders on ingest and never stored — but the playlist file itself
   is a secret, keep it off public repos:

   ```bash
   curl -X POST -H 'Content-Type: text/plain' --data-binary @my-playlist.m3u \
     "https://kanalisto.onrender.com/catalogues?name=MyProvider"
   ```

   Note the returned catalogue `id` (e.g. `cat-1`).
3. Build your small filtered playlist URL, e.g. one group, 100 channels,
   with **your own** provider credentials injected at generation time:

   ```
   https://kanalisto.onrender.com/catalogues/cat-1/playlist.m3u?group=Finland&limit=100&username=YOURS&password=YOURS
   ```

   ⚠️ Credentials in a URL can end up in logs/history. Acceptable for a
   personal test over HTTPS; production must use proper auth + encrypted
   credential storage (see prototype README). Never share this URL.
4. On the TV, in Smart IPTV / IBO Player / SS IPTV, add that URL as a
   playlist (same place you'd paste a provider M3U URL). Compare load and
   search time vs your full 20–30k list. That before/after number is the
   validation result.
5. Quick sanity check without a TV:
   `https://kanalisto.onrender.com/catalogues/sample/search?q=euro`
   and `.../catalogues/sample/playlist.m3u?group=Sports&limit=50`.

## 4) Who does what

**Ready now (no action needed):** renamed Kanalisto landing page +
prototype, both zipped; server verified on `process.env.PORT`; 6/6 tests
pass; free-tier settings above.

**Jorge does himself (~10 min):** create free Cloudflare, GitHub and
Render accounts; upload landing zip to Cloudflare Pages; put prototype in
a GitHub repo and connect it on Render; ingest his playlist and paste the
filtered URL into his TV app.

**Later, only with revenue:** buy `kanalisto.com` (~€10–15/yr estimate),
point it at the same free hosting; add auth, database persistence, Stripe
billing (no monthly fee, % per sale).

## Positioning guardrails

Sell speed, not content. No channels included, bring your own playlist,
no stream proxying, no shared accounts. Video streams provider → TV
directly; Kanalisto caches/indexes catalogues only on user devices, zero backend catalogue metadata.
