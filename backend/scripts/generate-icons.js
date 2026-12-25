'use strict';
/* Kanalisto icon: clean vector shapes, rasterized analytically.
   No source bitmap, no nearest-neighbour resize, no white fringe:
   every PNG renders from the same geometry as icon.svg at 8x
   supersampling, box-downsampled (antialiased edges).
   Geometry (512 viewBox): navy rounded tile, red play triangle,
   white triple-stripe K arms. Run before packaging/deploy:
     node backend/scripts/generate-icons.js */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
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

/* ---- vector geometry, 512x512 ---- */
const NAVY = [7, 11, 20];
const TILE_A = [27, 42, 92];
const TILE_B = [10, 16, 38];
const RED_A = [255, 77, 79];
const RED_B = [229, 9, 20];
const WHITE = [240, 246, 255];
const TRI = [[150, 148], [150, 364], [332, 256]];
const TRI_R = 26;
function armStripes(sign) {
  const dir = [0.72, sign * 0.694];
  const perp = [-sign * 0.694, 0.72];
  const out = [];
  for (let i = 0; i < 3; i++) {
    const off = (i - 1) * 34;
    const sx = 348 + perp[0] * off, sy = 256 + perp[1] * off;
    out.push([[sx, sy], [sx + dir[0] * 118, sy + dir[1] * 118]]);
  }
  return out;
}
const STRIPES = [...armStripes(-1), ...armStripes(1)];
const STRIPE_R = 11;

function segDist(px, py, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const t = Math.max(0, Math.min(1,
    ((px - a[0]) * vx + (py - a[1]) * vy) / (vx * vx + vy * vy)));
  const dx = px - (a[0] + vx * t), dy = py - (a[1] + vy * t);
  return Math.sqrt(dx * dx + dy * dy);
}
function inTriangle(px, py) {
  const [a, b, c] = TRI;
  const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
  const l1 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / d;
  const l2 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / d;
  return l1 >= 0 && l2 >= 0 && 1 - l1 - l2 >= 0;
}
function roundedRectSdf(px, py, inset, radius) {
  const h = 256 - inset - radius;
  const qx = Math.abs(px - 256) - h, qy = Math.abs(py - 256) - h;
  const ax = Math.max(qx, 0), ay = Math.max(qy, 0);
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - radius;
}
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/* Sample at viewBox coords -> [r,g,b,a]. Full-bleed navy behind the
   tile (corners never white); transparent only for adaptive fg. */
function sample(x, y, opts) {
  const o = opts || {};
  let col = o.transparent ? [0, 0, 0, 0] : [...NAVY, 255];
  if (o.tile !== false && !o.transparent && roundedRectSdf(x, y, 24, 104) <= 0) {
    col = [...mix(TILE_A, TILE_B, Math.max(0, Math.min(1, (x + y) / 1024))), 255];
  }
  const s = o.glyphScale || 1;
  const gx = 256 + (x - 256) / s, gy = 256 + (y - 256) / s;
  for (const [a, b] of STRIPES) {
    if (segDist(gx, gy, a, b) <= STRIPE_R) col = [...WHITE, 255];
  }
  const triEdge = Math.min(segDist(gx, gy, TRI[0], TRI[1]),
    segDist(gx, gy, TRI[1], TRI[2]), segDist(gx, gy, TRI[2], TRI[0]));
  if (inTriangle(gx, gy) || triEdge <= TRI_R) {
    col = [...mix(RED_A, RED_B, Math.max(0, Math.min(1, (gy - 148) / 216))), 255];
  }
  return col;
}

