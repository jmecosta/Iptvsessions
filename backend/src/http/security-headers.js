'use strict';
/* Security headers for every response (API + static). CSP allows the
   PWA's inline script/style and provider logo/stream hosts on devices,
   while blocking framing, plugins, and base-tag injection. */
const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdn.paddle.com https://accounts.google.com",
    "frame-src https://*.paddle.com https://accounts.google.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: http: data: blob:",
    "media-src 'self' https: http: blob:",
    "connect-src 'self' https: http:",
    "font-src 'self' data:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self' https://accounts.google.com",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(self "https://*.paddle.com")',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};
/* Embed wrapper only (web/embed, 0.6.74): the TV app (local file
   origin, no Referer) iframes this hosted page, which iframes
   YouTube/Twitch with a real https origin — fixes YouTube Error
   153. So this mount must be frameable (no frame-ancestors /
   X-Frame-Options), must send a strict-origin Referer onward, and
   may frame only the two player hosts. A null value deletes the
   default header (StaticFileService per-mount overrides). */
const EMBED_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'frame-src https://www.youtube.com https://www.youtube-nocookie.com https://player.twitch.tv',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; '),
  'X-Frame-Options': null,
  'Referrer-Policy': 'strict-origin',
  'Permissions-Policy': 'autoplay=*, fullscreen=*, encrypted-media=*, picture-in-picture=*',
  'Cross-Origin-Opener-Policy': null,
};
module.exports = { SECURITY_HEADERS, EMBED_HEADERS };
