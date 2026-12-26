'use strict';
// Thin HTTP layer: parse request, authenticate, call a service, send JSON.
// No business logic here — see src/services/*. Dependencies are injected.
//
// Auth model:
// - Public: GET /health, POST /pairing (TV creates code; no password on TV).
// - Session bearer token (AuthService): pairing claim, encrypted playlist
//   relay, commands, encrypted preferences/snapshot reads, account.
// - Scoped device token (PairingService): TV polls commands/relay/prefs,
//   acks, reports status, uploads encrypted snapshot chunks.
// Zero backend catalogue metadata: catalogue endpoints answer 410 Gone;
// catalogue/remote payloads are ciphertext relay only. Sole plaintext
// exception: sync preferences, allowlisted country/topic/order only.
const { isSafeDiagnosticCode } = require('../validation');
const { SECURITY_HEADERS } = require('./security-headers');

const ENDPOINTS = [
  'GET / (public landing; signed-in -> /app), /app (phone PWA), /landing alias',
  'GET /health -> {status, catalogues:0, devices, storage}',
  'POST /auth/register|login -> 410 Gone (passwordless: Google/Apple/Microsoft/GitHub/magic link)',
  'POST /auth/magic-link/request {email} -> generic ok, emails 15-min single-use sign-in link',
  'POST /auth/magic-link/confirm {token, totpCode?} -> {user, token, expiresAt} (creates account on first use)',
  'POST /auth/logout (session token)',
  'GET /auth/me (session token)',
  'DELETE /auth/me (session token) {confirmation:"DELETE"} — deletes account, devices, encrypted blobs',
  'GET /auth/me/export (session) — GDPR data export JSON (no secrets, no card data, no catalogue metadata)',
  'PUT /auth/me/trending-consent (session) {enabled} — blinded trending opt-in (default off)',
  'PUT /auth/me/phone-key (session) {publicKeyJwk} — phone key TVs encrypt snapshots to (no private material)',
  'GET /auth/me/sync-preferences (session) -> {preferences:{defaultCountry,visibleCountries,countryOrder,hideOtherCountries,hiddenTopics,topicOrder}|null, updatedAt} — country/topic/order only, never titles/favourites/credentials',
  'PUT /auth/me/sync-preferences (session) {preferences:{...allowlisted subset}, updatedAt?} — last-write-wins, stale writes ignored',
  'GET|PUT /devices/:id/sync-preferences (device token) — same account sync preferences for the paired TV',
  'POST /auth/verify-email {token} — confirm email (hashed token, 24h)',
  'POST /auth/verify-email/resend (session) {email?}',
  'POST /auth/totp/setup|confirm (session) — optional 2FA (mandatory for admins) + recovery codes (shown once); POST /auth/totp/disable {totpCode|recoveryCode} for non-admins',
  'POST /auth/totp/reset (session) {recoveryCode} — reset 2FA; /reset/google/start + /reset/google = provider reauth variant',
  'POST /auth/totp/reset/email (session) — email a hashed single-use 30-min reset link (503 mailer_not_configured when RESEND/SMTP unset); POST /auth/totp/reset/email/confirm {token} — landing-page confirm, then mandatory setup',
  'GET /admin/users?q= (admin + 2FA) — accounts, masked emails; GET /admin/users/:id detail devices; POST /admin/users/:id/reveal-email audited',
  'POST /admin/users/:id/disable|enable|reset-2fa|mark-verified|resend-confirmation, DELETE /admin/users/:id, GET /admin/audit (admin + 2FA, audited)',
  'GET /auth/providers -> {providers:[{name, enabled}], mailerEnabled, magicLinkEnabled}',
  'GET /auth/oauth/:provider/start (optional session = link mode) -> {authorizationUrl}',
  'GET /auth/oauth/:provider/callback?code&state -> redirect to frontend with one-time oauth_code',
  'POST /auth/oauth/exchange {code} -> {user, token, expiresAt}',
  'GET /auth/identities (session) — linked social providers',
  'DELETE /auth/identities/:provider (session) — unlink',
  'ANY /catalogues* -> 410 Gone (zero backend catalogue metadata)',
  'POST /pairing {deviceName, platform, publicKeyJwk} -> {deviceId, deviceToken, pairingCode, expiresAt}',
  'POST /pairing/claim (session) {code, controllerName} -> {deviceId, controllerToken, publicKeyJwk, onboardingStatus}',
  'GET /devices/:id (session owner) -> device + publicKeyJwk + onboardingStatus',
  'GET /devices/:id/info (device token or session owner) -> paired account email, device, storage mode (no credentials, no catalogue)',
  'PUT /devices/:id/public-key (device token) {publicKeyJwk}',
  'GET /devices/:id/phone-key (device token) -> paired owner phone publicKeyJwk or 404',
  'PUT /devices/:id/trending-consent (device token) {enabled} — blinded trending opt-in (default off)',
  'GET /devices/:id/onboarding (device token or session owner) -> onboarding status',
  'POST /devices/:id/playlist (session owner) {mode:"tv-fetch"|"encrypted-import", encryptedCredentials} — ciphertext only; no channels/providerHash/catalogueId',
  'POST /devices/:id/playlist/fetch -> 410 Gone (no backend playlist fetch)',
  'ANY /devices/:id/catalogue* -> 410 Gone (zero backend catalogue metadata)',
  'POST /devices/:id/onboarding/error (device token) {message,code} — TV reports playlist load failure for the phone',
  'POST /devices/:id/credential-relay (session owner) {purpose:"tv-fetch"|"encrypted-import"|"device-sync", algorithm, wrappedKey|ephemeralPublicKeyJwk, iv, ciphertext} — device-sync = phone-approved restore/sync bundle, ciphertext only',
  'PUT /devices/:id/sync-bundle (device token) {algorithm, wrappedKey|ephemeralPublicKeyJwk, iv, ciphertext} — TV->phone device-sync bundle encrypted to the phone key, 7d TTL relay',
  'GET /devices/:id/sync-bundle (session owner) -> ciphertext bundle; DELETE = ack after phone decrypts it into its encrypted local store',
  'GET /devices/:id/credential-relay (device token) — single delivery, ciphertext only',
  'POST /devices/:id/credential-relay/ack (device token) {relayId} — deletes relay',
  'PUT /devices/:id/preferences (session owner) {encryptedPreferences:{algorithm,wrappedKey|ephemeralPublicKeyJwk,iv,ciphertext}}',
  'GET /devices/:id/preferences (device token -> ciphertext; session owner -> {updatedAt, encrypted:true})',
  'POST /devices/:id/snapshot/chunks (device token) {snapshotId,chunkIndex,totalChunks,algorithm,wrappedKey|ephemeralPublicKeyJwk,iv,ciphertext} — 24h TTL',
  'GET /devices/:id/snapshot (session owner) -> manifest + encrypted chunks (?chunk=N for one chunk)',
  'DELETE /devices/:id/snapshot (session owner) — ack, deletes snapshot relay',
  'POST /devices/:id/onboarding/ready (device token)',
  'GET /devices (session) — own TVs',
  'DELETE /devices/:id (session) — revoke own TV',
  'POST /devices/:id/commands (session, own device) {encryptedCommand:{...}} or {type:pause|resume|stop|channel_up|channel_down|request_snapshot|request_sync_bundle}',
  'GET /devices/:id/commands?wait=20000 (device token, long-poll) — commands as stored',
  'POST /devices/:id/commands/:commandId/ack (device token)',
  'POST /devices/:id/state (device token) {status} only',
  'GET /devices/:id/state (session owner or device token)',
  'GET /billing/status (session) — trial/subscription entitlement',
  'POST /billing/checkout (session) {plan: yearly} — Paddle hosted checkout transaction, no card data',
  'POST /billing/webhook/paddle — Paddle notification, signature-verified, unlocks plan',
  'GET /trending?limit=20 (session or any device token) -> {epochId, epochKey, threshold:5, trending:[{token,plays,totalPlays}]}',
  'POST /trending/play (session, consent on) {epochId, token} — blinded token only, rate limited',
  'POST /devices/:id/trending/play (device token, device consent on) {epochId, token}',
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

function createRouter({ authService, oauthService, pairingService, remoteService, onboardingService, credentialRelayService, trendingService, encryptedBlobService, syncPreferencesService = null, allowedOrigins, staticFileService, storageMode = 'memory', dataExportService = null, adminService = null, audit = null, billingService = null, sourceConnect = {} }) {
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
  // Unverified-email limits: pairing/playlist need a confirmed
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

  // Zero backend catalogue metadata: retired catalogue surface.
  function gone(req, res) {
    return sendJson(req, res, 410, {
      error: 'Catalogue storage removed: catalogue data stays on your devices and travels as ciphertext only',
      errorCode: 'catalogue_gone',
    });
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
          status: 'ok', catalogues: 0,
          devices: pairingService.countDevices(),
          uptimeSeconds: Math.round(process.uptime()), storage: storageMode,
        });
      }

      // Account auth, passwordless (Google/Apple/Microsoft/GitHub/magic link).
      // Playlist credentials never reach the backend.
      if (req.method === 'POST' && (url.pathname === '/auth/register'
          || url.pathname === '/auth/login'
          || url.pathname === '/auth/password-reset/request')) {
        await readJson(req).catch(() => ({}));
        return sendJson(req, res, 410, {
          error: 'Kanalisto is passwordless — sign in with Google, Apple, Microsoft, GitHub, or an email magic link',
          errorCode: 'passwordless',
        });
      }
      if (req.method === 'POST' && url.pathname === '/auth/magic-link/request') {
        return sendJson(req, res, 200,
          await authService.requestMagicLink(await readJson(req), { sourceKey }));
      }
      if (req.method === 'POST' && url.pathname === '/auth/magic-link/confirm') {
        const data = await readJson(req);
        return sendJson(req, res, 200,
          authService.confirmMagicLink(data.token, data, { sourceKey }));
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
        return sendJson(req, res, 200, authService.deleteAccount(user.id, data.confirmation || data.password));
      }
      if (req.method === 'GET' && url.pathname === '/auth/me/export') {
        const user = requireUser(req, res);
        if (!user) return;
        if (audit) audit.log('account.export', { userId: user.id });
        return sendJson(req, res, 200, dataExportService.exportForUser(user));
      }
      if (req.method === 'PUT' && url.pathname === '/auth/me/trending-consent') {
        const user = requireUser(req, res);
        if (!user) return;
        const data = await readJson(req);
        return sendJson(req, res, 200, authService.setTrendingConsent(user.id, data.enabled));
      }
      if (req.method === 'PUT' && url.pathname === '/auth/me/phone-key') {
        const user = requireUser(req, res);
        if (!user) return;
        const data = await readJson(req);
        return sendJson(req, res, 200, authService.setPhonePublicKey(user.id, data.publicKeyJwk));
      }
      if (syncPreferencesService && req.method === 'GET' && url.pathname === '/auth/me/sync-preferences') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user)) return;
        return sendJson(req, res, 200, syncPreferencesService.get(user.id));
      }
      if (syncPreferencesService && req.method === 'PUT' && url.pathname === '/auth/me/sync-preferences') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user) || !requireEntitled(req, res, user)) return;
        return sendJson(req, res, 200,
          syncPreferencesService.put(user.id, await readJson(req)));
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
      if (req.method === 'POST' && url.pathname === '/auth/totp/reset/email/request') {
        const data = await readJson(req).catch(() => ({}));
        return sendJson(req, res, 200,
          await authService.requestTotpResetEmailByEmail(data.email, { sourceKey }));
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
      // Social login (Google/Facebook OAuth; disabled gracefully when env
      // config is missing). Session tokens never travel in URLs: callback
      // redirects with a one-time exchange code only.
      if (oauthService && req.method === 'GET' && url.pathname === '/auth/providers') {
        const mailerEnabled = !!(authService.mailerConfigured && authService.mailerConfigured());
        return sendJson(req, res, 200, { providers: oauthService.listProviders(),
          mailerEnabled, magicLinkEnabled: mailerEnabled,
          // Public client IDs for in-browser source connect flows
          // (Twitch implicit OAuth). Tokens never reach this backend.
          sourceConnect: { twitchClientId: sourceConnect.twitchClientId || '' } });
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
        if ((req.method === 'GET' || req.method === 'POST') && parts[3] === 'callback') {
          try {
            // Apple uses response_mode=form_post; others use query.
            let form = {};
            if (req.method === 'POST') {
              form = Object.fromEntries(new URLSearchParams(await readBody(req)));
            }
            const result = await oauthService.complete(provider, {
              code: form.code || url.searchParams.get('code'),
              state: form.state || url.searchParams.get('state'),
              error: form.error || url.searchParams.get('error'),
              formUser: form.user || null,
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
        const pairing = pairingService.createPairing(await readJson(req));
        // Durable before displayed: a deploy/restart between the TV
        // showing the code and the phone claiming it must not make
        // the code invalid.
        await pairingService.flushPersistence();
        return sendJson(req, res, 201, pairing);
      }
      if (req.method === 'POST' && url.pathname === '/pairing/claim') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user) || !requireVerified(req, res, user) || !requireEntitled(req, res, user)) return;
        const data = await readJson(req);
        const claim = pairingService.claimPairing(data.code, {
          controllerName: data.controllerName,
          sourceKey,
          userId: user.id,
        });
        await pairingService.flushPersistence();
        return sendJson(req, res, 200, claim);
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
          return sendJson(req, res, 200, {
            account: owner ? { email: authService.publicUser(owner).email } : null,
            device: {
              deviceId: info.deviceId, deviceName: info.deviceName, platform: info.platform,
              createdAt: info.createdAt, lastSeenAt: info.lastSeenAt,
              onboardingStatus: info.onboardingStatus,
              shareTrending: info.shareTrending,
            },
            storage: storageMode,
          });
        }
        if (req.method === 'GET' && parts[2] === 'phone-key' && parts.length === 3) {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const info = pairingService.infoForDevice(deviceId);
          const publicKeyJwk = info && info.ownerUserId
            ? authService.getPhonePublicKey(info.ownerUserId) : null;
          return publicKeyJwk
            ? sendJson(req, res, 200, { publicKeyJwk })
            : sendJson(req, res, 404, { error: 'No phone key registered for the paired account' });
        }
        if (req.method === 'PUT' && parts[2] === 'trending-consent' && parts.length === 3) {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const data = await readJson(req);
          return sendJson(req, res, 200, pairingService.setShareTrending(deviceId, data.enabled));
        }
        // Retired catalogue surface for this device.
        if (parts[2] === 'catalogue') return gone(req, res);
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
        if (parts[2] === 'playlist' && parts[3] === 'fetch') return gone(req, res);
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
        if (syncPreferencesService && parts[2] === 'sync-preferences' && parts.length === 3
            && (req.method === 'GET' || req.method === 'PUT')) {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const ownerId = pairingService.infoForDevice(deviceId)?.ownerUserId || null;
          if (!ownerId) return sendJson(req, res, 404, { error: 'TV is not paired to an account yet' });
          if (req.method === 'GET') {
            return sendJson(req, res, 200, syncPreferencesService.get(ownerId));
          }
          return sendJson(req, res, 200,
            syncPreferencesService.put(ownerId, await readJson(req)));
        }
        if (encryptedBlobService && req.method === 'GET' && parts[2] === 'preferences' && parts.length === 3) {
          const isDevice = pairingService.authenticate(deviceId, bearer(req)) === 'device';
          if (isDevice) {
            const prefs = encryptedBlobService.getPreferencesForDevice(deviceId);
            return prefs ? sendJson(req, res, 200, prefs)
              : sendJson(req, res, 404, { error: 'No encrypted preferences for this TV yet' });
          }
          const user = optionalUser(req);
          if (!(user && pairingService.isOwner(deviceId, user.id))) {
            return sendJson(req, res, user ? 404 : 401, { error: user ? 'Device not found' : 'Sign in required' });
          }
          return sendJson(req, res, 200, encryptedBlobService.preferencesStatus(deviceId));
        }
        if (encryptedBlobService && req.method === 'PUT' && parts[2] === 'preferences' && parts.length === 3) {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user) || !requireEntitled(req, res, user)) return;
          return sendJson(req, res, 200,
            encryptedBlobService.putPreferences(deviceId, user.id, await readJson(req)));
        }
        if (encryptedBlobService && req.method === 'POST' && parts[2] === 'snapshot' && parts[3] === 'chunks') {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const ownerId = pairingService.infoForDevice(deviceId)?.ownerUserId || null;
          return sendJson(req, res, 201,
            encryptedBlobService.putSnapshotChunk(deviceId, ownerId, await readJson(req)));
        }
        if (encryptedBlobService && req.method === 'GET' && parts[2] === 'snapshot' && parts.length === 3) {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user)) return;
          const chunkParam = url.searchParams.get('chunk');
          const snapshot = encryptedBlobService.getSnapshot(deviceId, {
            chunk: chunkParam == null ? null : parseInt(chunkParam, 10),
          });
          if (!snapshot || (chunkParam != null && !snapshot.chunk)) {
            return sendJson(req, res, 404, { error: 'No encrypted snapshot for this TV' });
          }
          return sendJson(req, res, 200, snapshot);
        }
        if (encryptedBlobService && req.method === 'DELETE' && parts[2] === 'snapshot' && parts.length === 3) {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user)) return;
          return sendJson(req, res, 200,
            { deleted: encryptedBlobService.deleteSnapshot(deviceId) });
        }
        if (encryptedBlobService && req.method === 'PUT' && parts[2] === 'sync-bundle' && parts.length === 3) {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const ownerId = pairingService.infoForDevice(deviceId)?.ownerUserId || null;
          if (!ownerId) return sendJson(req, res, 404, { error: 'TV is not paired to an account yet' });
          return sendJson(req, res, 200,
            encryptedBlobService.putSyncBundle(deviceId, ownerId, await readJson(req)));
        }
        if (encryptedBlobService && req.method === 'GET' && parts[2] === 'sync-bundle' && parts.length === 3) {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user)) return;
          const bundle = encryptedBlobService.getSyncBundle(deviceId);
          return bundle ? sendJson(req, res, 200, bundle)
            : sendJson(req, res, 404, { error: 'No sync bundle relayed for this TV' });
        }
        if (encryptedBlobService && req.method === 'DELETE' && parts[2] === 'sync-bundle' && parts.length === 3) {
          const user = requireDeviceOwner(req, res, deviceId);
          if (!user || !requireTotp(req, res, user)) return;
          return sendJson(req, res, 200,
            { deleted: encryptedBlobService.deleteSyncBundle(deviceId) });
        }
        if (trendingService && req.method === 'POST' && parts[2] === 'trending' && parts[3] === 'play') {
          if (!pairingService.deviceExists(deviceId)) return sendJson(req, res, 404, { error: 'Device not found' });
          if (!requireDeviceRole(req, res, deviceId, ['device'])) return;
          const data = await readJson(req);
          return sendJson(req, res, 201, trendingService.recordPlay(data, `device:${deviceId}`,
            { consent: pairingService.getShareTrending(deviceId) }));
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

      // Blinded trending: reads need a session or any device token (the
      // epoch key is only handed to authenticated clients); writes need
      // stored opt-in consent (session user / device flag).
      if (trendingService && req.method === 'GET' && url.pathname === '/trending') {
        const user = optionalUser(req);
        const device = user ? null : pairingService.authenticateAny(bearer(req));
        if (!user && !device) return sendJson(req, res, 401, { error: 'Sign in required' });
        return sendJson(req, res, 200, trendingService.trending(url.searchParams.get('limit')));
      }
      if (trendingService && req.method === 'POST' && url.pathname === '/trending/play') {
        const user = requireUser(req, res);
        if (!user || !requireTotp(req, res, user)) return;
        const stored = authService.getAccountById(user.id);
        return sendJson(req, res, 201, trendingService.recordPlay(
          await readJson(req), `user:${user.id}`,
          { consent: !!(stored && stored.shareTrending === true) }));
      }

      if (parts[0] === 'catalogues') return gone(req, res);
      return sendJson(req, res, 404, { error: 'Not found', endpoints: ENDPOINTS });
    } catch (err) {
      // Redact URLs from every error: a playlist URL can embed credentials
      // and must never reach a response body or log via an error path.
      const message = String((err && err.message) || 'Internal error')
        .replace(/https?:\/\/\S+/gi, '[url]');
      // Safe diagnostic code only (dns/tls/http_status_403/…): whitelisted
      // shape, never a URL/host/credential, so the phone can show it.
      const KNOWN_CODES = ['totp_required', 'totp_setup_required', 'passwordless', 'admin_totp_required', 'email_unverified', 'mailer_not_configured', 'email_send_failed', 'trial_expired', 'billing_not_configured', 'billing_unavailable', 'trending_consent_required', 'catalogue_gone'];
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
