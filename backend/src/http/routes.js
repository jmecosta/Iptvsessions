'use strict';
// Thin HTTP layer: parse request, authenticate, call a service, send JSON.
// No business logic here — see src/services/*. Dependencies are injected.
//
// Auth model:
// - Public: GET /health, public demo catalogue (sample) read/search,
//   POST /pairing (TV creates code; no password typed on TV).
// - Session bearer token (AuthService): pairing claim, controller commands,
//   catalogue ingest + private catalogues, device list/revoke, account.
// - Scoped device token (PairingService): TV polls commands, acks, reports
//   state. Device tokens never grant account access.
const { generatePlaylist } = require('../playlist');
const { isSafeDiagnosticCode } = require('../services/safe-playlist-fetcher');
const { SECURITY_HEADERS } = require('./security-headers');

const ENDPOINTS = [
  'GET / (phone PWA: sign in, pair TV, add playlist, remote) + /landing',
  'GET /health',
  'POST /auth/register {email, password} -> {user, token, expiresAt}',
  'POST /auth/login {email, password} -> {user, token, expiresAt}',
  'POST /auth/logout (session token)',
  'GET /auth/me (session token)',
  'DELETE /auth/me (session token) {password} — deletes account, devices, private catalogues',
  'GET /auth/me/export (session) — GDPR data export JSON (no secrets, no card data)',
  'POST /auth/verify-email {token} — confirm email (hashed token, 24h)',
  'POST /auth/verify-email/resend (session) {email?}',
  'POST /auth/totp/setup|confirm (session) — mandatory 2FA for all accounts + recovery codes (shown once); disable is rejected',
  'POST /auth/totp/reset (session) {password|recoveryCode} — reset 2FA, old secret/recovery invalidated, setup gate; /reset/google/start + /reset/google = Google reauth variant',
  'POST /auth/totp/reset/email (session) — email a hashed single-use 30-min reset link (503 mailer_not_configured when RESEND/SMTP unset); POST /auth/totp/reset/email/confirm {token} — landing-page confirm, then mandatory setup',
  'GET /admin/users?q= (admin + 2FA) — accounts, masked emails; GET /admin/users/:id detail devices/catalogues; POST /admin/users/:id/reveal-email audited',
  'POST /admin/users/:id/disable|enable|reset-2fa|mark-verified|resend-confirmation, DELETE /admin/users/:id, GET /admin/audit (admin + 2FA, audited)',
  'POST /auth/password-reset/request {email} (generic response; email TODO)',
  'GET /auth/providers -> {providers:[{name, enabled}], mailerEnabled} — email UI hidden until mailer configured',
  'GET /auth/oauth/:provider/start (optional session = link mode) -> {authorizationUrl}',
  'GET /auth/oauth/:provider/callback?code&state -> redirect to frontend with one-time oauth_code',
  'POST /auth/oauth/exchange {code} -> {user, token, expiresAt}',
  'GET /auth/identities (session) — linked social providers',
  'DELETE /auth/identities/:provider (session) — unlink',
  'POST /catalogues/metadata (session) {name, providerHash, channels:[{name,group,tvgId,streamUrlTemplate}]}',
  'POST /catalogues (session, raw M3U demo-only, stripped before storage)',
  'GET /catalogues (public demo + own private when signed in)',
  'GET /catalogues/:id/groups|search?q=&group=&limit=|playlist.m3u (demo public, private owner-only)',
  'POST /pairing {deviceName, platform, publicKeyJwk} -> {deviceId, deviceToken, pairingCode, expiresAt}',
  'POST /pairing/claim (session) {code, controllerName} -> {deviceId, controllerToken, publicKeyJwk, onboardingStatus}',
  'GET /devices/:id (session owner) -> device + publicKeyJwk + onboardingStatus',
  'GET /devices/:id/info (device token or session owner) -> paired account email, device, catalogue count/last sync, storage mode (no credentials)',
  'PUT /devices/:id/public-key (device token) {publicKeyJwk}',
  'GET /devices/:id/onboarding (device token or session owner) -> onboarding status',
  'POST /devices/:id/playlist (session owner) {name, providerHash, channels, encryptedCredentials} — phone adds playlist, ciphertext only; or {mode:"tv-fetch", encryptedCredentials} — TV downloads M3U itself (playlistUrl inside ciphertext only)',
  'POST /devices/:id/playlist/fetch (session owner, rate limited) {playlistUrl, name?} — browser-only add: backend fetches transiently (SSRF-hardened), stores metadata/templates only, encrypts credentials to TV, discards plaintext, never logs it',
  'POST /devices/:id/catalogue (device token) {name, providerHash, channels} — TV uploads metadata/templates it parsed locally (tv-fetch)',
  'POST /devices/:id/onboarding/error (device token) {message,code} — TV reports tv-fetch failure for the phone',
  'POST /devices/:id/credential-relay (session owner) {algorithm, wrappedKey|ephemeralPublicKeyJwk, iv, ciphertext}',
  'GET /devices/:id/credential-relay (device token) — single delivery, ciphertext only',
  'POST /devices/:id/credential-relay/ack (device token) {relayId} — deletes relay',
  'GET /devices/:id/catalogue?offset=&limit= (device token) — assigned catalogue metadata page',
  'GET /devices/:id/catalogue/summary (session owner) — group+country counts for customization',
  'GET /devices/:id/catalogue/search?q=&group=&country=&kind=&topic=&limit=&offset= (session owner) — paged phone browse/search, returns total',
  'GET /devices/:id/preferences (session owner or device token) — display customization',
  'PUT /devices/:id/preferences (session owner) {visibleCountries,countryOrder,hiddenGroups,groupOrder,hideOtherCountries,defaultCountry,favourites}',
  'POST /devices/:id/onboarding/ready (device token)',
  'GET /devices (session) — own TVs',
  'DELETE /devices/:id (session) — revoke own TV',
  'POST /devices/:id/commands (session, own device) {type, channel?}',
  'GET /devices/:id/commands?wait=20000 (device token, long-poll)',
  'POST /devices/:id/commands/:commandId/ack (device token)',
  'POST /devices/:id/state (device token) {status, nowPlaying, favourites}',
  'GET /billing/status (session) — trial/subscription entitlement',
  'POST /billing/checkout (session) {plan: monthly|yearly} — Paddle hosted checkout transaction, no card data',
  'POST /billing/webhook/paddle — Paddle notification, signature-verified, unlocks plan',
  'GET /trending?limit=20 — anonymous aggregate play counts (title+group only, no identity/host/URL)',
  'POST /trending/play (session) {title, group} — anonymous aggregate play event, rate limited',
  'POST /devices/:id/trending/play (device token) {title, group} — same, from TV',
  'GET /devices/:id/state (session owner or device token)',
];

