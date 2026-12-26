# Kanalisto — legal positioning notes

> Internal notes, **not legal advice**. Get a Finnish lawyer to review before
> charging money, submitting to app stores, or signing payment-processor terms.

## Reviewer / payment-provider notes

See `docs/REVIEWER-NOTES.md` for LG/Samsung reviewer architecture
notes, the Paddle compliance explanation (software functionality
only, no content/access sold), the DSA notice-contact placeholder,
and the synthetic reviewer playlist (`docs/test-playlist.m3u`,
invented names, `example.com`, non-playing).

## Positioning (the shield)

Kanalisto is a **bring-your-own-playlist speed tool**:

- It provides **no channels, no streams, and no subscriptions**.
- Video **never goes through the Kanalisto backend**. Playback is from the
  user's playlist source to the user's TV/device; a TV-local helper may
  fetch on the TV itself, but Kanalisto does not host or rebroadcast video.
- It **never shares playlists or accounts between users**. Imported
  catalogues stay on the user's TV/phone only; only invented generic
  sample data is shared as a demo.
- Playlist credentials, provider hostnames **and all catalogue metadata**
  are **not stored by the backend**: no names/groups/logos/templates/
  provider hashes/favourites/now-playing. Sole plaintext exception:
  account sync preferences, allowlisted country/topic/order choices
  only (generic codes/topics, no titles), duplicated on devices.
  Phone<->TV catalogue snapshots, full preferences and play commands
  are end-to-end ciphertext relay only; trending is blinded epoch
  tokens with a >=5
  threshold. Credentials live on the user's TV and are injected locally
  at play time. There is no backend playlist fetch (see `AGENTS.md`).
- Marketing must never suggest Kanalisto gives access to content, recommend
  a playlist provider, help users find pirate providers, or target
  pirate/reseller communities.

## Trademarks and sample data

- **All sample/advertising channel, movie, and series data must be fake and
  generic.** Sample channels use invented names (e.g. "Finland One",
  "Sports One") and `example.com` URLs. They do not play.
- Never use real channel/movie/series names, third-party logos, posters,
  artwork, provider names, provider claims, or screenshots/recordings of a
  real catalogue in advertising, store listings, demos, or tester posts.
- Demo thumbnails are AI-generated generic scenery created for Kanalisto
  (32 unique embedded JPEGs in `js/demo-art.js`, one per demo card, no
  real brands, logos, faces, posters, or provider artwork) and are shown
  only for fake demo data. Demo cards may label the kind of bring-your-own
  source they illustrate (playlist, YouTube, Twitch, Plex, Jellyfin, FAST,
  RSS, DLNA/NAS) nominatively, with invented titles and no logos or
  endorsement implied.
- Do not name competing player apps in advertising or imply endorsement by
  any TV/platform/channel/playlist provider. Compatibility information in
  technical documentation must stay factual and nominative.
- Source-picker tiles use own-drawn generic glyphs on brand-colour
  backgrounds solely to identify the service the user is connecting
  (nominative use); no copied logo artwork, no endorsement implied.
  If a store or brand owner objects, swap that tile for a neutral
  glyph or the official asset under their brand guidelines.
- "Kanalisto" itself is not trademark-cleared; a quick web search found no
  exact conflict, which is not legal clearance.

## Open-source licenses

- Kanalisto code is proprietary (`LICENSE`); the TV/phone apps bundle
  **no third-party code** (unused hls.js removed in TV 0.6.68).
- Backend runtime npm dependencies are permissive only (MIT, MIT-0,
  ISC — `nodemailer`, `pg` tree); dev-only test dependencies are never
  redistributed. Paddle.js is loaded from Paddle's CDN under Paddle's
  terms, never copied in. Full inventory: `THIRD-PARTY-NOTICES.md`,
  reviewed 2026-12-26 against the lockfile. Keep it updated with every
  dependency change; copyleft needs an explicit owner decision.

## User responsibility

Users are responsible for having the rights to any playlist they import and
for complying with their provider's terms and applicable law. Kanalisto does
not verify the source of user playlists and must not encourage infringing use.

## Takedown / contact process (placeholder)

- Contact for rights holders: **[TODO: dedicated email, e.g. legal@DOMAIN]**
- On a credible complaint: acknowledge promptly, investigate, disable the
  specific material/account feature at issue if warranted, and keep records.
- Repeat-infringer policy: **[TODO: define before launch]**

## Privacy / GDPR notes

- Account emails are personal data: collect the minimum, state the purpose,
  allow deletion (`DELETE /auth/me` cascades devices + encrypted blobs),
  and don't sell/share them. No Kanalisto passwords stored (passwordless sign-in),
  session/device tokens only as hashes; never log either.
- There is no Kanalisto account password; playlist password never reaches
  the backend. Keep that distinction explicit in user-facing copy.
- Playlist metadata can reveal viewing interests; therefore it is kept
  device-local / end-to-end encrypted, never server-readable.
- Credentials: never store, never log. See `SECURITY.md` and `PRIVACY.md`.
- Before launch: identify the data controller, lawful basis, retention
  periods, processors/sub-processors (hosting, email, payments), and data
  subject rights process. EU hosting preferred.

## App stores and payment processors

IPTV-adjacent apps get extra scrutiny even when they provide no content.
Expect questions about content rights, playlist sources, and screenshots.
Keep store listings explicit: "No channels included. Bring your own playlist."
Keep every screenshot/demo on invented generic sample data; never capture a real catalogue for marketing. Have this document and the terms /
privacy drafts ready for reviewers.

## Checklist before charging

- [ ] Finnish business registration / toiminimi or company, tax + VAT setup
- [ ] Final Terms of Service and Privacy Policy (lawyer-reviewed, real
      company/contact details filled in — see `TERMS.md`, `PRIVACY.md`)
- [ ] Consumer rights: pricing incl. VAT, renewal/cancellation, refunds,
      14-day withdrawal handling for digital services
- [ ] Payment processor approval (Stripe etc.) with honest product description
- [ ] Domain + trademark search/registration decision
- [ ] Takedown contact live; repeat-infringer policy written
- [ ] GDPR records: controller, processors, retention, deletion process
- [ ] App-store review materials: demo account, generic sample data, rights note
