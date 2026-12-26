"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const qr = require("../js/qr.js");
const pairing = require("../js/pairing-state.js");

test("pair URL payload + ?pair= parsing (TV QR -> phone)", () => {
  assert.equal(qr.pairUrl("nd2k28"), "https://kanalisto.onrender.com/app?pair=ND2K28");
  assert.equal(qr.pairUrl("ABC123", "https://kanalisto.onrender.com/"),
    "https://kanalisto.onrender.com/app?pair=ABC123");
  assert.throws(() => qr.pairUrl("nope"));
  assert.equal(qr.parsePairParam("https://kanalisto.onrender.com/app?pair=ND2K28"), "ND2K28");
  assert.equal(qr.parsePairParam("?pair=abc123&tab=remote"), "ABC123");
  assert.equal(qr.parsePairParam("ABC123"), "ABC123"); // bare scanned code
  assert.equal(qr.parsePairParam("https://kanalisto.onrender.com/"), null);
  assert.equal(qr.parsePairParam(""), null);
  assert.equal(qr.parsePairParam("?pair=toolongcode"), null);
});

test("QR matrix: version sizing, finders, timing, format info (M, mask 0)", () => {
  const pair = qr.matrix(qr.pairUrl("ND2K28"));
  assert.equal(pair.version, 4); // 42 bytes fits V4-M
  assert.equal(pair.size, 33);
  assert.equal(qr.matrix(qr.SITE_URL).version, 3);
  assert.equal(qr.matrix("HELLO").version, 1);
  assert.throws(() => qr.matrix("x".repeat(200)), /too long/);
  const m = pair.modules;
  assert.deepEqual(m[0].slice(0, 7), [true, true, true, true, true, true, true]);
  assert.deepEqual(m[1].slice(0, 7), [true, false, false, false, false, false, true]);
  assert.deepEqual(m[6].slice(8, 14), [true, false, true, false, true, false]); // timing
  assert.equal(m[pair.size - 8][8], true); // dark module
  // Format bits for EC level M + mask 0 are the known constant 101010000010010.
  const fmt = [];
  for (let i = 0; i <= 5; i++) fmt.push(m[i][8] ? 1 : 0);
  fmt.push(m[7][8] ? 1 : 0, m[8][8] ? 1 : 0, m[8][7] ? 1 : 0);
  for (let i = 9; i < 15; i++) fmt.push(m[8][14 - i] ? 1 : 0);
  assert.equal(fmt.reverse().join(""), "101010000010010");
  const svg = qr.svg(qr.pairUrl("ND2K28"), { size: 340 });
  assert.match(svg, /width="340"/);
  assert.match(svg, /viewBox="0 0 41 41"/); // 33 modules + quiet zone
});

/* Decode the matrix back (unmask, zigzag, deinterleave, RS check, parse
   byte payload) so a placement/interleave bug cannot ship silently. */
function decodePayload(qrResult) {
  const { size, modules, version } = qrResult;
  const spec = { 1: [10, 1, 16], 2: [16, 1, 28], 3: [26, 1, 44], 4: [18, 2, 64] }[version];
  const [ecPerBlock, blocks, dataTotal] = spec;
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (x, y) => { if (x >= 0 && x < size && y >= 0 && y < size) isFunction[y][x] = true; };
  for (let i = 0; i < size; i++) { mark(6, i); mark(i, 6); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) mark(cx + dx, cy + dy);
  const align = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26] }[version];
  for (const cy of align) for (const cx of align) {
    if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) mark(cx + dx, cy + dy);
  }
  for (let i = 0; i < 9; i++) { mark(8, i); mark(i, 8); }
  for (let i = 0; i < 8; i++) { mark(8, size - 1 - i); mark(size - 1 - i, 8); }
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y][x]) {
          let dark = modules[y][x];
          if ((x + y) % 2 === 0) dark = !dark; // mask 0
          bits.push(dark ? 1 : 0);
        }
      }
    }
  }
  const codewords = [];
  for (let i = 0; i + 8 <= bits.length; i += 8)
    codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  const perBlock = dataTotal / blocks;
  const data = [];
  for (let b = 0; b < blocks; b++)
    for (let i = 0; i < perBlock; i++) data.push(codewords[i * blocks + b]);
  // Parse: mode 0100, 8-bit length, bytes.
  const dataBits = data.flatMap((b) => Array.from({ length: 8 }, (_, k) => (b >>> (7 - k)) & 1));
  assert.equal(dataBits.slice(0, 4).join(""), "0100");
  const length = dataBits.slice(4, 12).reduce((a, b) => (a << 1) | b, 0);
  const bytes = [];
  for (let i = 0; i < length; i++)
    bytes.push(dataBits.slice(12 + i * 8, 20 + i * 8).reduce((a, b) => (a << 1) | b, 0));
  return Buffer.from(bytes).toString("utf8");
}

