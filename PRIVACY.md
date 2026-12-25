# Kanalisto — Privacy Policy (DRAFT)

> **DRAFT — not in force.** Placeholders in [brackets] must be completed and
> this document reviewed before collecting personal data at scale.

Last updated: [TODO: date]
Data controller: [TODO: legal name / business ID / address / contact email]

## What we collect

- **Account email** — to identify your account and contact you about the
  service. Lawful basis: [TODO: consent / contract].
- **Social login identity** (if you use Google/Facebook sign-in): provider
  name, provider account id, and the email the provider shares. Provider
  access tokens are used once to read your profile and then discarded —
  never stored. Unlink any time in your account page.
- **Account password hash** (scrypt, salted) and **session token hashes**
  with expiry — to authenticate you. Plaintext passwords and raw session
  tokens are never stored.
- **Paired devices** (TV name/platform, pairing/controller token hashes,
  now-playing/favourites channel names) — to remote-control your own TVs.
- **Imported playlist metadata** (channel names, groups, stream and logo
  path templates, hashed provider identity) — to provide search and
  filtered playlists. Your catalogue is private to your account. Logo
  hosts are never stored: only the logo path, which your TV/phone
  completes locally. Full logo URLs stay on your device.
- **Anonymous trending counts** (only if "Share trending" is on, the
  default; turn it off in Settings on TV or phone): when you play
  something, the app sends only the title + group. The backend stores
  an aggregate count per normalized title + group per day (7-day
  window) so everyone sees what's popular. No account/device identity,
  credentials, provider hostname, or stream address is stored in the
  aggregate, and counts cannot be traced back to you. Play events are
  rate-limited using a hashed actor key that is never written into the
  aggregate. "Continue watching" and favourites stay on your device /
  your own account and are never shared.
- **Technical logs** — [TODO: what, why, retention].

## What we do not collect

- **Playlist credentials, provider hostnames, and raw playlists are never
  stored or logged by Kanalisto.** The backend stores only path templates
  with `{username}/{password}` placeholders and a hashed provider
  identity; your login stays on your TV.
- **Default path, we never see your link:** if you add a playlist by
  pasting its URL in the browser, the link is encrypted to your TV and
  our server only relays ciphertext. Your TV downloads and reads the
  playlist itself; only channel metadata/templates sync back.
- **One transient fallback, honestly:** on TVs without a native
  Kanalisto service (e.g. Samsung Tizen), our server may download that
  playlist once, so it sees the URL — which may contain your provider
  login — in memory during the download. It then keeps only channel
  metadata/templates, encrypts your login to your TV, and discards the
  URL and login. They are not written to storage or logs. Upload/paste
  the .m3u to avoid even that: your phone parses it locally.
- We do not sell personal data. We do not provide channels or streams.

## Sharing and processors

[TODO: list hosting, email, analytics, and payment processors, their roles,
and data locations. Prefer EU/EEA hosting. No sharing beyond what is needed
to run the service and meet legal obligations.]

## Retention and your rights

Account data is kept until you delete your account: in the app
(Remote → Account → Delete account) or `DELETE /auth/me`, which also
deletes your paired devices and private catalogues. Sessions expire after
7 days. [TODO: retention periods for logs/backups.] You have GDPR rights to access,
correct, delete, restrict, and port your data, and to object or withdraw
consent. Contact: [TODO: privacy email]. You may also complain to the Finnish
Data Protection Ombudsman (tietosuoja.fi).

## Cookies

[TODO: cookies/local storage used, purposes, and consent mechanism if any
non-essential cookies are added.]

## Changes

[TODO: how material changes are notified.]
