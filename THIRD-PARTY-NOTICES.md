# Third-party notices

Kanalisto itself is proprietary (see `LICENSE`). This file records the
third-party software Kanalisto depends on, so license obligations stay
clear for store submission and commercial use. Reviewed 2026-12-26
against `backend/package-lock.json` and the shipped clients.

## Bundled in the TV / phone apps

**None.** The LG webOS, Samsung Tizen, PWA and Android clients ship only
Kanalisto code (including the on-device QR encoder and the AI-generated
generic demo artwork created for Kanalisto). The previously bundled
hls.js copy was unused since native-only playback (TV 0.6.34) and was
removed in TV 0.6.68, so no Apache-2.0 attribution is required in the
apps. Do not add vendored libraries without recording them here with
their license text.

## Backend runtime dependencies (npm, server-side only)

Installed from npm at deploy time; not redistributed inside the apps.

| Package | Version (lockfile) | License |
|---|---|---|
| nodemailer | 11.2.0 | MIT-0 |
| pg | 8.23.1 | MIT |
| pg-cloudflare | 1.4.1 | MIT |
| pg-connection-string | 2.14.1 | MIT |
| pg-int8 | 1.0.1 | ISC |
| pg-pool | 3.14.0 | MIT |
| pg-protocol | 1.16.1 | MIT |
| pg-types | 2.2.0 | MIT |
| pgpass | 1.0.5 | MIT |
| postgres-array | 2.0.0 | MIT |
| postgres-bytea | 1.0.1 | MIT |
| postgres-date | 1.0.7 | MIT |
| postgres-interval | 1.2.0 | MIT |
| split2 | 4.2.0 | ISC |
| xtend | 4.0.2 | MIT |

MIT, MIT-0 and ISC are permissive: commercial use is allowed; keep the
copyright/license notices that ship inside each npm package. No
copyleft (GPL/AGPL/LGPL) runtime dependency is used.

## Development-only dependencies

`pg-mem` and its transitive tree (MIT, ISC, BSD-3-Clause `moo`,
CC0-1.0 `railroad-diagrams`, public-domain `jsonify`) are test-only,
never deployed or redistributed with Kanalisto.

## Hosted third-party services (not bundled code)

- **Paddle.js** is loaded at checkout time from Paddle's own CDN
  (`cdn.paddle.com`) under Paddle's terms; it is not copied into this
  repository or the apps. Card data stays with Paddle.
- Google OAuth, Resend, Render and Neon are services used under their
  respective terms; no code from them is bundled.
- YouTube/Twitch embeds and Plex/Jellyfin/Emby/FAST/RSS/DLNA sources
  are the user's own accounts/servers, accessed at runtime; source
  names are used nominatively only, with no logos or endorsement.

## Rule for future changes

Any new dependency or vendored file must be added to this file in the
same change, with name, version and license. Copyleft dependencies
need an explicit owner decision before merging. See `AGENTS.md`.
