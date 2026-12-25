'use strict';
// Composition root only: build repositories -> services -> router, listen.
// All business logic lives in src/services/*, storage behind
// src/repositories/* interfaces, HTTP in src/http/routes.js.
// Credential-free: backend stores catalogue metadata + path templates and
// hashed provider identity only; Kanalisto account passwords are scrypt
// hashes, session/device tokens are hash-only. See docs/ARCHITECTURE.md.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { InMemoryDeviceRepository } = require('./src/repositories/in-memory-device-repository');
const { InMemoryCatalogueRepository } = require('./src/repositories/in-memory-catalogue-repository');
const { InMemoryUserRepository } = require('./src/repositories/in-memory-user-repository');
const { InMemorySessionRepository } = require('./src/repositories/in-memory-session-repository');
const { AuthService } = require('./src/services/auth-service');
const { OAuthService } = require('./src/services/oauth-service');
const { GoogleOAuthProvider, FacebookOAuthProvider } = require('./src/services/oauth-providers');
const { InMemoryIdentityRepository } = require('./src/repositories/in-memory-identity-repository');
const { PairingService } = require('./src/services/pairing-service');
const { RemoteService } = require('./src/services/remote-service');
const { CatalogueService } = require('./src/services/catalogue-service');
const { CredentialRelayService } = require('./src/services/credential-relay-service');
const { OnboardingService } = require('./src/services/onboarding-service');
const { InMemoryRelayRepository } = require('./src/repositories/in-memory-relay-repository');
const { InMemoryTrendingRepository } = require('./src/repositories/in-memory-trending-repository');
const { TrendingService } = require('./src/services/trending-service');
const { PreferencesService } = require('./src/services/preferences-service');
const { InMemoryPreferencesRepository } = require('./src/repositories/in-memory-preferences-repository');
const { createRouter } = require('./src/http/routes');
const { DataProtector } = require('./src/data-protection');
const { AuditLogger } = require('./src/audit-log');
const { RetentionService } = require('./src/services/retention-service');
const { DataExportService } = require('./src/services/data-export-service');
const { AdminService } = require('./src/services/admin-service');
const { mailerFromEnv } = require('./src/services/mailer');
const { StaticFileService } = require('./src/services/static-file-service');
const { BillingService } = require('./src/services/billing-service');
const { PaddleClient } = require('./src/services/paddle-client');

