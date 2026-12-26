# Kanalisto — reviewer architecture notes (LG / Samsung / Paddle)

Draft for store and payment-provider review. Kanalisto is a **neutral
media player**: a bring-your-own-playlist speed and remote-control tool
for smart TVs. It includes **no channels, movies, series, playlists,
provider links, or recommendations**, and it does not sell or provide
access to any content. Users supply their own playlist from a source
they are entitled to use; Kanalisto only makes that list fast to browse
and play on their own TV.

## What the app does

- TV app (LG webOS / Samsung Tizen) + phone web app (PWA, browser only).
- Phone pairs to TV by QR/code; no playlist typing on the TV.
- The TV downloads, parses, indexes and caches the user's playlist
  **locally on the TV** (LG: native JS service; Samsung: in-app fetch +
  AVPlay). Search/browse run against the local index.
- Video plays directly from the user's source to the TV. Video never
  passes through, and is never proxied or hosted by, Kanalisto servers.
- The phone receives an end-to-end encrypted snapshot of the user's own
  list (encrypted to the phone's key) for search/remote control.

## Zero backend catalogue metadata

The backend stores **no** channel/movie/series names, groups, logos,
posters, stream URLs/templates, provider hostnames/hashes, favourites,
now-playing titles, and never playlist credentials. It stores only:
account data (hashed/encrypted email, provider subject hashes, no stored passwords, admin-only mandatory 2FA),
paired-device records, billing IDs/status from the payment provider,
end-to-end ciphertext relay blobs, and account sync preferences
limited to country/topic/order choices (generic codes/topics only —
no titles, favourites, groups or credentials; duplicated locally on
each device so they restore after reinstall).

Relay is ephemeral and discarded: credential relay ciphertext is wiped
on delivery and deleted on ack/TTL; remote commands delete on ack and
expire unacked in 15 minutes; snapshot chunks delete on phone ack or
24 h TTL. Legacy server catalogues/legacy plaintext preferences/title
trending are deleted by migration; legacy catalogue endpoints return
410 Gone.

## Popularity ("Popular in your list") — opt-in, blinded

- Off by default, server-enforced consent per account/device.
- Clients send only a blinded weekly token:
  `SHA-256(epochKey + ":" + normalizedTitle)`, epoch key rotates weekly.
- Server stores token + decayed day counts only (0.85/day), publishes
  only tokens with at least 5 counted plays, deletes other epochs.
- No title, group, exact timestamp, identity, or IP address is stored
  with, or logged against, a token. Rate limiting uses a keyed HMAC in
  memory only. The app writes no access log.
- The UI is neutral and own-list only: "Popular in your list" renders
  only titles already in the user's own playlist, matched locally.
  Titles outside the user's list never display. Demo data never shows it.

## Paddle compliance explanation (draft)

Kanalisto sells **software functionality only**: a 7-day free trial
(no card), then €7.99/year annual-only, multi-device (all your screens) for the player/remote/sync
features, via Paddle hosted checkout as merchant of record. Card data
never touches Kanalisto; we store only Paddle customer/subscription
IDs, plan, status and period. The subscription buys no content, no
channels, and no access to any third-party service; users must supply
their own playlist and are responsible for their right to use it
(Terms). Marketing, sample data and store assets are fake/generic only
— no real channel names, logos, posters, provider names, or claims of
free/premium content. We do not recommend, link to, or facilitate any
content provider.

Before live payments: registered Finnish business + bank account,
Paddle live approval, final Terms/Privacy/refund and digital-withdrawal
wording, live product/prices/keys/webhook. Sandbox checkout is tested;
live money is not yet enabled.

## DSA / notice-and-action contact (placeholder)

> **TODO before launch:** publish a monitored contact point for
> illegal-content notices under the EU Digital Services Act, e.g.
> `notices@<domain>` (placeholder — domain not yet registered), plus a
> postal contact if required. Kanalisto hosts no user content and no
> catalogue metadata, so notices will normally concern marketing/store
> material or account misuse; acknowledge, assess, act, and reply with
> reasons. Do not launch publicly with this placeholder unfilled.

## Reviewer test playlist (synthetic)

`docs/test-playlist.m3u` is a synthetic playlist with invented channel
names on `example.com`. It exercises pairing, parsing, indexing,
search, favourites and remote control; streams intentionally do not
play (no real content). For playback review, use a playlist the
reviewer is entitled to use, added from the phone browser — reviewers
never need to type credentials on the TV, and Kanalisto staff never
receive playlist credentials.

## Multi-brand behaviour

Each LG/Samsung TV downloads and indexes its own catalogue locally;
the phone encrypts preferences/commands per TV and receives a snapshot
per TV. A new TV requires adding the playlist again, by design: there
is no server catalogue to restore from.