// CORS: ALLOWED_ORIGINS env (comma-separated) restricts browser origins in
// production (PWA/web companion). Unset = '*' for local dev. TV apps send no
// Origin and are unaffected. Bearer tokens are not cookies, so no
// credentials mode is needed.
function parseAllowedOrigins(value) {
  if (!value) return null;
  const list = String(value).split(',').map((o) => o.trim()).filter(Boolean);
  return list.length ? list : null;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 25 * 1024 * 1024) { reject(new Error('Body too large (25 MB max)')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const body = await readBody(req);
  if (!body) return {};
  try { return JSON.parse(body); } catch { throw Object.assign(new Error('Invalid JSON body'), { status: 400 }); }
}
function bearer(req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  return m ? m[1].trim() : '';
}

function createRouter({ authService, oauthService, pairingService, remoteService, catalogueService, onboardingService, credentialRelayService, trendingService, preferencesService, allowedOrigins, staticFileService, storageMode = 'memory', dataExportService = null, adminService = null, audit = null, billingService = null }) {
  const origins = Array.isArray(allowedOrigins) ? allowedOrigins : parseAllowedOrigins(allowedOrigins);
  function corsHeaders(req) {
    const origin = req.headers.origin;
    const allow = !origins ? '*' : (origin && origins.includes(origin) ? origin : null);
    return {
      ...(allow ? { 'Access-Control-Allow-Origin': allow } : {}),
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      Vary: 'Origin',
    };
  }
  function sendJson(req, res, status, obj) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS, ...corsHeaders(req),
    });
    res.end(JSON.stringify(obj, null, 2));
  }
  // Session user or null; sends 401 and returns null when required.
  function requireUser(req, res) {
    const user = authService.authenticate(bearer(req));
    if (!user) sendJson(req, res, 401, { error: 'Sign in required' });
    return user;
  }
  // Unverified-email limits: pairing/playlist/catalogue need a confirmed
  // email once a real mailer is configured (Google accounts are verified
  // by Google). Returns true when the request may proceed.
  function requireVerified(req, res, user) {
    if (user && !user.emailVerified && authService.verificationEnforced()) {
      sendJson(req, res, 403, {
        error: 'Confirm your email first (check your inbox, or resend from Account)',
        errorCode: 'email_unverified',
      });
      return false;
    }
    return true;
  }
  // Mandatory 2FA: a session without confirmed TOTP may only finish
  // setup and account basics (me/export/verify/logout/delete). Pairing,
  // playlist, customization, remote commands and admin are blocked.
  // Existing pre-mandatory sessions hit this on their next such call and
  // the PWA prompts setup on load via user.totpSetupRequired.
  function requireTotp(req, res, user) {
    if (user && user.totpSetupRequired) {
      sendJson(req, res, 403, {
        error: 'Set up two-factor authentication first — it is required for every account',
        errorCode: 'totp_setup_required',
      });
      return false;
    }
    return true;
  }
  // Trial/subscription gate: 7-day trial, then Paddle subscription.
  // Enforced only when billing is configured (see BillingService).
  function requireEntitled(req, res, user) {
    // Session user is a public copy (no billing fields): load stored.
    const stored = user && authService.getAccountById(user.id);
    if (billingService && stored && !billingService.isEntitled(stored)) {
      sendJson(req, res, 402, {
        error: 'Your 7-day trial has ended — subscribe in Pricing to continue',
        errorCode: 'trial_expired',
      });
      return false;
    }
    return true;
  }
  function optionalUser(req) {
    return authService.authenticate(bearer(req));
  }
  function requireDeviceRole(req, res, deviceId, roles) {
    const role = pairingService.authenticate(deviceId, bearer(req));
    if (!role || !roles.includes(role)) {
      sendJson(req, res, 401, { error: `Requires ${roles.join(' or ')} device token (Authorization: Bearer …)` });
      return null;
    }
    return role;
  }
  // Signed-in owner of this device, or sends 401/404. Other users' devices
  // answer 404 so device ids cannot be enumerated.
  function requireDeviceOwner(req, res, deviceId) {
    const user = requireUser(req, res);
    if (!user) return null;
    if (!pairingService.isOwner(deviceId, user.id)) {
      sendJson(req, res, 404, { error: 'Device not found' });
      return null;
    }
    return user;
  }

  async function handleCreateCatalogue(req, res, url, user) {
    const body = await readBody(req);
    let name = url.searchParams.get('name') || 'Untitled catalogue';
    let m3u = body;
    if ((req.headers['content-type'] || '').includes('application/json')) {
      const data = JSON.parse(body || '{}');
      name = data.name || name;
      if (data.url) {
        return sendJson(req, res, 400, { error: 'Server-side playlist URL fetch is disabled (credential-free design). Strip credentials/hostname client-side and POST /catalogues/metadata, or POST raw M3U for local demo only.' });
      }
      m3u = data.m3u || '';
    }
    if (!m3u || !m3u.includes('#EXTINF')) {
      return sendJson(req, res, 400, { error: 'No M3U content. Prefer POST /catalogues/metadata; raw M3U POST is demo-only and is stripped to path templates before storage.' });
    }
    return sendJson(req, res, 201, catalogueService.addFromM3U(name, m3u, null, user.id).summary());
  }

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const sourceKey = req.socket.remoteAddress || 'unknown';
    try {
      if (req.method === 'OPTIONS') return sendJson(req, res, 204, {});
      // Same-origin phone app: GET/HEAD for non-API paths serve the PWA
      // (/) and landing (/landing) statically. API prefixes are reserved
      // first so auth/API responses are never served from disk or cached
      // as static assets.
      const API_PREFIXES = ['health', 'auth', 'admin', 'devices', 'pairing', 'catalogues', 'trending', 'billing'];
      if (staticFileService && (req.method === 'GET' || req.method === 'HEAD')
        && !API_PREFIXES.includes(parts[0])) {
        if (await staticFileService.serve(req, res, url.pathname)) return;
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(req, res, 200, {
          status: 'ok', catalogues: catalogueService.count(),
          devices: pairingService.countDevices(),
          uptimeSeconds: Math.round(process.uptime()), storage: storageMode,
        });
      }

      // Account auth (Kanalisto account only; playlist credentials never
      // reach the backend)
      if (req.method === 'POST' && url.pathname === '/auth/register') {
        return sendJson(req, res, 201, await authService.register(await readJson(req), { sourceKey }));
      }
      if (req.method === 'POST' && url.pathname === '/auth/login') {
        return sendJson(req, res, 200, authService.login(await readJson(req), { sourceKey }));
      }
      if (req.method === 'POST' && url.pathname === '/auth/logout') {
        authService.logout(bearer(req));
        return sendJson(req, res, 200, { loggedOut: true });
      }
      if (req.method === 'GET' && url.pathname === '/auth/me') {
        const user = requireUser(req, res);
        if (!user) return;
        return sendJson(req, res, 200, { user });
      }
      if (req.method === 'DELETE' && url.pathname === '/auth/me') {
        const user = requireUser(req, res);
        if (!user) return;
        const data = await readJson(req);
        return sendJson(req, res, 200, authService.deleteAccount(user.id, data.password));
      }
      if (req.method === 'GET' && url.pathname === '/auth/me/export') {
        const user = requireUser(req, res);
        if (!user) return;
        if (audit) audit.log('account.export', { userId: user.id });
        return sendJson(req, res, 200, dataExportService.exportForUser(user));
      }
      if (req.method === 'POST' && url.pathname === '/auth/verify-email') {
        const data = await readJson(req);
        return sendJson(req, res, 200, authService.verifyEmail(data.token));
      }
      if (req.method === 'POST' && url.pathname === '/auth/verify-email/resend') {
        const user = requireUser(req, res);
        if (!user) return;
        const data = await readJson(req);
        return sendJson(req, res, 200, await authService.resendVerification(user.id, data.email));
      }
      if (req.method === 'POST' && url.pathname === '/auth/totp/setup') {
        const user = requireUser(req, res);
        if (!user) return;
        return sendJson(req, res, 200, authService.setupTotp(user.id));
      }
      if (req.method === 'POST' && url.pathname === '/auth/totp/confirm') {
        const user = requireUser(req, res);
        if (!user) return;
        const data = await readJson(req);
        return sendJson(req, res, 200, authService.confirmTotp(user.id, data.code));
      }
      if (req.method === 'POST' && url.pathname === '/auth/totp/reset') {
        const user = requireUser(req, res);
        if (!user) return;
        return sendJson(req, res, 200,
          authService.resetTotp(user.id, await readJson(req), { sourceKey }));
      }
      if (oauthService && req.method === 'POST' && url.pathname === '/auth/totp/reset/google/start') {
        const user = requireUser(req, res);
        if (!user) return;
        return sendJson(req, res, 200,
          oauthService.begin('google', { linkUserId: user.id, purpose: 'totp_reset' }));
      }
      if (oauthService && req.method === 'POST' && url.pathname === '/auth/totp/reset/google') {
        const user = requireUser(req, res);
        if (!user) return;
        const data = await readJson(req);
        return sendJson(req, res, 200, oauthService.exchangeTotpReset(data.code, user.id));
      }
      if (req.method === 'POST' && url.pathname === '/auth/totp/reset/email') {
        const user = requireUser(req, res);
        if (!user) return;
        await readJson(req).catch(() => ({}));
        return sendJson(req, res, 200,
          await authService.requestTotpResetEmail(user.id, { sourceKey }));
      }
      if (req.method === 'POST' && url.pathname === '/auth/totp/reset/email/confirm') {
        const data = await readJson(req);
        return sendJson(req, res, 200,
          authService.confirmTotpResetEmail(data.token, { sourceKey }));
      }
      if (req.method === 'POST' && url.pathname === '/auth/totp/disable') {
        const user = requireUser(req, res);
        if (!user) return;
        return sendJson(req, res, 200, authService.disableTotp(user.id, await readJson(req)));
      }
      if (adminService && parts[0] === 'admin') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user)) return;
        if (req.method === 'GET' && parts[1] === 'audit') {
          return sendJson(req, res, 200,
            adminService.auditLog(user, Number(url.searchParams.get('limit')) || 100));
        }
        if (parts[1] === 'users' && req.method === 'GET' && parts.length === 2) {
          return sendJson(req, res, 200,
            adminService.listUsers(user, { q: url.searchParams.get('q') || '' }));
        }
        if (parts[1] === 'users' && req.method === 'GET' && parts.length === 3) {
          return sendJson(req, res, 200, adminService.getUser(user, parts[2]));
        }
        if (parts[1] === 'users' && req.method === 'POST' && parts[3] === 'reveal-email') {
          await readJson(req).catch(() => ({}));
          return sendJson(req, res, 200, adminService.revealEmail(user, parts[2]));
        }
        if (parts[1] === 'users' && req.method === 'POST' && parts[3]) {
          await readJson(req).catch(() => ({}));
          return sendJson(req, res, 200, await adminService.action(user, parts[2], parts[3]));
        }
        if (parts[1] === 'users' && req.method === 'DELETE' && parts.length === 3) {
          return sendJson(req, res, 200, await adminService.action(user, parts[2], 'delete'));
        }
      }
      if (req.method === 'POST' && url.pathname === '/auth/password-reset/request') {
        return sendJson(req, res, 202, await authService.requestPasswordReset(await readJson(req)));
      }

      // Social login (Google/Facebook OAuth; disabled gracefully when env
      // config is missing). Session tokens never travel in URLs: callback
      // redirects with a one-time exchange code only.
      if (oauthService && req.method === 'GET' && url.pathname === '/auth/providers') {
        return sendJson(req, res, 200, { providers: oauthService.listProviders(),
          mailerEnabled: !!(authService.mailerConfigured && authService.mailerConfigured()) });
      }
      if (oauthService && req.method === 'POST' && url.pathname === '/auth/oauth/exchange') {
        const data = await readJson(req);
        return sendJson(req, res, 200, oauthService.exchange(data.code, data));
      }
      if (oauthService && parts[0] === 'auth' && parts[1] === 'oauth' && parts[2]) {
        const provider = parts[2];
        if (req.method === 'GET' && parts[3] === 'start') {
          const user = optionalUser(req); // signed-in = link mode
          return sendJson(req, res, 200, oauthService.begin(provider, { linkUserId: user && user.id }));
        }
        if (req.method === 'GET' && parts[3] === 'callback') {
          try {
            const result = await oauthService.complete(provider, {
              code: url.searchParams.get('code'),
              state: url.searchParams.get('state'),
              error: url.searchParams.get('error'),
            });
            res.writeHead(302, { Location: oauthService.frontendRedirect(result), ...SECURITY_HEADERS, ...corsHeaders(req) });
            return res.end();
          } catch (err) {
            res.writeHead(302, {
              Location: oauthService.frontendRedirect({ errorMessage: err.message }),
              ...SECURITY_HEADERS, ...corsHeaders(req),
            });
            return res.end();
          }
        }
      }
      if (oauthService && req.method === 'GET' && url.pathname === '/auth/identities') {
        const user = requireUser(req, res);
        if (!user) return;
        return sendJson(req, res, 200, { identities: oauthService.listLinked(user.id) });
      }
      if (oauthService && req.method === 'DELETE' && parts[0] === 'auth' && parts[1] === 'identities' && parts[2]) {
        const user = requireUser(req, res);
        if (!user) return;
        return sendJson(req, res, 200, oauthService.unlink(user.id, parts[2]));
      }

      // Billing: 7-day trial + Paddle hosted checkout (no card data).
      if (billingService && req.method === 'GET' && url.pathname === '/billing/status') {
        const user = requireUser(req, res);
        if (!user) return;
        return sendJson(req, res, 200, billingService.status(authService.getAccountById(user.id)));
      }
      if (billingService && req.method === 'POST' && url.pathname === '/billing/checkout') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user)) return;
        return sendJson(req, res, 201, await billingService.checkout(authService.getAccountById(user.id), await readJson(req)));
      }
      if (billingService && req.method === 'POST' && url.pathname === '/billing/webhook/paddle') {
        const raw = await readBody(req);
        return sendJson(req, res, 200,
          billingService.handleWebhook(raw, req.headers['paddle-signature']));
      }

      // Pairing + remote control
      if (req.method === 'POST' && url.pathname === '/pairing') {
        return sendJson(req, res, 201, pairingService.createPairing(await readJson(req)));
      }
      if (req.method === 'POST' && url.pathname === '/pairing/claim') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user) || !requireVerified(req, res, user) || !requireEntitled(req, res, user)) return;
        const data = await readJson(req);
        return sendJson(req, res, 200, pairingService.claimPairing(data.code, {
          controllerName: data.controllerName,
          sourceKey,
          userId: user.id,
        }));
      }
      if (req.method === 'GET' && url.pathname === '/devices') {
        const user = requireUser(req, res);
        if (!user) return;
        return sendJson(req, res, 200, { devices: pairingService.listDevicesForUser(user.id) });
      }
      if (parts[0] === 'devices' && parts[1]) {
        const deviceId = parts[1];
        if (req.method === 'DELETE' && parts.length === 2) {
          const user = requireUser(req, res);
          if (!user) return;
          return pairingService.revokeDevice(deviceId, user.id)
            ? sendJson(req, res, 200, { revoked: deviceId })
            : sendJson(req, res, 404, { error: 'Device not found' });
        }
        if (req.method === 'GET' && parts.length === 2) {
          const user = requireUser(req, res);
          if (!user) return;
          const device = pairingService.getDeviceForOwner(deviceId, user.id);
          return device ? sendJson(req, res, 200, device)
            : sendJson(req, res, 404, { error: 'Device not found' });
        }
        if (req.method === 'GET' && parts[2] === 'info' && parts.length === 3) {
          const user = optionalUser(req);
          const isDevice = pairingService.authenticate(deviceId, bearer(req)) === 'device';
          if (!isDevice && !(user && pairingService.isOwner(deviceId, user.id))) {
            return sendJson(req, res, user ? 404 : 401, { error: user ? 'Device not found' : 'Sign in required' });
          }
          const info = pairingService.infoForDevice(deviceId);
          if (!info) return sendJson(req, res, 404, { error: 'Device not found' });
          const owner = info.ownerUserId ? authService.getAccountById(info.ownerUserId) : null;
          const catalogue = info.catalogueId ? catalogueService.get(info.catalogueId) : null;
          return sendJson(req, res, 200, {
            account: owner ? { email: authService.publicUser(owner).email } : null,
            device: {
              deviceId: info.deviceId, deviceName: info.deviceName, platform: info.platform,
              createdAt: info.createdAt, lastSeenAt: info.lastSeenAt,
              onboardingStatus: info.onboardingStatus,
            },
            catalogue: catalogue ? {
              id: catalogue.id, name: catalogue.name,
              channelCount: catalogue.channels.length,
              createdAt: catalogue.createdAt, lastSyncAt: info.lastSyncAt,
            } : null,
            storage: storageMode,
          });
        }
        if (req.method === 'PUT' && parts[2] === 'public-key') {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const data = await readJson(req);
          return sendJson(req, res, 200, pairingService.registerPublicKey(deviceId, data.publicKeyJwk));
        }
        if (req.method === 'GET' && parts[2] === 'onboarding' && parts.length === 3) {
          const user = optionalUser(req);
          const isDevice = pairingService.authenticate(deviceId, bearer(req)) === 'device';
          if (!isDevice && !(user && pairingService.isOwner(deviceId, user.id))) {
            return sendJson(req, res, user ? 404 : 401, { error: user ? 'Device not found' : 'Sign in required' });
          }
          return sendJson(req, res, 200, onboardingService.status(deviceId));
        }
        if (req.method === 'POST' && parts[2] === 'onboarding' && parts[3] === 'error') {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const data = await readJson(req);
          return sendJson(req, res, 200, onboardingService.reportError(deviceId, data.message, data.code));
        }
        if (req.method === 'POST' && parts[2] === 'catalogue' && parts.length === 3) {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          return sendJson(req, res, 201, onboardingService.submitDeviceCatalogue(deviceId, await readJson(req)));
        }
        if (req.method === 'POST' && parts[2] === 'onboarding' && parts[3] === 'ready') {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          return sendJson(req, res, 200, onboardingService.markReady(deviceId));
        }
        if (req.method === 'POST' && parts[2] === 'playlist' && parts.length === 3) {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user) || !requireVerified(req, res, user) || !requireEntitled(req, res, user)) return;
          return sendJson(req, res, 201, onboardingService.addPlaylist(deviceId, user.id, await readJson(req)));
        }
        if (req.method === 'POST' && parts[2] === 'playlist' && parts[3] === 'fetch' && parts.length === 4) {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user) || !requireVerified(req, res, user) || !requireEntitled(req, res, user)) return;
          const data = await readJson(req);
          return sendJson(req, res, 201, await onboardingService.addPlaylistFromUrl(
            deviceId, user.id, { playlistUrl: data.playlistUrl, name: data.name }, { sourceKey }));
        }
        if (req.method === 'POST' && parts[2] === 'credential-relay' && parts.length === 3) {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user)) return;
          return sendJson(req, res, 201, credentialRelayService.upload(deviceId, user.id, await readJson(req)));
        }
        if (req.method === 'GET' && parts[2] === 'credential-relay' && parts.length === 3) {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const relay = credentialRelayService.fetch(deviceId);
          return relay ? sendJson(req, res, 200, relay)
            : sendJson(req, res, 404, { error: 'No credential relay pending' });
        }
        if (req.method === 'POST' && parts[2] === 'credential-relay' && parts[3] === 'ack') {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const data = await readJson(req);
          return credentialRelayService.ack(deviceId, data.relayId)
            ? sendJson(req, res, 200, { acked: true })
            : sendJson(req, res, 404, { error: 'Credential relay not found' });
        }
        if (req.method === 'GET' && parts[2] === 'catalogue' && parts.length === 3) {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const page = onboardingService.deviceCatalogue(deviceId, {
            offset: url.searchParams.get('offset'), limit: url.searchParams.get('limit'),
          });
          return page ? sendJson(req, res, 200, page)
            : sendJson(req, res, 404, { error: 'No catalogue assigned to this TV yet' });
        }
        if (req.method === 'GET' && parts[2] === 'catalogue' && parts[3] === 'summary') {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user)) return;
          const summary = onboardingService.catalogueSummary(deviceId, user.id);
          return summary ? sendJson(req, res, 200, summary)
            : sendJson(req, res, 404, { error: 'No catalogue assigned to this TV yet' });
        }
        if (req.method === 'GET' && parts[2] === 'catalogue' && parts[3] === 'search') {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user)) return;
          const found = onboardingService.catalogueSearch(deviceId, user.id, {
            q: url.searchParams.get('q') || '', group: url.searchParams.get('group') || '',
            country: url.searchParams.get('country') || '', kind: url.searchParams.get('kind') || '',
            topic: url.searchParams.get('topic') || '', limit: url.searchParams.get('limit') || 50,
            offset: url.searchParams.get('offset') || 0,
          });
          return found ? sendJson(req, res, 200, found)
            : sendJson(req, res, 404, { error: 'No catalogue assigned to this TV yet' });
        }
        if (preferencesService && req.method === 'GET' && parts[2] === 'preferences' && parts.length === 3) {
          const user = optionalUser(req);
          const isDevice = pairingService.authenticate(deviceId, bearer(req)) === 'device';
          if (!isDevice && !(user && pairingService.isOwner(deviceId, user.id))) {
            return sendJson(req, res, user ? 404 : 401, { error: user ? 'Device not found' : 'Sign in required' });
          }
          const ownerId = pairingService.infoForDevice(deviceId)?.ownerUserId;
          const siblings = ownerId
            ? pairingService.listDevicesForUser(ownerId).map((d) => d.deviceId)
            : [];
          return sendJson(req, res, 200, preferencesService.get(deviceId, siblings, ownerId));
        }
        if (preferencesService && req.method === 'PUT' && parts[2] === 'preferences' && parts.length === 3) {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user) || !requireEntitled(req, res, user)) return;
          const data = await readJson(req);
          const siblings = pairingService.listDevicesForUser(user.id)
            .map((d) => d.deviceId);
          return sendJson(req, res, 200,
            preferencesService.update(deviceId, data.preferences || data, siblings, user.id));
        }
        if (trendingService && req.method === 'POST' && parts[2] === 'trending' && parts[3] === 'play') {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const data = await readJson(req);
          return sendJson(req, res, 201, trendingService.recordPlay(data, `device:${deviceId}`));
        }
        if (req.method === 'POST' && parts[2] === 'commands' && parts.length === 3) {
          const cmdUser = requireDeviceOwner(req, res, deviceId);
          if (!cmdUser || !requireTotp(req, res, cmdUser) || !requireEntitled(req, res, cmdUser)) return;
          return sendJson(req, res, 201, remoteService.enqueueCommand(deviceId, await readJson(req)));
        }
        if (req.method === 'GET' && parts[2] === 'commands' && parts.length === 3) {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const wait = Math.min(Math.max(parseInt(url.searchParams.get('wait'), 10) || 0, 0), 25000);
          await remoteService.waitForCommands(deviceId, wait);
          return sendJson(req, res, 200, { commands: remoteService.pendingCommands(deviceId) });
        }
        if (req.method === 'POST' && parts[2] === 'commands' && parts[4] === 'ack') {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          return remoteService.ackCommand(deviceId, parts[3])
            ? sendJson(req, res, 200, { acked: parts[3] })
            : sendJson(req, res, 404, { error: 'Command not found' });
        }
        if (req.method === 'POST' && parts[2] === 'state') {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          return sendJson(req, res, 200, remoteService.reportState(deviceId, await readJson(req)));
        }
        if (req.method === 'GET' && parts[2] === 'state') {
          // Owner session, or the TV's own device token.
          const user = optionalUser(req);
          const isDevice = pairingService.authenticate(deviceId, bearer(req)) === 'device';
          if (!isDevice && !(user && pairingService.isOwner(deviceId, user.id))) {
            return sendJson(req, res, user ? 404 : 401, { error: user ? 'Device not found' : 'Sign in required' });
          }
          return sendJson(req, res, 200, remoteService.publicState(deviceId));
        }
      }

      // Trending: anonymous aggregate counts. Reads are public (counts
      // only); writes need a session or a paired TV device token.
      if (trendingService && req.method === 'GET' && url.pathname === '/trending') {
        return sendJson(req, res, 200, { trending: trendingService.trending(url.searchParams.get('limit')) });
      }
      if (trendingService && req.method === 'POST' && url.pathname === '/trending/play') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user)) return;
        return sendJson(req, res, 201, trendingService.recordPlay(await readJson(req), `user:${user.id}`));
      }

      // Catalogues: ingest + private catalogues require sign-in; the public
      // generic demo catalogue stays readable without an account.
      if (req.method === 'POST' && url.pathname === '/catalogues/metadata') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user) || !requireVerified(req, res, user) || !requireEntitled(req, res, user)) return;
        const data = await readJson(req);
        return sendJson(req, res, 201,
          catalogueService.addFromMetadata(data.name || 'Untitled catalogue', data.channels, data.providerHash, user.id).summary());
      }
      if (req.method === 'POST' && url.pathname === '/catalogues') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user) || !requireEntitled(req, res, user)) return;
        return await handleCreateCatalogue(req, res, url, user);
      }
      if (req.method === 'GET' && url.pathname === '/catalogues') {
        const user = optionalUser(req);
        return sendJson(req, res, 200, catalogueService.listSummaries(user && user.id));
      }

      if (parts[0] === 'catalogues' && parts[1]) {
        const user = optionalUser(req);
        const catalogue = catalogueService.getForUser(parts[1], user && user.id);
        if (!catalogue) return sendJson(req, res, 404, { error: `Catalogue not found: ${parts[1]}` });
        const q = url.searchParams.get('q') || '';
        const group = url.searchParams.get('group') || '';
        const limit = url.searchParams.get('limit') || undefined;
        if (req.method === 'GET' && parts.length === 2) return sendJson(req, res, 200, catalogue.summary());
        if (req.method === 'GET' && parts[2] === 'groups') {
          return sendJson(req, res, 200, { catalogue: catalogue.id, groups: catalogue.listGroups() });
        }
        if (req.method === 'GET' && parts[2] === 'search') {
          const started = process.hrtime.bigint();
          const results = catalogue.search({ q, group, limit });
          const ms = Number(process.hrtime.bigint() - started) / 1e6;
          return sendJson(req, res, 200, {
            catalogue: catalogue.id, providerHash: catalogue.providerHash,
            q, group, count: results.length, searchMs: +ms.toFixed(3), results,
          });
        }
        if (req.method === 'GET' && parts[2] === 'playlist.m3u') {
          // Path templates only; TV/client completes URLs locally.
          const channels = catalogue.select({ q, group, limit: limit || 200 });
          res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...corsHeaders(req) });
          return res.end(generatePlaylist(channels, {}));
        }
      }
      return sendJson(req, res, 404, { error: 'Not found', endpoints: ENDPOINTS });
    } catch (err) {
      // Redact URLs from every error: a playlist URL can embed credentials
      // and must never reach a response body or log via an error path.
      const message = String((err && err.message) || 'Internal error')
        .replace(/https?:\/\/\S+/gi, '[url]');
      // Safe diagnostic code only (dns/tls/http_status_403/…): whitelisted
      // shape, never a URL/host/credential, so the phone can show it.
      const KNOWN_CODES = ['totp_required', 'totp_setup_required', 'admin_totp_required', 'email_unverified', 'mailer_not_configured', 'email_send_failed', 'trial_expired', 'billing_not_configured', 'billing_unavailable'];
      const errorCode = err && (isSafeDiagnosticCode(err.code) || KNOWN_CODES.includes(err.code))
        ? err.code : undefined;
      // Paddle setup diagnostics: PaddleClient already whitelists the
      // provider code and redacts/caps detail; re-check shapes here so
      // no other error path can smuggle arbitrary provider fields out.
      const provider = err && err.code === 'billing_unavailable'
        && /^[a-z][a-z0-9_]{2,80}$/.test(err.providerCode || '')
        ? {
          providerCode: err.providerCode,
          providerDetail: String(err.providerDetail || '')
            .replace(/https?:\/\/\S+/gi, '[url]').slice(0, 500),
          providerStatus: Number(err.providerStatus) || null,
        } : {};
      return sendJson(req, res, err.status || 500, {
        error: message,
        ...(errorCode ? { errorCode } : {}),
        ...provider,
      });
    }
  };
}

module.exports = { createRouter, ENDPOINTS, parseAllowedOrigins };
