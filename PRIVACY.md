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
- **Imported playlist metadata** (channel names, groups, stream path
  templates, hashed provider identity) — to provide search and filtered
  playlists. Your catalogue is private to your account.
- **Technical logs** — [TODO: what, why, retention].

## What we do not collect

- **Playlist credentials are never sent to or stored by Kanalisto.** They
  stay on your TV/device; the backend stores only path templates with
  `{username}/{password}` placeholders and a hashed provider identity.
  Provider hostnames and raw playlists are not stored either.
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
