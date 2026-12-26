'use strict';
/* Package the LG webOS app + native service with ares-package and
   verify the result. NEVER hand-rebuild an .ipk (tar/ar by hand):
   0.6.94/0.6.95 were rebuilt that way, inherited the workspace
   umask (dirs 770, files 660, root:nogroup), and the TV app user
   could not read its own files — installer stuck, app never started.
   ares-package writes world-readable modes and minifies JS/CSS.

   Usage: node backend/scripts/package-webos.js [outdir]
   ares lookup: $ARES_PACKAGE, PATH, ~/workspace/tools/webos-cli. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');

/* --- ipk inspection (pure, unit-tested) --- */

// ar archive -> [{name, data}]
function parseAr(buf) {
  if (buf.slice(0, 8).toString() !== '!<arch>\n') throw new Error('not an ar archive');
  const members = [];
  let off = 8;
  while (off + 60 <= buf.length) {
    const header = buf.slice(off, off + 60).toString();
    const name = header.slice(0, 16).trim().replace(/\/$/, '');
    const size = parseInt(header.slice(48, 58).trim(), 10);
    members.push({ name, data: buf.slice(off + 60, off + 60 + size) });
    off += 60 + size + (size % 2);
  }
  return members;
}

// ustar buffer -> [{name, mode, type}]
function parseTar(buf) {
  const entries = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.slice(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.slice(0, 100).toString().replace(/\0.*$/, '');
    const prefix = header.slice(345, 500).toString().replace(/\0.*$/, '');
    const mode = parseInt(header.slice(100, 108).toString().trim(), 8);
    const size = parseInt(header.slice(124, 136).toString().trim(), 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    entries.push({ name: prefix ? prefix + '/' + name : name, mode, type });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/* The TV runs the app/service as a non-root user: every directory
   must be other-executable and every file other-readable, or the
   app silently never starts (0.6.94). */
function verifyIpk(buf, expectedVersion) {
  const members = parseAr(buf);
  const names = members.map((m) => m.name);
  for (const required of ['debian-binary', 'control.tar.gz', 'data.tar.gz']) {
    if (!names.includes(required)) throw new Error('ipk missing ' + required);
  }
  const data = members.find((m) => m.name === 'data.tar.gz').data;
  const entries = parseTar(zlib.gunzipSync(data));
  const bad = entries.filter((e) => {
    const isDir = e.type === '5' || e.name.endsWith('/');
    return isDir ? (e.mode & 0o005) !== 0o005 : (e.mode & 0o004) === 0;
  });
  if (bad.length) {
    throw new Error('ipk entries not world-readable (app will not start): ' +
      bad.slice(0, 5).map((e) => e.name + ' mode ' + e.mode.toString(8)).join(', '));
  }
  const paths = entries.map((e) => e.name);
  for (const required of [
    'usr/palm/applications/com.kanalisto.app/appinfo.json',
    'usr/palm/applications/com.kanalisto.app/index.html',
    'usr/palm/applications/com.kanalisto.app/js/app.js',
    'usr/palm/packages/com.kanalisto.app/packageinfo.json',
    'usr/palm/services/com.kanalisto.app.service/services.json',
    'usr/palm/services/com.kanalisto.app.service/service.js'
  ]) {
    if (!paths.includes(required)) throw new Error('ipk missing ' + required);
  }
  if (expectedVersion) {
    const control = zlib.gunzipSync(
      members.find((m) => m.name === 'control.tar.gz').data).toString();
    if (!new RegExp('^Version: ' + expectedVersion.replace(/\./g, '\\.') + '$', 'm')
      .test(control)) {
      throw new Error('ipk control version != ' + expectedVersion);
    }
  }
  return entries;
}

/* --- packaging --- */

function findAres() {
  const candidates = [
    process.env.ARES_PACKAGE,
    path.join(os.homedir(), 'workspace/tools/webos-cli/node_modules/.bin/ares-package'),
    'ares-package'
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'pipe' });
      return candidate;
    } catch (e) { /* try next */ }
  }
  throw new Error('ares-package not found. Install it: ' +
    'mkdir -p ~/workspace/tools/webos-cli && cd ~/workspace/tools/webos-cli && ' +
    'npm init -y && npm install @webos-tools/cli');
}

function main() {
  const outdir = path.resolve(process.argv[2] || path.join(root, '..', 'apps'));
  const version = JSON.parse(fs.readFileSync(
    path.join(root, 'apps/webos/appinfo.json'), 'utf8')).version;
  execFileSync(process.execPath,
    [path.join(__dirname, 'generate-icons.js')], { stdio: 'inherit' });
  fs.mkdirSync(outdir, { recursive: true });
  execFileSync(findAres(),
    [path.join(root, 'apps/webos'), path.join(root, 'apps/webos-service'),
     '-o', outdir],
    { stdio: 'inherit' });
  const ipk = path.join(outdir, 'com.kanalisto.app_' + version + '_all.ipk');
  const entries = verifyIpk(fs.readFileSync(ipk), version);
  console.log('OK ' + ipk + ' (' + entries.length +
    ' entries, all world-readable, version ' + version + ')');
}

if (require.main === module) main();
module.exports = { parseAr, parseTar, verifyIpk };
