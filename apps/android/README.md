# Kanalisto — Android app

Native Android MVP (single Activity, framework-only Java, no AndroidX/Gradle dependencies).
Bring-your-own-playlist IPTV accelerator: no channels included, no video proxying,
credentials stripped to `{username}/{password}` placeholders and never stored.

## Install today (free, sideload)

1. Copy `../kanalisto-debug.apk` to your phone (or download it from chat).
2. Tap the file. Android will ask to allow installs from your browser/files app — allow it.
3. Install → open **Kanalisto**. Requires Android 8.0+ (API 26+).

This is a debug-signed APK for testing, not a Play Store release.

## What's in it

Bottom tabs **App | TV | Pricing**, app-first, no marketing scroll.

- **App:** search with live timing (ms), group chips (All/Finland/Sports/Movies/News/Kids),
  200 fake sample channels (example.com — they won't play, on purpose),
  tap a channel → player view (VideoView + external-player option).
- **TV:** phone companion — sign in, enter the code from your TV, send your
  M3U playlist to the TV (zero backend metadata, catalogue+login encrypted to the TV;
  server URL baked in, nothing to type). Plus on-phone import by URL
  (credentials stripped, never stored),
  username/password fields injected only at play/generate time,
  generate + share/copy a small filtered `.m3u` for Smart IPTV / IBO / SS IPTV,
  advanced API override for development only (server baked in).
- **Pricing:** 7-day free trial, then €7.99/year annual-only, multi-device.

## Rebuild the APK (free)

Needs JDK 17 + Android SDK platform 34 + build-tools 34. No Gradle/Kotlin needed:

```bash
export JAVA_HOME=/path/to/jdk17
export ANDROID_HOME=/path/to/android-sdk
./build-apk.sh   # -> ../kanalisto-debug.apk, signature-verified
```

Or open the sources in Android Studio (free) as a plain Java project:
`src/fi/kanalisto/app/MainActivity.java`, `AndroidManifest.xml`, `res/`.

## PWA alternative

`../pwa/` is the same app as an installable web app. Host it over HTTPS
(service workers require HTTPS or localhost), open in Chrome on Android →
⋮ → **Add to Home screen / Install app**. Free, no sideload warnings,
but direct M3U import can hit provider CORS limits — the native app doesn't: it downloads the playlist with HttpURLConnection (manual redirects incl. http<->https, gzip, 64 MB cap), parses locally and encrypts catalogue+credentials to the TV key (ciphertext relay only). This is the recommended add-playlist path when providers block browsers (phone and TV web apps both hit CORS in real tests).

## Play Store outline (later, not free)

1. Google Play developer account: **$25 one-time fee**.
2. Release build: AAB, proper release keystore (keep it safe — losing it blocks updates),
   target API per current Play policy, privacy policy URL, data-safety form
   (declare: no channels provided, user-supplied playlist URLs, credentials not stored).
3. Store listing must position it as a playlist player/accelerator, no channel logos/content.
4. Closed testing track first with the 10–20 testers, then production.

## Limitations (honest)

- Sample streams are fake and won't play; add your own playlist to test playback.
- VideoView HLS support varies by device/codec; external player option included.
  ExoPlayer/Media3 is the upgrade path once there's a Gradle build.
- On-phone catalogue is in-memory; restart returns to sample. TV playlist
  lives encrypted on the TV only.
- Account auth for TV pairing is in; no billing yet, pricing tab is planned
  pricing only. Google/Facebook sign-in is in the web app; Android uses
  email/password. EC-key TVs: add playlist from the web app (Android
  encrypts RSA only).
