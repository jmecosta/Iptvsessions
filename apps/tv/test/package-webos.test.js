'use strict';
/* 0.6.94 regression: hand-rebuilt .ipk carried workspace umask
   modes (dirs 770, files 660) and the TV app never started.
   verifyIpk must reject any package the TV user cannot read. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const zlib = require('node:zlib');
const root = path.join(__dirname, '..', '..', '..');
const Pkg = require(path.join(root, 'backend/scripts/package-webos.js'));

function tarEntry(name, mode, type, body) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8);
  header.write((body ? body.length : 0).toString(8).padStart(11, '0') + '\0', 124, 12);
  header.write(type, 156, 1);
  const blocks = [header];
  if (body && body.length) {
    const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
    body.copy(padded);
    blocks.push(padded);
  }
  return Buffer.concat(blocks);
}

function arMember(name, data) {
  const header = Buffer.alloc(60, 0x20);
  header.write(name, 0, 16);
  header.write(String(data.length), 48, 10);
  header.write('`\n', 58, 2);
  return Buffer.concat([header, data,
    data.length % 2 ? Buffer.from('\n') : Buffer.alloc(0)]);
}

function fakeIpk(fileMode, dirMode) {
  const paths = [
    'usr/palm/applications/com.kanalisto.app/appinfo.json',
    'usr/palm/applications/com.kanalisto.app/index.html',
    'usr/palm/applications/com.kanalisto.app/js/app.js',
    'usr/palm/packages/com.kanalisto.app/packageinfo.json',
    'usr/palm/services/com.kanalisto.app.service/services.json',
    'usr/palm/services/com.kanalisto.app.service/service.js'
  ];
  const tar = Buffer.concat([
    tarEntry('usr/palm/applications/com.kanalisto.app/', dirMode, '5'),
    ...paths.map((p) => tarEntry(p, fileMode, '0', Buffer.from('x'))),
    Buffer.alloc(1024)
  ]);
  const control = zlib.gzipSync(Buffer.concat([
    tarEntry('control', 0o666, '0',
      Buffer.from('Package: com.kanalisto.app\nVersion: 0.6.96\n')),
    Buffer.alloc(1024)
  ]));
  return Buffer.concat([
    Buffer.from('!<arch>\n'),
    arMember('debian-binary', Buffer.from('2.0\n')),
    arMember('control.tar.gz', control),
    arMember('data.tar.gz', zlib.gzipSync(tar))
  ]);
}

test('0.6.96 ares-style ipk (777 dirs, 664 files) verifies', () => {
  const entries = Pkg.verifyIpk(fakeIpk(0o664, 0o777), '0.6.96');
  assert.equal(entries.length, 7);
});

test('0.6.94 hand-rebuilt ipk (770 dirs, 660 files) is rejected', () => {
  assert.throws(() => Pkg.verifyIpk(fakeIpk(0o660, 0o770), '0.6.96'),
    /not world-readable/);
});

test('version mismatch is rejected', () => {
  assert.throws(() => Pkg.verifyIpk(fakeIpk(0o664, 0o777), '9.9.9'),
    /control version/);
});
