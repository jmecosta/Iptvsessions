'use strict';
// Generate every Kanalisto icon from the embedded source
// (icon-source.js, base64 PNG — text travels in the GitHub snapshot,
// binaries do not). Zero-dependency PNG decode/resize/encode.
// Outputs: webOS icon/largeIcon/splash, Tizen icon, PWA 192/512 +
// maskable + favicon + apple-touch, Android mipmaps + adaptive
// foreground, landing favicon. Run before packaging/deploy:
//   node backend/scripts/generate-icons.js
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const SOURCE_B64 = require('./icon-source');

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
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
/* Minimal PNG decoder: 8-bit RGB/RGBA, no interlace (our source). */
function decodePng(buf) {
  let offset = 8, width = 0, height = 0, colorType = 6;
  const idat = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      colorType = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG');
    } else if (type === 'IDAT') idat.push(data);
    offset += 12 + len;
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      line[i] = v;
    }
    for (let x = 0; x < width; x++) {
      const si = x * channels, di = (y * width + x) * 4;
      out[di] = line[si]; out[di + 1] = line[si + 1]; out[di + 2] = line[si + 2];
      out[di + 3] = channels === 4 ? line[si + 3] : 255;
    }
    prev = line;
  }
  return { width, height, rgba: out };
}
/* The generated source has white corners outside the rounded
   square: flood-fill edge-connected near-white to the icon's dark
   navy so every size is full-bleed (maskable-safe). */
function fillCorners(img) {
  const { width, height, rgba } = img;
  const seen = new Uint8Array(width * height);
  const stack = [];
  const isWhite = (i) => rgba[i] > 238 && rgba[i + 1] > 238 && rgba[i + 2] > 238;
  for (let x = 0; x < width; x++) { stack.push(x, (height - 1) * width + x); }
  for (let y = 0; y < height; y++) { stack.push(y * width, y * width + width - 1); }
  while (stack.length) {
    const p = stack.pop();
    if (seen[p]) continue;
    seen[p] = 1;
    const i = p * 4;
    if (!isWhite(i)) continue;
    rgba[i] = 7; rgba[i + 1] = 11; rgba[i + 2] = 20; rgba[i + 3] = 255;
    const x = p % width, y = (p / width) | 0;
    if (x > 0) stack.push(p - 1);
    if (x < width - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - width);
    if (y < height - 1) stack.push(p + width);
  }
  return img;
}
function resize(img, size, padFraction) {
  const pad = Math.round(size * (padFraction || 0));
  const inner = size - pad * 2;
  const out = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = 7; out[i * 4 + 1] = 11; out[i * 4 + 2] = 20; out[i * 4 + 3] = 255;
  }
  for (let y = 0; y < inner; y++) {
    const sy = Math.min(img.height - 1, Math.floor(y * img.height / inner));
    for (let x = 0; x < inner; x++) {
      const sx = Math.min(img.width - 1, Math.floor(x * img.width / inner));
      const si = (sy * img.width + sx) * 4;
      const di = ((y + pad) * size + x + pad) * 4;
      out[di] = img.rgba[si]; out[di + 1] = img.rgba[si + 1];
      out[di + 2] = img.rgba[si + 2]; out[di + 3] = 255;
    }
  }
  return encodePng(size, size, out);
}
function splash(img) {
  const W = 1920, H = 1080, size = 560;
  const out = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    out[i * 4] = 7; out[i * 4 + 1] = 11; out[i * 4 + 2] = 20; out[i * 4 + 3] = 255;
  }
  const ox = (W - size) >> 1, oy = (H - size) >> 1;
  for (let y = 0; y < size; y++) {
    const sy = Math.min(img.height - 1, Math.floor(y * img.height / size));
    for (let x = 0; x < size; x++) {
      const sx = Math.min(img.width - 1, Math.floor(x * img.width / size));
      const si = (sy * img.width + sx) * 4;
      const di = ((y + oy) * W + x + ox) * 4;
      out[di] = img.rgba[si]; out[di + 1] = img.rgba[si + 1];
      out[di + 2] = img.rgba[si + 2]; out[di + 3] = 255;
    }
  }
  return encodePng(W, H, out);
}
function writeAll(root) {
  const img = fillCorners(decodePng(Buffer.from(SOURCE_B64, 'base64')));
  const targets = [
    ['apps/webos/icon.png', resize(img, 80)],
    ['apps/webos/largeIcon.png', resize(img, 130)],
    ['apps/webos/assets/splash.png', splash(img)],
    ['apps/tizen/images/icon.png', resize(img, 512)],
    ['apps/pwa/icon-192.png', resize(img, 192)],
    ['apps/pwa/icon-512.png', resize(img, 512)],
    ['apps/pwa/icon-maskable-192.png', resize(img, 192, 0.1)],
    ['apps/pwa/icon-maskable-512.png', resize(img, 512, 0.1)],
    ['apps/pwa/apple-touch-icon.png', resize(img, 180)],
    ['apps/pwa/favicon-32.png', resize(img, 32)],
    ['apps/pwa/favicon-16.png', resize(img, 16)],
    ['web/landing/favicon-32.png', resize(img, 32)],
    ['apps/android/res/mipmap-mdpi/ic_launcher.png', resize(img, 48)],
    ['apps/android/res/mipmap-hdpi/ic_launcher.png', resize(img, 72)],
    ['apps/android/res/mipmap-xhdpi/ic_launcher.png', resize(img, 96)],
    ['apps/android/res/mipmap-xxhdpi/ic_launcher.png', resize(img, 144)],
    ['apps/android/res/mipmap-xxxhdpi/ic_launcher.png', resize(img, 192)],
    ['apps/android/res/mipmap-xxxhdpi/ic_launcher_foreground.png', resize(img, 432, 0.18)],
    ['apps/android/ic_launcher-playstore.png', resize(img, 512)],
  ];
  const written = [];
  for (const [rel, data] of targets) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    written.push(rel);
  }
  return written;
}
if (require.main === module) {
  const root = path.resolve(__dirname, '..', '..');
  for (const rel of writeAll(root)) console.log(`wrote ${rel}`);
}
module.exports = { decodePng, encodePng, fillCorners, resize, writeAll };
