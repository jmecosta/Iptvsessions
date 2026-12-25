# Kanalisto — Samsung Tizen TV app

Thin TV client for Kanalisto, the cloud-cached IPTV playlist accelerator.
**Bring your own playlist. No channels included, no shared accounts, no video proxying** — streams go provider → TV directly.

First launch is the pair screen only: a big code, no typing on the TV, no
server URL to enter (backend baked in, `js/config.js`). Sign in on your phone,
enter the code, add your playlist there — the TV decrypts its login locally
and loads your channels. Demo catalogue = 200 clearly fake channels
(`example.com` URLs) that will not play, behind a secondary button.

## Playlist loading on Tizen (fallback path)

Samsung Tizen web apps have no packaged Node JS-service equivalent
(unlike LG webOS `com.kanalisto.app.service`, which downloads/parses
the playlist natively on the TV). A native Tizen service would need a
separate native app + partner privileges. So on Tizen the playlist is
loaded via the fallback paths: phone upload/paste (phone parses,
zero-see) or backend transient fetch (`POST /devices/:id/playlist/fetch`,
SSRF-hardened, plaintext discarded, never stored/logged). The TV still
stores credentials locally and plays streams provider → TV directly.

## Project layout

```
config.xml          Tizen TV widget config (app id KanalistoApp.Kanalisto, internet + tv.inputdevice privileges)
index.html          UI shell
css/style.css       1920×1080 dark theme, big text, focus states
js/app.js           D-pad navigation, onboarding poll, search w/ timing, player, settings
js/config.js        baked-in backend URL (users never type it)
js/crypto-relay.js  TV keypair + decrypt one-time credential relay (WebCrypto)
js/sample-data.js   200 fake sample channels (Finland/Sports/Movies/News/Kids)
images/icon.png     512×512 icon
```

Settings has demo/reset plus a hidden advanced API override for development
only; the built-in server is used automatically.

## Install free on your Samsung TV (developer mode sideload)

1. Install **Tizen Studio** (free) on your computer: https://developer.tizen.org/development/tizen-studio/download — include the **TV Extensions** / Samsung Certificate Extension during install.
2. On the TV: open **Apps**, press **1 2 3 4 5** on the remote to open Developer Mode, turn it **On**, enter your computer's IP address, restart the TV.
3. In Tizen Studio: **Tools → Device Manager**, connect to the TV's IP. Create a **Samsung certificate** (Tools → Certificate Manager) — required to install on a real TV; the author certificate is free with a Samsung account.
4. Import this folder as a Tizen project (File → Import → Tizen → Tizen Project), right-click → **Run As → Tizen Web Application** with the TV selected. The app installs and launches on the TV.
5. Developer Mode installs expire (historically ~30 days / after restart cycles) — re-run from Tizen Studio to reinstall. This is normal for sideloading, not a bug.

## Package a .wgt

A `.wgt` is a zip with `config.xml` at the root:

```bash
cd tizen
zip -r ../kanalisto-tizen.wgt config.xml index.html css js images
```

A prebuilt unsigned package is at `../kanalisto-tizen.wgt`. Note: a real TV requires a **signed** package (author + distributor certificate from Tizen Studio) — the unsigned .wgt is for structure/inspection and emulator use; sign it in Tizen Studio (Project → Build Signed Package) before installing on hardware.

## Samsung TV store submission (outline)

1. Register as a seller at **Samsung TV Seller Office** (seller.samsungapps.com) — free to register (estimate; verify current terms).
2. Create the app, upload the signed `.wgt`, screenshots (1920×1080), description, privacy policy URL, content rating questionnaire.
3. Samsung QA tests on real TV models (several model years); IPTV player apps face extra scrutiny — positioning must stay "bring-your-own-playlist player, no content provided", with a demo playlist for reviewers that contains no pirated content.
4. Fees: seller registration has historically been free; Samsung takes a revenue share on paid apps/in-app purchases (commonly cited ~30%, **estimate — verify in Seller Office**). Budget mainly time: QA cycles can take weeks.

## Playback / AVPlay note

This build uses the HTML5 `<video>` element. Tizen's browser engine supports HLS on most models, but production should switch to **Samsung AVPlay** (`webapis.avplay`, via the `webapis.js` provided on-device at `$WEBAPIS/webapis/webapis.js`) for wider codec/container support, buffering control and error handling. AVPlay is not available in desktop browsers, so it is documented here rather than bundled.

## Limitations

- Demo channels are fake and cannot play.
- Onboarding needs WebCrypto (RSA-OAEP or ECDH) in the TV browser; if absent
  the app says so and never falls back to plaintext credentials.
- No billing in the TV app; account auth lives on the phone companion.
- Search runs on the locally cached assigned catalogue (metadata/templates).
- Unsigned .wgt will not install on retail TVs without Tizen Studio signing + Developer Mode.
