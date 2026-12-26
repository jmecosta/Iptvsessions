'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const root = path.join(__dirname, '..', '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const { StreamProxy, parseRange } = require(path.join(root,
  'apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js'));

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('0.6.52 proxy Range-resumes a provider drop mid-movie', async () => {
  const body = Buffer.alloc(10000);
  for (let i = 0; i < body.length; i++) body[i] = i % 251;
  const ranges = [];
  const server = http.createServer((req, res) => {
    ranges.push(req.headers.range || null);
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (!m) {
      res.writeHead(200, { 'Content-Type': 'video/x-matroska',
        'Content-Length': body.length, 'Accept-Ranges': 'bytes' });
      res.write(body.slice(0, 3000));
      /* Provider kills the connection mid-movie. */
      setTimeout(() => req.socket.destroy(), 20);
      return;
    }
    const start = parseInt(m[1], 10);
    const end = m[2] === '' ? body.length - 1 : parseInt(m[2], 10);
    res.writeHead(206, { 'Content-Type': 'video/x-matroska',
      'Content-Range': `bytes ${start}-${end}/${body.length}`,
      'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
    res.end(body.slice(start, end + 1));
  });
  const port = await listen(server);
  const proxy = new StreamProxy();
  try {
    const prep = await proxy.prepare(
      `http://127.0.0.1:${port}/movie/demo-user/demo-pass/7.mkv`, 'file');
    const res = await fetch(prep.proxyUrl);
    assert.equal(res.status, 200);
    const got = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(got, body, 'full movie despite the drop');
    assert.ok(ranges.some((r) => r === 'bytes=3000-'),
      'resumed exactly where the provider dropped: ' + ranges);
    assert.ok(proxy.getDiagnostics().resumes >= 1);
  } finally { proxy.stop(); server.close(); }
});

test('0.6.52 upstream ignoring Range gets synthesized 206 slice', async () => {
  const body = Buffer.from('0123456789'.repeat(100));
  const server = http.createServer((req, res) => {
    /* Provider ignores Range entirely: always 200 full body. */
    res.writeHead(200, { 'Content-Type': 'video/mp4',
      'Content-Length': body.length });
    res.end(body);
  });
  const port = await listen(server);
  const proxy = new StreamProxy();
  try {
    const prep = await proxy.prepare(
      `http://127.0.0.1:${port}/movie/demo-user/demo-pass/8.mp4`, 'file');
    const res = await fetch(prep.proxyUrl,
      { headers: { Range: 'bytes=100-199' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes 100-199/1000');
    assert.equal(res.headers.get('content-length'), '100');
    assert.equal(await res.text(), body.slice(100, 200).toString());
    /* Suffix range (moov-at-end probe) also slices correctly. */
    const tail = await fetch(prep.proxyUrl,
      { headers: { Range: 'bytes=-50' } });
    assert.equal(tail.status, 206);
    assert.equal(tail.headers.get('content-range'), 'bytes 950-999/1000');
    assert.equal(await tail.text(), body.slice(950).toString());
  } finally { proxy.stop(); server.close(); }
});

test('0.6.52 parseRange + proxy-first VOD candidate + version', () => {
  assert.deepEqual(parseRange('bytes=10-20'), { start: 10, end: 20 });
  assert.deepEqual(parseRange('bytes=10-'), { start: 10, end: null });
  assert.deepEqual(parseRange('bytes=-500'), { suffix: 500 });
  assert.equal(parseRange(''), null);
  assert.equal(parseRange('bytes=-'), null);
  const js = read('apps/webos/js/app.js');
  const profile = js.slice(js.indexOf('function profileCandidates'),
    js.indexOf('function fallbackCandidates'));
  assert.ok(profile.indexOf("proxy('proxy file native") <
    profile.indexOf("direct(url,'direct file native"),
    'profile VOD: proxy (headers/buffer/resume) before direct');
  const proxy = read(
    'apps/webos-service/com.kanalisto.app.service/lib/stream-proxy.js');
  assert.match(proxy, /FILE_BUFFER_HIGH/);
  assert.match(proxy, /Range-resume/);
  assert.equal(JSON.parse(read('apps/webos/appinfo.json')).version, '0.6.64');
});
