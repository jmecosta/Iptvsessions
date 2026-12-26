"use strict";
/* Kanalisto QR codes — zero-dependency, generated on-device.
   No external QR service ever sees the pairing code.
   Byte mode, error-correction level M, versions 1-6 (up to 106 bytes),
   which covers https://kanalisto.onrender.com/?pair=ABC123 with room.
   Single responsibility: QR encoding + pair-link payload helpers.
   Identical copy in apps/pwa, apps/webos, apps/tizen. */
(function (global) {
  var SITE_URL = "https://kanalisto.onrender.com";
  // version -> {ecPerBlock, blocks, dataCodewords, alignmentCenters, remainderBits}
  var VERSIONS = [
    null,
    { ec: 10, blocks: 1, data: 16, align: [], rem: 0 },
    { ec: 16, blocks: 1, data: 28, align: [6, 18], rem: 7 },
    { ec: 26, blocks: 1, data: 44, align: [6, 22], rem: 7 },
    { ec: 18, blocks: 2, data: 64, align: [6, 26], rem: 7 },
    { ec: 24, blocks: 2, data: 86, align: [6, 30], rem: 7 },
    { ec: 16, blocks: 4, data: 108, align: [6, 34], rem: 7 }
  ];

  /* ---- GF(256) Reed-Solomon ---- */
  var EXP = new Array(512), LOG = new Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();
  function gfMul(a, b) { return a && b ? EXP[LOG[a] + LOG[b]] : 0; }
  function rsDivisor(degree) {
    var result = new Array(degree).fill(0);
    result[degree - 1] = 1;
    var root = 1;
    for (var i = 0; i < degree; i++) {
      for (var j = 0; j < result.length; j++) {
        result[j] = gfMul(result[j], root);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    return result;
  }
  function rsRemainder(data, divisor) {
    var result = new Array(divisor.length).fill(0);
    data.forEach(function (b) {
      var factor = b ^ result.shift();
      result.push(0);
      divisor.forEach(function (coef, i) { result[i] ^= gfMul(coef, factor); });
    });
    return result;
  }

  function utf8Bytes(text) {
    if (typeof TextEncoder !== "undefined") return Array.from(new TextEncoder().encode(text));
    return Array.from(unescape(encodeURIComponent(text))).map(function (c) { return c.charCodeAt(0); });
  }

  function dataCodewords(bytes, spec) {
    var bits = [];
    function push(value, length) {
      for (var i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    }
    push(0x4, 4);            // byte mode
    push(bytes.length, 8);   // length (versions <= 9)
    bytes.forEach(function (b) { push(b, 8); });
    var capacity = spec.data * 8;
    push(0, Math.min(4, capacity - bits.length));       // terminator
    while (bits.length % 8) bits.push(0);               // byte align
    for (var pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8);
    var out = [];
    for (var i = 0; i < bits.length; i += 8) {
      var byte = 0;
      for (var j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      out.push(byte);
    }
    return out;
  }

  function finalCodewords(bytes, spec) {
    var data = dataCodewords(bytes, spec);
    var perBlock = spec.data / spec.blocks;
    var divisor = rsDivisor(spec.ec);
    var blocks = [], ecs = [];
    for (var b = 0; b < spec.blocks; b++) {
      var block = data.slice(b * perBlock, (b + 1) * perBlock);
      blocks.push(block);
      ecs.push(rsRemainder(block, divisor));
    }
    var out = [];
    for (var i = 0; i < perBlock; i++) blocks.forEach(function (block) { out.push(block[i]); });
    for (var j = 0; j < spec.ec; j++) ecs.forEach(function (ec) { out.push(ec[j]); });
    return out;
  }

  function formatBits() {
    // EC level M indicator = 00, mask pattern 0 = 000 -> data bits 00000.
    var data = 0;
    var rem = data;
    for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    return ((data << 10) | rem) ^ 0x5412;
  }

  /* Returns {version, size, modules} — modules[y][x] is true for dark. */
  function matrix(text) {
    var bytes = utf8Bytes(String(text));
    var version = 0, spec = null;
    for (var v = 1; v < VERSIONS.length; v++) {
      // 4 mode bits + 8 length bits + payload must fit the data capacity.
      if (bytes.length + 2 <= VERSIONS[v].data) { version = v; spec = VERSIONS[v]; break; }
    }
    if (!spec) throw new Error("Text too long for QR code");
    var size = 17 + version * 4;
    var modules = [], isFunction = [];
    for (var y = 0; y < size; y++) {
      modules.push(new Array(size).fill(false));
      isFunction.push(new Array(size).fill(false));
    }
    function set(x, yy, dark) {
      if (x >= 0 && x < size && yy >= 0 && yy < size) {
        modules[yy][x] = !!dark;
        isFunction[yy][x] = true;
      }
    }
    // Timing patterns.
    for (var i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    // Finder patterns with separators.
    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) {
        var dist = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    // Alignment patterns (skip the three finder corners).
    spec.align.forEach(function (cy) {
      spec.align.forEach(function (cx) {
        var corner = (cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6);
        if (corner) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++)
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
    // Reserve format-information cells (values drawn after data).
    for (var f = 0; f < 9; f++) { set(8, f, modules[f][8]); set(f, 8, modules[8][f]); }
    for (var g = 0; g < 8; g++) { set(8, size - 1 - g, false); set(size - 1 - g, 8, false); }
    set(8, size - 8, true); // dark module

    // Data placement: zigzag from bottom-right, mask pattern 0.
    var codewords = finalCodewords(bytes, spec);
    var bits = [];
    codewords.forEach(function (b) {
      for (var k = 7; k >= 0; k--) bits.push((b >>> k) & 1);
    });
    for (var r = 0; r < spec.rem; r++) bits.push(0);
    var bitIndex = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          var upward = ((right + 1) & 2) === 0;
          var yy = upward ? size - 1 - vert : vert;
          if (!isFunction[yy][x] && bitIndex < bits.length) {
            var dark = bits[bitIndex++] === 1;
            if ((x + yy) % 2 === 0) dark = !dark; // mask 0
            modules[yy][x] = dark;
          }
        }
      }
    }
    // Format information (both copies).
    var fmt = formatBits();
    function bit(n) { return ((fmt >>> n) & 1) === 1; }
    for (var a = 0; a <= 5; a++) set(8, a, bit(a));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (var b2 = 9; b2 < 15; b2++) set(14 - b2, 8, bit(b2));
    for (var c = 0; c < 8; c++) set(size - 1 - c, 8, bit(c));
    for (var d = 8; d < 15; d++) set(8, size - 15 + d, bit(d));
    set(8, size - 8, true);
    return { version: version, size: size, modules: modules };
  }

  /* Inline SVG string with quiet zone; crisp at any size. */
  function svg(text, options) {
    options = options || {};
    var quiet = 4;
    var qr = matrix(text);
    var total = qr.size + quiet * 2;
    var path = "";
    for (var y = 0; y < qr.size; y++) for (var x = 0; x < qr.size; x++)
      if (qr.modules[y][x]) path += "M" + (x + quiet) + " " + (y + quiet) + "h1v1h-1z";
    var px = options.size || 220;
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + px + '" height="' + px +
      '" viewBox="0 0 ' + total + " " + total + '" role="img" aria-label="' +
      (options.label || "QR code") + '" shape-rendering="crispEdges">' +
      '<rect width="' + total + '" height="' + total + '" fill="#ffffff"/>' +
      '<path d="' + path + '" fill="#000000"/></svg>';
  }

  /* ---- Pair-link payload helpers ---- */
  function normalizeCode(raw) {
    var code = String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    return /^[A-Z0-9]{6}$/.test(code) ? code : null;
  }
  function pairUrl(code, base) {
    var clean = normalizeCode(code);
    if (!clean) throw new Error("Invalid pairing code");
    var root = String(base || SITE_URL).replace(/\/+$/, "");
    if (!/\/app$/.test(root)) root += "/app";
    return root + "?pair=" + clean;
  }
  /* Accepts a full URL, a query string, or a bare 6-character code
     (e.g. whatever a camera scanner returns). Returns code or null. */
  function parsePairParam(input) {
    var text = String(input || "").trim();
    if (!text) return null;
    var match = /[?&]pair=([A-Za-z0-9]{6})\b/.exec(text);
    if (match) return normalizeCode(match[1]);
    if (/^[A-Za-z0-9]{6}$/.test(text)) return normalizeCode(text);
    return null;
  }

  var api = {
    SITE_URL: SITE_URL, matrix: matrix, svg: svg,
    normalizeCode: normalizeCode, pairUrl: pairUrl, parsePairParam: parsePairParam
  };
  global.KanalistoQr = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
