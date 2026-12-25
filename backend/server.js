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
const { PairingService } = require('./src/services/pairing-service');
const { RemoteService } = require('./src/services/remote-service');
const { CatalogueService } = require('./src/services/catalogue-service');
const { createRouter } = require('./src/http/routes');

function buildServer(opts = {}) {
  const deviceRepository = new InMemoryDeviceRepository();
  const userRepository = new InMemoryUserRepository();
  const sessionRepository = new InMemorySessionRepository();
  const catalogueService = new CatalogueService({
    catalogueRepository: new InMemoryCatalogueRepository(),
  });
  const pairingService = new PairingService({ deviceRepository, now: opts.now });
  const remoteService = new RemoteService({ deviceRepository, now: opts.now });
  const authService = new AuthService({
    userRepository,
    sessionRepository,
    now: opts.now,
    passwordParams: opts.passwordParams,
    // GDPR erasure cascade: own devices + private catalogues go with account.
    onDeleteAccount: (userId) => {
      pairingService.deleteDevicesForUser(userId);
      catalogueService.deleteForUser(userId);
    },
  });
  try {
    const sample = fs.readFileSync(path.join(__dirname, 'sample.m3u'), 'utf8');
    catalogueService.addFromM3U('Sample (fake data)', sample, 'sample');
  } catch { /* sample.m3u missing: run node generate-sample.js */ }
  const handle = createRouter({
    authService, pairingService, remoteService, catalogueService,
    allowedOrigins: opts.allowedOrigins ?? process.env.ALLOWED_ORIGINS,
  });
  return {
    server: http.createServer(handle),
    authService, pairingService, remoteService, catalogueService,
    userRepository, sessionRepository, deviceRepository,
  };
}

const { server } = buildServer();

if (require.main === module) {
  const port = process.env.PORT || 3000;
  server.listen(port, '0.0.0.0', () => {
    console.log(`Kanalisto prototype listening on http://localhost:${port}`);
    console.log(`Try: curl "http://localhost:${port}/catalogues/sample/search?q=sports"`);
  });
}
module.exports = { server, buildServer };
