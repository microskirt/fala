/*
 * Draws the extension icons from code so the set stays consistent and there are
 * no binary blobs to keep in sync. Supersampled 4x and averaged, which is enough
 * to keep the rounded corners and bar ends smooth at 16px.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', 'icons');

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const name = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([len, name, data, crc]);
}

function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // truecolour with alpha
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filter: none
    rgba.copy(raw, row + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// A rounded rectangle test that stays correct for points in the straight runs.
function inRoundedRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

const BG = [0x10, 0x10, 0x14];
const BAR = [0xff, 0xff, 0xff];
const HEIGHTS = [0.36, 0.64, 0.88, 0.54, 0.32];

function render(size) {
  const SS = 4;
  const w = size * SS;
  const acc = new Float64Array(size * size * 4);
  const bars = HEIGHTS.length;
  const barW = w * 0.085;
  const gap = w * 0.05;
  const totalW = bars * barW + (bars - 1) * gap;
  const startX = (w - totalW) / 2;
  const maxH = w * 0.7;
  const midY = w / 2;

  for (let sy = 0; sy < w; sy += 1) {
    for (let sx = 0; sx < w; sx += 1) {
      const px = sx + 0.5;
      const py = sy + 0.5;
      const dx = Math.floor(sx / SS);
      const dy = Math.floor(sy / SS);
      const at = (dy * size + dx) * 4;

      let color = null;
      if (inRoundedRect(px, py, 0, 0, w, w, w * 0.22)) color = BG;
      for (let b = 0; b < bars; b += 1) {
        const x0 = startX + b * (barW + gap);
        const h = maxH * HEIGHTS[b];
        const y0 = midY - h / 2;
        if (inRoundedRect(px, py, x0, y0, x0 + barW, y0 + h, barW / 2)) {
          color = BAR;
          break;
        }
      }

      if (color) {
        acc[at] += color[0];
        acc[at + 1] += color[1];
        acc[at + 2] += color[2];
        acc[at + 3] += 255;
      }
    }
  }

  const n = SS * SS;
  const rgba = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    const a = acc[i * 4 + 3] / n;
    if (a <= 0) continue;
    // Un-premultiply so edge pixels keep the bar/bg colour instead of fading to black.
    const cover = a / 255;
    rgba[i * 4] = Math.round(acc[i * 4] / n / cover);
    rgba[i * 4 + 1] = Math.round(acc[i * 4 + 1] / n / cover);
    rgba[i * 4 + 2] = Math.round(acc[i * 4 + 2] / n / cover);
    rgba[i * 4 + 3] = Math.round(a);
  }
  return png(size, rgba);
}

fs.mkdirSync(outDir, { recursive: true });
for (const size of [16, 48, 128]) {
  const file = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(file, render(size));
  console.log('wrote', path.relative(path.join(here, '..'), file));
}
