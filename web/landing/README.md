# Kanalisto — validation landing page

Single self-contained static page. No external dependencies, fonts, or images.
Purpose: validate demand and willingness to pay for the cloud-cached IPTV
player accelerator before/while the backend prototype is built.

Product name chosen: **Kanalisto** (kanava = channel in Finnish + list).
Runners-up: Kanalzip, Listazip, Kanazap, Tellylist. Old working name was
Zaplist — dropped because zaplist.com is parked for sale and zaplist.app
is taken. Kanalisto .com/.app/.tv/.fi were all free at the RDAP check on
2026-12-25 (see `../name-and-domain-check.md`); buy later, from revenue.

## Open it

Just open the file in a browser:

- Double-click `index.html`, or
- `xdg-open index.html` (Linux) / `open index.html` (macOS)

Everything works offline, including the signup form demo (client-side only —
it validates the email and shows a thank-you state; **no data is sent**).

## Deploy it free

Recommended: **Cloudflare Pages direct upload** → `kanalisto.pages.dev`
(free plan, free SSL, no card). Full step-by-step for the landing page
AND the backend prototype is in `../DEPLOY-FREE.md`. Alternatives:
Netlify (`*.netlify.app`), GitHub Pages.

## Before collecting real emails

The form currently sends nothing. For real signups add a form backend:

- Netlify Forms (free tier): add `netlify` attribute to the form.
- Azure: a small Azure Function + Table/Cosmos storage, or a form service
  (e.g. Formspree/Buttondown) — check their free tiers and GDPR terms.
- Add a privacy notice + consent wording (EU/GDPR): what you collect (email),
  why (tester invites), how long you keep it, how to unsubscribe/delete.

## What to measure in validation

- **Conversion:** visitors → tester signups (target: enough for 10–20 testers).
- **Willingness to pay:** replies/survey on €7.99/year annual-only; ask
  testers directly after they feel the speed difference.
- **Problem intensity:** playlist size, TV model, current load/search time
  (ask in the invite email or a 3-question form).
- **Source quality:** which community/channel brought signups that actually
  show up to test.

Success signal from the MVP plan: a ~30,000-entry list that takes ~a minute
on the TV becomes a filtered list loading in seconds, and 10–20 testers say
they'd pay ~€20/year. If not, don't build the TV app yet.

## Positioning guardrails (keep on the page)

- Sell speed, not content. No channels included.
- Bring your own playlist/subscription; credentials stay the user's.
- No stream proxying, no shared accounts.
- Pricing and before/after numbers are marked as planned/illustrative until
  tester data replaces them.
