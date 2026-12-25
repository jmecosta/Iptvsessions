'use strict';
// Generate the PWA PNG icons (192/512) at deploy/build time.
//
// Why: the icons are binary files, and this repo is synced to GitHub as a
// text snapshot — binaries do not travel. Render builds from GitHub, so
// without this step /icon-192.png 404s and the service worker shell cache
// (cache.addAll) fails to install. Zero-dependency PNG encoder (zlib).
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// Pixel art: near-black background, violet disc, white "K" (vertical bar +
// two diagonals), drawn with distance tests so any size renders cleanly.
function pixel(x, y, size) {
  const nx = x / size; const ny = y / size;
  const dx = nx - 0.5; const dy = ny - 0.5;
  if (dx * dx + dy * dy > 0.46 * 0.46) return [11, 15, 20, 255];
  const inBar = nx > 0.36 && nx < 0.46 && ny > 0.28 && ny < 0.72;
  const upperDiag = Math.abs((ny - 0.28) - (0.72 - nx) * 0.9) < 0.055 && nx >= 0.46 && nx < 0.68 && ny < 0.52;
  const lowerDiag = Math.abs((ny - 0.72) + (0.72 - nx) * 0.9) < 0.055 && nx >= 0.46 && nx < 0.68 && ny >= 0.48;
  if (inBar || upperDiag || lowerDiag) return [255, 255, 255, 255];
  return [124, 58, 237, 255]; // violet
}

function generateIconPng(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  let o = 0;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y, size);
      raw[o++] = r; raw[o++] = g; raw[o++] = b; raw[o++] = a;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function writeIcons(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const written = [];
  for (const size of [192, 512]) {
    const file = path.join(dir, `icon-${size}.png`);
    fs.writeFileSync(file, generateIconPng(size));
    written.push(file);
  }
  return written;
}

if (require.main === module) {
  const dir = process.argv[2]
    || path.resolve(__dirname, '..', '..', 'apps', 'pwa');
  for (const file of writeIcons(dir)) console.log(`wrote ${file}`);
}

module.exports = { generateIconPng, writeIcons };
