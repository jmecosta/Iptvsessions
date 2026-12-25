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
  // ownerUserId null is reserved for the public generic sample catalogue.
  addFromM3U(name, m3uText, forcedId, ownerUserId = null) {
    const catalogue = Catalogue.fromM3U(forcedId || this.catalogues.nextId(), name, m3uText, ownerUserId);
    return this.catalogues.save(catalogue);
  }

  // Preferred credential-free ingest: metadata + path templates + provider
  // hash, private to the authenticated owner.
  addFromMetadata(name, channels, providerHash, ownerUserId = null) {
    const catalogue = Catalogue.fromMetadata(
      this.catalogues.nextId(), name, channels, providerHash, ownerUserId);
    return this.catalogues.save(catalogue);
  }

  get(id) { return this.catalogues.get(id); }

  // Authorization: public demo for everyone, private only for its owner.
  // Returns null for missing AND for other users' catalogues (404 either
  // way, so private catalogue ids cannot be enumerated).
  getForUser(id, userId) {
    const catalogue = this.catalogues.get(id);
    return catalogue && catalogue.isVisibleTo(userId) ? catalogue : null;
  }

  listSummaries(userId = null) {
    return this.catalogues.list()
      .filter((c) => c.isVisibleTo(userId))
      .map((c) => c.summary());
  }

  deleteById(id) { return this.catalogues.delete(id); }

  // Account-deletion cascade.
  deleteForUser(userId) { return this.catalogues.deleteByOwner(userId); }

  count() { return this.catalogues.list().length; }
}

module.exports = { CatalogueService };
