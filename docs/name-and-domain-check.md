# Name + domain check — cloud-cached IPTV player accelerator

Checked 2026-12-25. Jorge's constraint: **free only, pay nothing now.** So the recommendation is a fully free subdomain + free hosting path. Domains below are checked for later, only if revenue exists. Nothing was purchased and no accounts were created.

Product reminder: bring-your-own-playlist player/accelerator for Samsung/LG TVs, centrally cached/indexed channel catalogue, fast search/loading. Sell speed, not content. Previous name **Zaplist** is dropped: zaplist.com is parked/for sale and zaplist.app is taken.

## Recommended #1: Kanalisto

- **Why:** *kanava* (Finnish for channel, shortened to kana-) + *list*. Says exactly what it does, pronounces cleanly in Finnish and internationally (kah-nah-LIS-to), no content-provider implication, not trademark-y.
- **Domains (RDAP 404 = likely available):** kanalisto.com, kanalisto.app, kanalisto.tv, kanalisto.fi — all four returned 404.
- **Conflict check:** web search found no exact-match company/app/trademark for "Kanalisto" (results were unrelated CANAL+ marks). This is a quick search, not legal clearance.
- **Free address now:** try `kanalisto.pages.dev` (Cloudflare Pages) or `kanalisto.netlify.app` — subdomain availability is first-come and can only be confirmed when creating the free project.

## Top 5

| Rank | Name | Meaning / feel | .com | .app | .tv | .fi | Conflicts found | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | **Kanalisto** | kanava + list, Finnish-friendly | 404 | 404 | 404 | 404 | None exact | **Pick this** |
| 2 | Kanalzip | kanal (channel FI/DE) + zip (speed) | 404 | 404 | 404 | 404 | None exact | Strong, more "speed" |
| 3 | Listazip | lista (list FI/PT/ES) + zip | 404 | 404 | 404 | 404 | None exact | International, clear |
| 4 | Kanazap | kana + zap, short (7 letters) | 404 | 404 | 404 | 404 | None exact | Punchy, a bit playful |
| 5 | Tellylist | telly + list, plain English | 404 | 404 | 404 | 404 | None exact | Clear, but "telly" is British-flavoured |

Reserve: **Kanaluna** (all four TLDs 404) if a softer brand is wanted; "luna" adds moon confusion, hence reserve only.

Excluded despite free domains: **TellyZap** (.com/.app/.tv/.fi all 404) — a TV-guide Android app already used that exact name (2009-era, XDA/boards.ie), same category, avoid.

RDAP status key: **404 = no registration record, likely available; 200 = registered.** A 404 is not a guarantee: a name can still be premium-priced, reserved, or taken between check and registration. .io could not be verified reliably from this machine (registry RDAP returned 403; rdap.org returned 404 even for google.io), so .io is **not** claimed either way. DNS was not used as evidence (this VM returns synthetic answers).

## The free path now (€0)

### Landing page (static) — free forever options

| Option | Free address | Free forever? | Limits / catch |
|---|---|---|---|
| **Cloudflare Pages** ⭐ | `kanalisto.pages.dev` (project name you choose) | Yes, Free plan | Static requests free/unlimited; 500 builds/mo; 20,000 files; 25 MiB/file. No non-commercial rule found. Best pick. |
| Netlify | `kanalisto.netlify.app` (site name you choose, if free) | Yes, Free plan | Credit-based limits on deploys/bandwidth in current plans; check at signup. |
| Vercel | `kanalisto.vercel.app` | Yes, Hobby plan | Hobby is for non-commercial/personal use — risky once selling. Avoid for the business. |
| GitHub Pages | `<username>.github.io/<repo>` | Yes | Address carries your GitHub username, not the brand; fine as a mirror. |
| Azure Static Web Apps | `<generated-name>.azurestaticapps.net` | Yes, Free plan | 100 GB bandwidth/mo per subscription, 250 MB/app, no SLA; labelled hobby/personal; Azure account needs a card for identity; default hostname is generated, you don't pick the exact subdomain. |

### Backend (Node prototype) — free options

