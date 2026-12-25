# Kanalisto — legal positioning notes

> Internal notes, **not legal advice**. Get a Finnish lawyer to review before
> charging money, submitting to app stores, or signing payment-processor terms.

## Positioning (the shield)

Kanalisto is a **bring-your-own-playlist speed tool**:

- It provides **no channels, no streams, and no subscriptions**.
- It **never proxies video**. Streams go directly from the user's own
  provider to the user's device.
- It **never shares playlists or accounts between users**. Uploaded
  catalogues are private to their uploader; only generic sample data is shared.
- Playlist **credentials and provider hostnames never reach the backend**:
  clients strip them locally, the backend stores only channel metadata,
  stream path templates, and a hashed provider identity, and rejects
  credential-bearing payloads. Credentials live only on the user's TV and
  are injected locally at play time. (Earlier wording: credentials stripped
  to placeholders on import and never stored in the shared cache; a user's
  own credentials are injected only
  into a playlist generated for that user.
- Marketing must never suggest Kanalisto gives access to content, help users
  find pirate providers, or target pirate/reseller communities.

## Trademarks and sample data

- Sample channels use **generic invented names** (e.g. "Finland One",
  "Sports One") and `example.com` URLs. They do not play.
- Do not use third-party channel logos, artwork, or branding in the product,
  store listings, screenshots, or ads.
- Naming compatible third-party apps (e.g. "works with your TV's playlist
  app") should stay factual/nominative and must not imply endorsement.
- "Kanalisto" itself is not trademark-cleared; a quick web search found no
  exact conflict, which is not legal clearance.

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
  allow deletion (`DELETE /auth/me` cascades devices + private catalogues),
  and don't sell/share them. Passwords stored only as scrypt hashes,
  session/device tokens only as hashes; never log either.
- Kanalisto account password ≠ playlist password: the latter never reaches
  the backend. Keep that distinction explicit in user-facing copy.
- Playlist metadata can reveal viewing interests; treat imported catalogues
  as private user data with access control and deletion.
- Credentials: never store, never log. See `SECURITY.md` and `PRIVACY.md`.
- Before launch: identify the data controller, lawful basis, retention
  periods, processors/sub-processors (hosting, email, payments), and data
  subject rights process. EU hosting preferred.

## App stores and payment processors

IPTV-adjacent apps get extra scrutiny even when they provide no content.
Expect questions about content rights, playlist sources, and screenshots.
Keep store listings explicit: "No channels included. Bring your own playlist."
Keep sample data generic in screenshots. Have this document and the terms /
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
