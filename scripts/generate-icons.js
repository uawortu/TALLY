import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

function createPng(width, height, isMaskable = false) {
  const buffer = Buffer.alloc(width * height * 4);

  // Colors
  const bgR = 10, bgG = 14, bgB = 23; // #0a0e17 dark navy/charcoal
  const neonR = 0, neonG = 245, neonB = 155; // #00f59b bright neon mint/green
  const coreR = 160, coreG = 255, coreB = 220; // lighter neon green core highlight

  const strokeRadius = 16;
  const glowRadius = 45;

  // Segment coordinates in nominal 512x512 space
  const segments = [
    // 4 vertical stems
    [154, 102, 154, 410],
    [222, 102, 222, 410],
    [290, 102, 290, 410],
    [358, 102, 358, 410],
    // diagonal strike
    [82, 360, 430, 152],
  ];

  const scaleFactor = isMaskable ? 0.72 : 0.86;
  const cornerRadius = isMaskable ? 0 : 112;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;

      // Map to 512x512 nominal
      const nx = (x / width) * 512;
      const ny = (y / height) * 512;

      // Check rounded corner boundary if not maskable
      let insideSquircle = true;
      if (!isMaskable) {
        const inset = 0;
        const r = cornerRadius;
        const left = inset + r;
        const right = 512 - inset - r;
        const top = inset + r;
        const bottom = 512 - inset - r;

        let dCorner = 0;
        if (nx < left && ny < top) dCorner = Math.hypot(nx - left, ny - top);
        else if (nx > right && ny < top) dCorner = Math.hypot(nx - right, ny - top);
        else if (nx < left && ny > bottom) dCorner = Math.hypot(nx - left, ny - bottom);
        else if (nx > right && ny > bottom) dCorner = Math.hypot(nx - right, ny - bottom);

        if (dCorner > r) insideSquircle = false;
      }

      if (!insideSquircle) {
        buffer[idx] = 0;
        buffer[idx + 1] = 0;
        buffer[idx + 2] = 0;
        buffer[idx + 3] = 0;
        continue;
      }

      // Base background color with subtle top-to-bottom shading
      let r = bgR;
      let g = bgG;
      let b = bgB;
      const a = 255;

      const grad = (ny / 512) * 6;
      r = Math.max(5, r - grad);
      g = Math.max(8, g - grad);
      b = Math.max(14, b - grad);

      // Transformed coordinates for tally marks centered
      const ox = (nx - 256) / scaleFactor + 256;
      const oy = (ny - 256) / scaleFactor + 256;

      // Find minimum distance to any tally line segment
      let minDist = 9999;
      for (const [x1, y1, x2, y2] of segments) {
        const d = distToSegment(ox, oy, x1, y1, x2, y2);
        if (d < minDist) minDist = d;
      }

      // Render glowing tally mark
      if (minDist <= strokeRadius) {
        // Core line
        const coreFactor = 1 - (minDist / strokeRadius) ** 2;
        r = neonR * (1 - coreFactor * 0.45) + coreR * (coreFactor * 0.45);
        g = neonG * (1 - coreFactor * 0.45) + coreG * (coreFactor * 0.45);
        b = neonB * (1 - coreFactor * 0.45) + coreB * (coreFactor * 0.45);
      } else if (minDist <= strokeRadius + glowRadius) {
        // Outer radiant neon bloom
        const distFromEdge = minDist - strokeRadius;
        const glowStrength = Math.exp(-Math.pow(distFromEdge / 14, 1.35)) * 0.85;

        r = r * (1 - glowStrength) + neonR * glowStrength;
        g = g * (1 - glowStrength) + neonG * glowStrength;
        b = b * (1 - glowStrength) + neonB * glowStrength;
      }

      buffer[idx] = Math.round(Math.min(255, Math.max(0, r)));
      buffer[idx + 1] = Math.round(Math.min(255, Math.max(0, g)));
      buffer[idx + 2] = Math.round(Math.min(255, Math.max(0, b)));
      buffer[idx + 3] = a;
    }
  }

  // PNG encoder
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8);
  ihdr.writeUInt8(6, 9);
  ihdr.writeUInt8(0, 10);
  ihdr.writeUInt8(0, 11);
  ihdr.writeUInt8(0, 12);

  const ihdrChunk = createChunk('IHDR', ihdr);

  const scanlines = Buffer.alloc(height * (width * 4 + 1));
  let scanlineOffset = 0;
  for (let y = 0; y < height; y++) {
    scanlines[scanlineOffset++] = 0;
    buffer.copy(scanlines, scanlineOffset, y * width * 4, (y + 1) * width * 4);
    scanlineOffset += width * 4;
  }

  const compressed = zlib.deflateSync(scanlines, { level: 9 });
  const idatChunk = createChunk('IDAT', compressed);
  const iendChunk = createChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createChunk(type, data) {
  const len = data.length;
  const chunk = Buffer.alloc(4 + 4 + len + 4);
  chunk.writeUInt32BE(len, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  const typeAndData = chunk.subarray(4, 8 + len);
  const crc = crc32(typeAndData);
  chunk.writeUInt32BE(crc, 8 + len);
  return chunk;
}

const publicDir = path.resolve('public');
if (!fs.existsSync(publicDir)) {
  fs.mkdirSync(publicDir, { recursive: true });
}

fs.writeFileSync(path.join(publicDir, 'pwa-192x192.png'), createPng(192, 192, false));
fs.writeFileSync(path.join(publicDir, 'pwa-512x512.png'), createPng(512, 512, false));
fs.writeFileSync(path.join(publicDir, 'pwa-maskable-512x512.png'), createPng(512, 512, true));
fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), createPng(180, 180, false));
fs.writeFileSync(path.join(publicDir, 'favicon.ico'), createPng(64, 64, false));

console.log('Successfully generated neon tally mark PWA icons!');