| Option | Free address | Free forever vs trial | Limits / catch |
|---|---|---|---|
| **Render free web service** ⭐ | `kanalisto.onrender.com` | Free tier (not a trial) | 512 MB RAM, 750 instance-hours/mo; **sleeps after 15 min idle, wake ~1 min** — first TV playlist load after idle will be slow; filesystem ephemeral; free Postgres expires after 30 days (don't rely on it). Good enough for tester validation. |
| Azure App Service F1 | `kanalisto.azurewebsites.net` | Free tier (not a trial) | Shared compute, **60 CPU-minutes/day**, 1 GB RAM/storage, no custom domain, no SLA; app suspended until midnight UTC if CPU quota is burned. Azure account needs card/phone. |
| Azure Functions Consumption | `*.azurewebsites.net` | Monthly free grant | 1M executions + 400k GB-s free/mo, but needs a storage account and a paid-type subscription — small accidental charges are possible. Not "zero risk" free. |
| Azure Container Apps Consumption | generated `*.azurecontainerapps.io` | Monthly free grant | First 180k vCPU-s, 360k GiB-s, 2M requests free/mo per subscription. Same Azure card caveat. |
| Railway | `*.up.railway.app` | Trial + tiny free credit | $5 one-time trial (30 days), then ~$1/mo credit — won't keep a service up all month. Not a real free tier for this. |
| Fly.io | `*.fly.dev` | Trial, then card-gated free allowance | $1/7-day no-card trial; $5/mo recurring credit needs a card and crossing $5 bills the whole month. Avoid under free-only rule. |

**Recommended €0 stack:** Cloudflare Pages for the landing page (`kanalisto.pages.dev`) + Render free web service for the Node backend (`kanalisto.onrender.com`). No card, no domain purchase. Accept the Render sleep/wake delay during validation; it is the price of free. If Jorge already has an Azure account and doesn't mind the card-on-file, App Service F1 avoids the 1-minute wake but caps CPU at 60 min/day.

Free-forever vs trial, plainly: Cloudflare Pages, Netlify Free, GitHub Pages, Azure SWA Free, Render free, App Service F1 = ongoing free tiers with limits. Railway trial credit and Fly.io trial = time/credit-limited trials, not free forever. Azure's $200/30-day new-account credit is a trial — do not build the plan on it.

## Optional later (only when revenue exists)

Estimated registration prices (general-knowledge estimates, **not live quotes**): .com ~€10–15/yr, .app ~€14–20/yr, .tv ~€25–40/yr, .fi ~€10–20/yr, .io ~€30–45/yr. Registrar options: Cloudflare Registrar (at-cost, no .fi), Porkbun, Namecheap; for .fi a Finnish registrar such as Louhi, Domainkeskus or Zoner. If Kanalisto earns money, buy **kanalisto.com** first, add kanalisto.fi if Finnish users matter, and point both at the same free hosting (Cloudflare Pages and Render both accept custom domains on free plans; App Service F1 does not).

## Full candidate results (64 names checked)

Batch 1 — every .com registered; best .app/.tv availability shown:
zapora, kanalo, listaro, zappio, telora, listiva, listora, kanora, guidora, listivo (.tv/.fi free; .com/.app taken) · kanavo, zapivo, guidaro, zipguide, listzip, zapguide, guidezap, listlane, kanalist, flickora, guidevo, turbolist, swiftguide (.app/.tv/.fi free; .com taken) · kanalia, flicklist (.app/.fi free; .com/.tv taken) · channelo (.fi only) · zaplane (.tv/.fi free; .com/.app taken) · tellylist (all free — top 5 above).

Batch 2 — .com free (404 on .com/.app/.tv/.fi unless noted):
kanalisto, guidelisto, tellyzap (excluded, prior TV-guide app), kanazap, listazip, zipkanal, kanalzip, kanalelo, zapuna, kanaluna, kanalova, kanaliko, listavel, zapavel, guidavel.
.com taken in batch 2: listazap, zappora, listavia, zapvia, kanavia, telvia, listelo, zapelo, guidelo, listuna, listari (also .fi taken), zapari, guidari, listova, zapova, telova, listiko, zapiko, velisto, kanavel, kanalix.

Method: RDAP over HTTPS with retries — Verisign (.com), Google Registry (.app), nic.tv (.tv), Traficom rdap.fi (.fi); endpoints validated against known-registered (google.* = 200) and known-nonexistent (404) names before the run. Unknown/error codes were rechecked; final table above reflects rechecked values.

## Next step

Create the free Cloudflare Pages project named **kanalisto** and the free Render web service named **kanalisto**, deploy the existing landing page and Node prototype, and test the playlist URL on Jorge's TV. Spend: €0. Buy kanalisto.com only after testers prove willingness to pay.
