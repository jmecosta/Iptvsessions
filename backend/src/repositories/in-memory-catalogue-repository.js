'use strict';
// Repository interface: save(catalogue), get(id), list(), nextId(),
// delete(id), deleteByOwner(userId).
// Production: DB/object-storage implementation behind the same interface.

class InMemoryCatalogueRepository {
  constructor() { this.map = new Map(); this.counter = 0; }
  nextId() { return `cat-${++this.counter}`; }
  save(catalogue) { this.map.set(catalogue.id, catalogue); return catalogue; }
  get(id) { return this.map.get(id) || null; }
  list() { return [...this.map.values()]; }
  delete(id) { return this.map.delete(id); }
  deleteByOwner(userId) {
    let removed = 0;
    for (const catalogue of [...this.map.values()]) {
      if (catalogue.ownerUserId === userId) { this.map.delete(catalogue.id); removed++; }
    }
    return removed;
  }
}

module.exports = { InMemoryCatalogueRepository };