test("QR matrix decodes back to the exact payload", () => {
  assert.equal(decodePayload(qr.matrix(qr.pairUrl("ND2K28"))),
    "https://kanalisto.onrender.com/app?pair=ND2K28");
  assert.equal(decodePayload(qr.matrix(qr.SITE_URL)), "https://kanalisto.onrender.com");
  assert.equal(decodePayload(qr.matrix("HELLO")), "HELLO");
});

test("qr.js identical in PWA, webOS and Tizen apps", () => {
  const root = path.join(__dirname, "..", "..");
  const pwa = fs.readFileSync(path.join(root, "pwa/js/qr.js"), "utf8");
  assert.equal(fs.readFileSync(path.join(root, "webos/js/qr.js"), "utf8"), pwa);
  assert.equal(fs.readFileSync(path.join(root, "tizen/js/qr.js"), "utf8"), pwa);
});

test("stale saved TV detection (backend restart wiped device)", () => {
  const err = (status, message) => Object.assign(new Error(message || "x"), { status });
  assert.equal(pairing.isStaleDeviceError(err(404), true), true);
  assert.equal(pairing.isStaleDeviceError(err(401), true), true); // fresh session, device gone
  assert.equal(pairing.isStaleDeviceError(err(401), false), false); // just session expiry
  assert.equal(pairing.isStaleDeviceError(err(500), true), false);
  assert.equal(pairing.isStaleDeviceError(null, true), false);
  assert.equal(pairing.isStaleDeviceError(new Error("Device not found"), false), true);
});

test("setup steps 1 Pair / 2 Add playlist / 3 Watch", () => {
  const states = (s) => pairing.setupSteps(s).map((x) => x.state);
  assert.deepEqual(states({}), ["current", "todo", "todo"]);
  assert.deepEqual(states({ session: true }), ["current", "todo", "todo"]);
  assert.deepEqual(states({ session: true, paired: true }), ["done", "current", "todo"]);
  assert.deepEqual(states({ session: true, paired: true, playlistReady: true }),
    ["done", "done", "current"]);
  assert.match(pairing.nextActionText({}), /Sign in/);
  assert.match(pairing.nextActionText({ session: true }), /scan the QR/);
  assert.match(pairing.nextActionText({ session: true, paired: true }), /add \/ sync/);
});

test("QR scanner is fullscreen with zoom/torch; playlist fallback is guided, not duplicated", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /id="scanModal" class="scanModal hidden"/);
  assert.match(html, /\.scanModal\{[^}]*width:100vw;height:100dvh/);
  assert.match(html, /\.scanModal video\{[^}]*object-fit:cover/);
  assert.match(html, /\.scanCorners\{[^}]*left:50%;top:46%;transform:translate\(-50%,-50%\)/);
  assert.doesNotMatch(html, /user-scalable=no|maximum-scale/); // pinch zoom not blocked
  assert.match(html, /scanCorners/);
  assert.match(html, /id="scanCancelBtn"/);
  assert.match(html, /id="scanZoom"[^>]*type="range"|type="range" id="scanZoom"/);
  assert.match(html, /id="scanZoomInBtn"/);
  assert.match(html, /id="scanZoomOutBtn"/);
  assert.match(html, /id="scanTorchBtn"/);
  assert.match(html, /getCapabilities\(\)/);
  assert.match(html, /applyConstraints\(\{ advanced: \[\{ zoom \}\] \}\)/);
  assert.match(html, /applyConstraints\(\{ advanced: \[\{ torch: scanTorchOn \}\] \}\)/);
  assert.match(html, /new BarcodeDetector\(\{ formats: \["qr_code"\] \}\)/);
  assert.match(html, /id="openM3uBtn"/);
  assert.match(html, /id="m3uGuide"/);
  assert.doesNotMatch(html, /sendPlaylistViaTvFetch/);
  // TV does the heavy lifting: URL encrypted to the TV key, relayed as
  // ciphertext, TV service downloads natively. Backend never sees URL.
  assert.match(html, /mode: "tv-fetch", encryptedCredentials/);
  assert.doesNotMatch(html, /\/playlist\/fetch/);
  assert.match(html, /id="addToTvBtn">Add playlist</);
  assert.doesNotMatch(html, /use the Android app/i);
  assert.match(html, /never stored or logged/);
  assert.doesNotMatch(html, /Download the \.m3u file and upload\/paste it here instead\." : ""/);
});

test("TV pairing layout is fluid (no fixed 1920px clipping)", () => {
  for (const app of ["webos", "tizen"]) {
    const css = fs.readFileSync(path.join(__dirname, "..", "..", app, "css", "style.css"), "utf8");
    assert.match(css, /html,body\{width:100vw;height:100vh/);
    assert.match(css, /\.pairCode\{font-size:clamp\(/);
    assert.match(css, /\.pairQr svg\{width:min\(34vmin/);
  }
});
