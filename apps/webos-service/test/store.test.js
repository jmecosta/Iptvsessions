'use strict';
/* Store encryption-at-rest tests: AES-256-GCM envelope on disk,
   plaintext credentials/index never written, legacy migration,
   tamper -> null, memory-only fallback. Fake values only. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const svcRoot = path.join(__dirname, '..', 'com.kanalisto.app.service');
const { Store } = require(path.join(svcRoot, 'lib', 'store'));

const SECRET = {
  providerBase: 'http://provider.example:8080',
  username: 'demo-user',
  password: 'demo-pass',
  channels: [{ name: 'Finland One HD', group: 'Finland' }]
};
const SECRET_STRINGS = ['demo-user', 'demo-pass', 'provider.example', 'Finland One HD'];

function withDataDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanalisto-store-'));
  const prev = process.env.KANALISTO_SERVICE_DATA;
  process.env.KANALISTO_SERVICE_DATA = dir;
  try { return fn(dir); }
  finally {
    if (prev === undefined) delete process.env.KANALISTO_SERVICE_DATA;
    else process.env.KANALISTO_SERVICE_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assertNoPlaintext(raw) {
  for (const s of SECRET_STRINGS)
    assert.ok(!raw.includes(s), `on-disk file must not contain ${s}`);
}

function assertMode0600(file) {
  if (process.platform === 'win32') return;
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, `${file} mode`);
}

test('store: roundtrip across instances, envelope on disk, no plaintext', () => {
  withDataDir((dir) => {
    const store = new Store();
    assert.equal(store.dir, dir);
    assert.equal(store.writeJson('credentials.json', SECRET, 0o600), true);
    assert.deepEqual(store.readJson('credentials.json'), SECRET);

    const file = path.join(dir, 'credentials.json');
    const raw = fs.readFileSync(file, 'utf8');
    assertNoPlaintext(raw);
    const envelope = JSON.parse(raw);
    assert.equal(envelope.v, 1);
    assert.equal(envelope.alg, 'aes-256-gcm');
    assert.equal(Buffer.from(envelope.iv, 'base64').length, 12);
    assert.equal(Buffer.from(envelope.tag, 'base64').length, 16);
    assert.ok(Buffer.from(envelope.data, 'base64').length > 0);
    assertMode0600(file);
    assert.ok(!fs.existsSync(file + '.tmp'), 'no tmp left behind');

    const keyFile = path.join(dir, 'store.key');
    assert.equal(fs.statSync(keyFile).size, 32);
    assertMode0600(keyFile);

    // Fresh instance (service restart) decrypts with the key file.
    assert.deepEqual(new Store().readJson('credentials.json'), SECRET);
    // Missing name reads as null, not a throw.
    assert.equal(new Store().readJson('nope.json'), null);
  });
});

test('store: each write uses a fresh IV (same value, different ciphertext)', () => {
  withDataDir((dir) => {
    const store = new Store();
    store.writeJson('a.json', SECRET);
    const first = fs.readFileSync(path.join(dir, 'a.json'), 'utf8');
    store.writeJson('a.json', SECRET);
    const second = fs.readFileSync(path.join(dir, 'a.json'), 'utf8');
    assert.notEqual(JSON.parse(first).iv, JSON.parse(second).iv);
    assert.notEqual(first, second);
    assert.deepEqual(new Store().readJson('a.json'), SECRET);
  });
});

test('store: legacy plaintext is returned and rewritten encrypted', () => {
  withDataDir((dir) => {
    const file = path.join(dir, 'credentials.json');
    fs.writeFileSync(file, JSON.stringify(SECRET)); // pre-encryption format
    const store = new Store();
    assert.deepEqual(store.readJson('credentials.json'), SECRET);
    const raw = fs.readFileSync(file, 'utf8');
    assertNoPlaintext(raw);
    assert.equal(JSON.parse(raw).alg, 'aes-256-gcm');
    assertMode0600(file);
    assert.deepEqual(new Store().readJson('credentials.json'), SECRET);
  });
});

test('store: tampered or corrupt envelope reads as null, never throws', () => {
  withDataDir((dir) => {
    const store = new Store();
    store.writeJson('credentials.json', SECRET);
    const file = path.join(dir, 'credentials.json');
    const envelope = JSON.parse(fs.readFileSync(file, 'utf8'));

    const flip = (b64) => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] ^= 0xff;
      return buf.toString('base64');
    };
    for (const field of ['data', 'tag', 'iv']) {
      const tampered = { ...envelope, [field]: flip(envelope[field]) };
      fs.writeFileSync(file, JSON.stringify(tampered));
      assert.equal(new Store().readJson('credentials.json'), null, field);
    }
    // Malformed envelope fields and non-JSON garbage also read as null.
    fs.writeFileSync(file, JSON.stringify({ v: 1, alg: 'aes-256-gcm', iv: 'x' }));
    assert.equal(new Store().readJson('credentials.json'), null);
    fs.writeFileSync(file, 'not json {{{');
    assert.equal(new Store().readJson('credentials.json'), null);

    // Wrong key (key file replaced) cannot decrypt existing data.
    fs.writeFileSync(file, JSON.stringify(envelope));
    fs.writeFileSync(path.join(dir, 'store.key'), Buffer.alloc(32, 7));
    assert.equal(new Store().readJson('credentials.json'), null);
  });
});

test('store: remove deletes file and memory, fresh read is null', () => {
  withDataDir((dir) => {
    const store = new Store();
    store.writeJson('credentials.json', SECRET);
    fs.writeFileSync(path.join(dir, 'credentials.json.tmp'), 'stale');
    store.remove('credentials.json');
    assert.equal(store.readJson('credentials.json'), null);
    assert.ok(!fs.existsSync(path.join(dir, 'credentials.json')));
    assert.ok(!fs.existsSync(path.join(dir, 'credentials.json.tmp')));
    assert.equal(new Store().readJson('credentials.json'), null);
    store.remove('credentials.json'); // removing twice does not throw
  });
});

test('store: unavailable data dir falls back to memory-only', () => {
  withDataDir((dir) => {
    const blocker = path.join(dir, 'afile');
    fs.writeFileSync(blocker, 'x');
    const store = new Store({ dirs: [path.join(blocker, 'sub')] });
    assert.equal(store.dir, null);
    assert.equal(store.writeJson('credentials.json', SECRET), false);
    assert.deepEqual(store.readJson('credentials.json'), SECRET);
    store.remove('credentials.json');
    assert.equal(store.readJson('credentials.json'), null);
  });
});

test('store: unusable key file stays memory-only, never writes plaintext', () => {
  withDataDir((dir) => {
    fs.mkdirSync(path.join(dir, 'store.key')); // key path blocked
    const store = new Store();
    assert.equal(store.writeJson('credentials.json', SECRET), false);
    assert.ok(!fs.existsSync(path.join(dir, 'credentials.json')),
      'no data file (and no plaintext) written without a key');
    assert.deepEqual(store.readJson('credentials.json'), SECRET); // memory
    assert.equal(new Store().readJson('credentials.json'), null); // not persisted
  });
});
