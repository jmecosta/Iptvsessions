'use strict';
/* TV-local persistence for the JS service (single responsibility).
   LG docs: jailed JS services should save data to /media/internal.
   Credentials + index live ONLY on this TV. Falls back to a temp dir,
   then memory-only, so a read-only jail never breaks loading.

   Encryption at rest: every file is an AES-256-GCM envelope (see
   lib/store-crypto.js); plaintext credentials/index are never written.
   The random 32-byte key is 'store.key' (0600) in the same data dir,
   created on first write. Legacy plaintext files from older versions
   are migrated (rewritten encrypted) on first read. If no key can be
   created/read, the store stays memory-only instead of writing
   plaintext.

   Threat model, honestly: this protects against extraction of the
   data files on their own — a copied/leaked backup, a stray file
   share, another app or user reading the JSON, casual inspection.
   It does NOT protect against an attacker who has full access to the
   TV filesystem, because the key file sits next to the data (there is
   no secure enclave / user passphrase available to a jailed webOS JS
   service), nor against code running as this service. It raises the
   bar from "read one JSON file" to "extract the whole data dir";
   it is not a substitute for device security. */
var fs = require('fs');
var os = require('os');
var path = require('path');
var storeCrypto = require('./store-crypto');

function candidateDirs() {
  var dirs = [];
  if (process.env.KANALISTO_SERVICE_DATA) dirs.push(process.env.KANALISTO_SERVICE_DATA);
  dirs.push('/media/internal/kanalisto');
  dirs.push(path.join(os.tmpdir(), 'kanalisto-service'));
  return dirs;
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); return true; }
  catch (e) {
    try {
      var parent = path.dirname(dir);
      if (parent !== dir) { ensureDir(parent); fs.mkdirSync(dir); return true; }
    } catch (e2) { /* fall through */ }
    return false;
  }
}

function pickDir(dirs) {
  for (var i = 0; i < dirs.length; i++) {
    if (!ensureDir(dirs[i])) continue;
    var probe = path.join(dirs[i], '.probe');
    try {
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return dirs[i];
    } catch (e) { /* try next */ }
  }
  return null;
}

/* options.dirs overrides the candidate data dirs (tests / injection);
   callers use plain `new Store()`. */
function Store(options) {
  var dirs = options && options.dirs ? options.dirs : candidateDirs();
  this.dir = pickDir(dirs);
  this.memory = {};
  this.key = null;
}
Store.prototype.file = function (name) {
  return this.dir ? path.join(this.dir, name) : null;
};
/* Key for decrypting: cached, else the existing key file. Reading
   never creates a key — a missing key means the envelope is
   unreadable (null), and the next write will create a fresh key. */
Store.prototype.readKey = function () {
  if (!this.key && this.dir) this.key = storeCrypto.loadExistingKey(this.dir);
  return this.key;
};
/* Key for encrypting: cached, else load-or-create. If the key file
   vanished under a cached key, re-persist it (adopting a racing
   creator's key if one appeared) so written data stays readable
   after a restart. Null => stay memory-only, never write plaintext. */
Store.prototype.writeKey = function () {
  if (!this.dir) return null;
  if (this.key) {
    if (fs.existsSync(storeCrypto.keyPath(this.dir))) return this.key;
    this.key = storeCrypto.persistKey(this.dir, this.key, true);
    return this.key;
  }
  this.key = storeCrypto.loadOrCreateKey(this.dir);
  return this.key;
};
/* `mode` is accepted for API compatibility; files are always written
   0600 now that they hold encrypted credentials/index. */
Store.prototype.writeJson = function (name, value, mode) {
  this.memory[name] = value;
  var file = this.file(name);
  if (!file) return false;
  var tmp = file + '.tmp';
  try {
    var key = this.writeKey();
    if (!key) return false;
    var envelope = storeCrypto.encryptJson(key, value);
    fs.writeFileSync(tmp, JSON.stringify(envelope), { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch (e) { /* leftover tmp mode */ }
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* gone */ }
    return false;
  }
};
Store.prototype.readJson = function (name) {
  if (this.memory[name] !== undefined) return this.memory[name];
  var file = this.file(name);
  if (!file) return null;
  var parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return null; }
  if (storeCrypto.isEnvelope(parsed)) {
    var key = this.readKey();
    if (!key) return null;
    try {
      var value = storeCrypto.decryptJson(key, parsed);
      this.memory[name] = value;
      return value;
    } catch (e) { return null; } /* corrupt/tampered/wrong key */
  }
  /* Legacy plaintext from an older version: hand the value back and
     rewrite the file encrypted so the plaintext is gone. If the
     rewrite fails (read-only dir, no key) the value still works from
     memory and migration is retried on the next fresh read. */
  this.memory[name] = parsed;
  this.writeJson(name, parsed);
  return parsed;
};
Store.prototype.remove = function (name) {
  delete this.memory[name];
  var file = this.file(name);
  if (file) {
    try { fs.unlinkSync(file); } catch (e) { /* gone */ }
    /* A leftover .tmp from a crashed pre-encryption write could still
       hold plaintext; clear it too. The key file stays: other files
       may still need it, and a random key alone reveals nothing. */
    try { fs.unlinkSync(file + '.tmp'); } catch (e) { /* gone */ }
  }
};

/* Delete every file in the data dir (catalogue, credentials, logos,
   profiles, caches, key): uninstall/reinstall + explicit reset. */
Store.prototype.wipeAll = function () {
  this.memory = {}; this.key = null;
  if (!this.dir) return false;
  try {
    fs.readdirSync(this.dir).forEach(function (name) {
      try { fs.unlinkSync(path.join(this.dir, name)); } catch (e) {}
    }, this);
    return true;
  } catch (e) { return false; }
};

module.exports = { Store: Store, candidateDirs: candidateDirs };
