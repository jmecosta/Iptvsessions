'use strict';
// Single responsibility: catalogue use-cases (ingest, search, playlist
// selection). Storage is behind the catalogue repository interface; the
// Catalogue domain object owns indexing/ranking.
const { Catalogue } = require('../catalogue');

class CatalogueService {
  constructor({ catalogueRepository }) {
    if (!catalogueRepository) throw new Error('CatalogueService requires a catalogueRepository');
    this.catalogues = catalogueRepository;
  }

  // Demo/local ingest: raw M3U is stripped to path templates before storage.
  addFromM3U(name, m3uText, forcedId) {
    const catalogue = Catalogue.fromM3U(forcedId || this.catalogues.nextId(), name, m3uText);
    return this.catalogues.save(catalogue);
  }

  // Preferred credential-free ingest: metadata + path templates + provider hash.
  addFromMetadata(name, channels, providerHash) {
    const catalogue = Catalogue.fromMetadata(this.catalogues.nextId(), name, channels, providerHash);
    return this.catalogues.save(catalogue);
  }

  get(id) { return this.catalogues.get(id); }
  listSummaries() { return this.catalogues.list().map((c) => c.summary()); }
  count() { return this.catalogues.list().length; }
}

module.exports = { CatalogueService };