function buildServer(opts = {}) {
  // Storage behind repository interfaces: Postgres adapters when
  // DATABASE_URL is set (see buildServerAsync), in-memory otherwise.
  const repos = opts.repositories || {};
  // GDPR hardening: HMAC lookup hashes + AES-GCM at rest. Production
  // refuses to boot without DATA_PEPPER + DATA_ENCRYPTION_KEY (env only).
  const protector = opts.protector || DataProtector.fromEnv(opts.env || process.env);
  const audit = opts.audit || new AuditLogger({ protector });
  const deviceRepository = repos.deviceRepository || new InMemoryDeviceRepository();
  const userRepository = repos.userRepository || new InMemoryUserRepository();
  const sessionRepository = repos.sessionRepository || new InMemorySessionRepository();
  const catalogueService = new CatalogueService({
    catalogueRepository: repos.catalogueRepository || new InMemoryCatalogueRepository(),
  });
  const relayRepository = repos.relayRepository || new InMemoryRelayRepository();
  const credentialRelayService = new CredentialRelayService({
    relayRepository, deviceRepository, now: opts.now,
  });
  let preferencesService; // assigned below; revoke cascade references lazily
  const pairingService = new PairingService({
    deviceRepository, now: opts.now, protector,
    onRevokeDevice: (deviceId) => {
      credentialRelayService.deleteForDevice(deviceId);
      if (preferencesService) preferencesService.deleteForDevice(deviceId);
    },
  });
  const onboardingService = new OnboardingService({
    deviceRepository, catalogueService, credentialRelayService, now: opts.now,
    playlistFetcher: opts.playlistFetcher,
    credentialEncryptor: opts.credentialEncryptor,
    fetchRateLimiter: opts.fetchRateLimiter,
  });
  const remoteService = new RemoteService({ deviceRepository, now: opts.now });
  const trendingRepository = repos.trendingRepository || new InMemoryTrendingRepository();
  const trendingService = new TrendingService({ trendingRepository, now: opts.now });
  preferencesService = new PreferencesService({
    preferencesRepository: repos.preferencesRepository || new InMemoryPreferencesRepository(), now: opts.now });
  const identityRepository = repos.identityRepository || new InMemoryIdentityRepository();
  let oauthService; // assigned below; delete cascade references it lazily
  const authService = new AuthService({
    userRepository,
    sessionRepository,
    now: opts.now,
    passwordParams: opts.passwordParams,
    protector, audit,
    mailer: opts.mailer || mailerFromEnv(opts.env || process.env),
    adminEmails: opts.adminEmails
      ?? String((opts.env || process.env).ADMIN_EMAILS || '').split(','),
    publicBaseUrl: opts.publicBaseUrl
      ?? (opts.env || process.env).OAUTH_FRONTEND_URL
      ?? (opts.env || process.env).PUBLIC_BASE_URL ?? '',
    // GDPR erasure cascade: own devices + private catalogues go with account.
    onDeleteAccount: (userId) => {
      pairingService.deleteDevicesForUser(userId);
      catalogueService.deleteForUser(userId);
      if (oauthService) oauthService.deleteForUser(userId);
    },
  });
  // Social login: env-only config, providers disabled when unset.
  // See docs/AUTH-SOCIAL.md for creating the provider apps.
  const oauthConfig = opts.oauth || {
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
    facebookClientId: process.env.FACEBOOK_CLIENT_ID,
    facebookClientSecret: process.env.FACEBOOK_CLIENT_SECRET,
    redirectBase: process.env.OAUTH_REDIRECT_BASE,
    frontendUrl: process.env.OAUTH_FRONTEND_URL,
  };
  oauthService = new OAuthService({
    providers: [
      new GoogleOAuthProvider({ clientId: oauthConfig.googleClientId, clientSecret: oauthConfig.googleClientSecret }),
      new FacebookOAuthProvider({ clientId: oauthConfig.facebookClientId, clientSecret: oauthConfig.facebookClientSecret }),
    ],
    identityRepository,
    authService,
    redirectBase: oauthConfig.redirectBase,
    frontendUrl: oauthConfig.frontendUrl,
    httpClient: opts.oauthHttpClient,
    now: opts.now,
    protector, audit,
  });
  const dataExportService = new DataExportService({
    authService, oauthService, pairingService, catalogueService, preferencesService, now: opts.now,
  });
  const adminService = new AdminService({
    authService, pairingService, catalogueService, oauthService, protector, audit,
  });
  // Billing: 7-day trial + Paddle hosted checkout (sandbox default).
  // Env-only config (docs/PAYMENTS.md); gating enforces only when
  // Paddle keys/prices are set, so unconfigured deploys never lock out.
  const billingService = opts.billingService || new BillingService({
    userRepository,
    paddle: opts.paddle || PaddleClient.fromEnv(opts.env || process.env),
    now: opts.now, audit,
    enforced: opts.billingEnforced
      ?? (/^(1|true)$/i.test(String((opts.env || process.env).BILLING_ENFORCED || '')) ? true : null),
  });
  const retentionService = new RetentionService({
    sessionRepository, deviceRepository, relayRepository, trendingService, now: opts.now,
  });
  retentionService.prune(); // boot-time retention sweep
  try {
    const sample = fs.readFileSync(path.join(__dirname, 'sample.m3u'), 'utf8');
    if (!catalogueService.get('sample')) catalogueService.addFromM3U('Sample (fake data)', sample, 'sample');
  } catch { /* sample.m3u missing: run node generate-sample.js */ }
  // Same-origin phone flow: GET / serves the PWA (sign in, pair, add
  // playlist, remote), /landing the marketing page, API paths stay API.
  // Render builds from the repo root (see render.yaml) so apps/pwa and
  // web/landing are present next to backend/ in the deploy.
  const repoRoot = path.resolve(__dirname, '..');
  const staticFileService = opts.staticFileService || new StaticFileService({
    mounts: opts.staticMounts || [
      { prefix: '/landing', root: path.join(repoRoot, 'web', 'landing') },
      // Phone Termux installer: curl it from
      // /downloads/install-kanalisto-tv.sh (only .sh served from scripts/).
      { prefix: '/downloads', root: path.join(repoRoot, 'scripts'), allowedExtensions: ['.sh'] },
      { prefix: '/', root: path.join(repoRoot, 'apps', 'pwa') },
    ],
    fileSystem: fs.promises,
  });
  const handle = createRouter({
    authService, oauthService, pairingService, remoteService, catalogueService,
    onboardingService, credentialRelayService, trendingService, preferencesService, staticFileService,
    dataExportService, adminService, audit, billingService,
    allowedOrigins: opts.allowedOrigins ?? process.env.ALLOWED_ORIGINS,
    storageMode: opts.storageMode || (opts.repositories ? 'postgres' : 'memory'),
  });
  return {
    server: http.createServer(handle),
    authService, oauthService, pairingService, remoteService, catalogueService,
    onboardingService, credentialRelayService, trendingService, preferencesService, trendingRepository, relayRepository,
    userRepository, sessionRepository, deviceRepository, identityRepository, staticFileService,
    protector, audit, retentionService, dataExportService, adminService, billingService,
  };
}

/* With DATABASE_URL set, accounts/devices/catalogues/preferences/
   trending/oauth identities persist in Postgres across restarts
   (free Neon setup: docs/PERSISTENCE.md). Without it, everything is
   in-memory and resets on restart (local dev default). */
async function buildServerAsync(opts = {}) {
  const databaseUrl = opts.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl && !opts.pgPool) return buildServer(opts);
  const { PostgresStore, createPool } = require('./src/repositories/postgres-store');
  const { createPostgresRepositories } = require('./src/repositories/postgres-repositories');
  const protector = opts.protector || DataProtector.fromEnv(opts.env || process.env);
  const store = new PostgresStore({ pool: opts.pgPool || createPool(databaseUrl), protector });
  const repositories = await createPostgresRepositories(store, { now: opts.now, protector });
  const built = buildServer({ ...opts, repositories, protector, storageMode: 'postgres' });
  built.postgresStore = store;
  return built;
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  buildServerAsync()
    .then(({ server, postgresStore, retentionService }) => {
      const sweep = setInterval(() => retentionService.prune(), 60 * 60 * 1000);
      sweep.unref();
      server.listen(port, '0.0.0.0', () => {
        console.log(`Kanalisto listening on http://localhost:${port} ` +
          `(phone app at /, API same-origin, storage: ${postgresStore ? 'postgres' : 'memory'})`);
      });
    })
    .catch((err) => {
      // Fail loudly: silently falling back to memory would lose accounts.
      console.error(`Database init failed (${err.code || err.message}). ` +
        'Check DATABASE_URL (docs/PERSISTENCE.md).');
      process.exit(1);
    });
}
module.exports = { buildServer, buildServerAsync };
