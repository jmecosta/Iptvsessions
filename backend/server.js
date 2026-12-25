'use strict';
// Composition root only: build repositories -> services -> router, listen.
// All business logic lives in src/services/*, storage behind
// src/repositories/* interfaces, HTTP in src/http/routes.js.
// Credential-free: backend stores catalogue metadata + path templates and
// hashed provider identity only. See docs/ARCHITECTURE.md and AGENTS.md.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { InMemoryDeviceRepository } = require('./src/repositories/in-memory-device-repository');
const { InMemoryCatalogueRepository } = require('./src/repositories/in-memory-catalogue-repository');
const { PairingService } = require('./src/services/pairing-service');
const { RemoteService } = require('./src/services/remote-service');
const { CatalogueService } = require('./src/services/catalogue-service');
const { createRouter } = require('./src/http/routes');

function buildServer() {
  const deviceRepository = new InMemoryDeviceRepository();
  const catalogueService = new CatalogueService({
    catalogueRepository: new InMemoryCatalogueRepository(),
  });
  const pairingService = new PairingService({ deviceRepository });
  const remoteService = new RemoteService({ deviceRepository });
  try {
    const sample = fs.readFileSync(path.join(__dirname, 'sample.m3u'), 'utf8');
    catalogueService.addFromM3U('Sample (fake data)', sample, 'sample');
  } catch { /* sample.m3u missing: run node generate-sample.js */ }
  const handle = createRouter({ pairingService, remoteService, catalogueService });
  return { server: http.createServer(handle), pairingService, remoteService, catalogueService };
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
