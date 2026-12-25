'use strict';
// Repository interface: save(catalogue), get(id), list(), nextId().
// Production: DB/object-storage implementation behind the same interface.

class InMemoryCatalogueRepository {
  constructor() { this.map = new Map(); this.counter = 0; }
  nextId() { return `cat-${++this.counter}`; }
  save(catalogue) { this.map.set(catalogue.id, catalogue); return catalogue; }
  get(id) { return this.map.get(id) || null; }
  list() { return [...this.map.values()]; }
}

module.exports = { InMemoryCatalogueRepository };
