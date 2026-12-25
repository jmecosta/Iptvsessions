'use strict';
/* TV-local persistence for the JS service (single responsibility).
   LG docs: jailed JS services should save data to /media/internal.
   Credentials + index live ONLY on this TV. Falls back to a temp dir,
   then memory-only, so a read-only jail never breaks loading. */
var fs = require('fs');
var os = require('os');
var path = require('path');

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

function pickDir() {
  var dirs = candidateDirs();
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

function Store() {
  this.dir = pickDir();
  this.memory = {};
}
Store.prototype.file = function (name) {
  return this.dir ? path.join(this.dir, name) : null;
};
Store.prototype.writeJson = function (name, value, mode) {
  this.memory[name] = value;
  var file = this.file(name);
  if (!file) return false;
  try {
    var tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(value), mode ? { mode: mode } : undefined);
    fs.renameSync(tmp, file);
    return true;
  } catch (e) { return false; }
};
Store.prototype.readJson = function (name) {
  if (this.memory[name] !== undefined) return this.memory[name];
  var file = this.file(name);
  if (!file) return null;
  try {
    var value = JSON.parse(fs.readFileSync(file, 'utf8'));
    this.memory[name] = value;
    return value;
  } catch (e) { return null; }
};
Store.prototype.remove = function (name) {
  delete this.memory[name];
  var file = this.file(name);
  if (file) { try { fs.unlinkSync(file); } catch (e) { /* gone */ } }
};

module.exports = { Store: Store, candidateDirs: candidateDirs };