/* Render size x size supersampled, box-downsample, premultiplied. */
function renderIcon(size, opts) {
  const SS = size <= 64 ? 16 : 8;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = sample((x + (sx + 0.5) / SS) / size * 512,
            (y + (sy + 0.5) / SS) / size * 512, opts);
          r += c[0] * c[3] / 255; g += c[1] * c[3] / 255;
          b += c[2] * c[3] / 255; a += c[3];
        }
      }
      const n = SS * SS, di = (y * size + x) * 4, alpha = a / n;
      out[di + 3] = Math.round(alpha);
      if (alpha > 0) {
        out[di] = Math.round(r / n * 255 / alpha);
        out[di + 1] = Math.round(g / n * 255 / alpha);
        out[di + 2] = Math.round(b / n * 255 / alpha);
      }
    }
  }
  return encodePng(size, size, out);
}
function splash() {
  const W = 1920, H = 1080, size = 560, SS = 4;
  const out = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    out[i * 4] = NAVY[0]; out[i * 4 + 1] = NAVY[1];
    out[i * 4 + 2] = NAVY[2]; out[i * 4 + 3] = 255;
  }
  const ox = (W - size) >> 1, oy = (H - size) >> 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = sample((x + (sx + 0.5) / SS) / size * 512,
            (y + (sy + 0.5) / SS) / size * 512);
          r += c[0]; g += c[1]; b += c[2];
        }
      }
      const di = ((y + oy) * W + x + ox) * 4, n = SS * SS;
      out[di] = Math.round(r / n); out[di + 1] = Math.round(g / n);
      out[di + 2] = Math.round(b / n); out[di + 3] = 255;
    }
  }
  return encodePng(W, H, out);
}

/* Same geometry as SVG for inline web/TV use (crisp at any size). */
function iconSvg() {
  const stripes = STRIPES.map(([a, b]) =>
    `  <line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}"/>`).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="Kanalisto">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1b2a5c"/><stop offset="1" stop-color="#0a1026"/>
    </linearGradient>
    <linearGradient id="play" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ff4d4f"/><stop offset="1" stop-color="#e50914"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="#070b14"/>
  <rect x="24" y="24" width="464" height="464" rx="104" fill="url(#tile)"/>
  <g stroke="#f0f6ff" stroke-width="22" stroke-linecap="round">
${stripes}
  </g>
  <path d="M150 148 L332 256 L150 364 Z" fill="url(#play)" stroke="url(#play)" stroke-width="52" stroke-linejoin="round"/>
</svg>
`;
}

function writeAll(root) {
  const targets = [
    ['apps/webos/icon.png', renderIcon(80)],
    ['apps/webos/largeIcon.png', renderIcon(130)],
    ['apps/webos/assets/splash.png', splash()],
    ['apps/webos/icon.svg', Buffer.from(iconSvg())],
    ['apps/tizen/images/icon.png', renderIcon(512)],
    ['apps/pwa/icon-192.png', renderIcon(192)],
    ['apps/pwa/icon-512.png', renderIcon(512)],
    ['apps/pwa/icon-maskable-192.png', renderIcon(192, { glyphScale: 0.78 })],
    ['apps/pwa/icon-maskable-512.png', renderIcon(512, { glyphScale: 0.78 })],
    ['apps/pwa/apple-touch-icon.png', renderIcon(180)],
    ['apps/pwa/favicon-32.png', renderIcon(32, { glyphScale: 1.12 })],
    ['apps/pwa/favicon-16.png', renderIcon(16, { glyphScale: 1.12 })],
    ['apps/pwa/icon.svg', Buffer.from(iconSvg())],
    ['web/landing/favicon-32.png', renderIcon(32, { glyphScale: 1.12 })],
    ['apps/android/res/mipmap-mdpi/ic_launcher.png', renderIcon(48)],
    ['apps/android/res/mipmap-hdpi/ic_launcher.png', renderIcon(72)],
    ['apps/android/res/mipmap-xhdpi/ic_launcher.png', renderIcon(96)],
    ['apps/android/res/mipmap-xxhdpi/ic_launcher.png', renderIcon(144)],
    ['apps/android/res/mipmap-xxxhdpi/ic_launcher.png', renderIcon(192)],
    ['apps/android/res/mipmap-xxxhdpi/ic_launcher_foreground.png',
      renderIcon(432, { transparent: true, tile: false, glyphScale: 0.62 })],
    ['apps/android/ic_launcher-playstore.png', renderIcon(512)],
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
module.exports = { encodePng, renderIcon, sample, iconSvg, writeAll };
