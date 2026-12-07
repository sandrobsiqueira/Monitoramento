import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const SIZE = 256;

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function wrapPngInIco(pngBuf) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type ICO
  header.writeUInt16LE(1, 4); // 1 image

  const entry = Buffer.alloc(16);
  entry[0] = 0; // 256px
  entry[1] = 0; // 256px
  entry[2] = 0; // palette
  entry[3] = 0; // reserved
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bpp
  entry.writeUInt32LE(pngBuf.length, 8);
  entry.writeUInt32LE(22, 12); // offset (6 + 16)

  return Buffer.concat([header, entry, pngBuf]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function renderNetPulseIcon() {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const cx = SIZE / 2;
  const cy = SIZE / 2;
  const radius = 48;
  const pad = 12;

  const pulsePts = [
    [42, 134],
    [82, 134],
    [102, 82],
    [130, 178],
    [156, 108],
    [174, 134],
    [214, 134],
  ];

  const nodes = [
    [68, 66, 11],
    [188, 66, 11],
    [188, 192, 11],
  ];

  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const idx = (y * SIZE + x) * 4;

      // Rounded rect SDF
      const qx = Math.abs(x - cx) - (SIZE / 2 - pad - radius);
      const qy = Math.abs(y - cy) - (SIZE / 2 - pad - radius);
      const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;

      if (sdf > 1) {
        rgba[idx + 3] = 0;
        continue;
      }

      const bgAlpha = sdf > 0 ? Math.round((1 - sdf) * 255) : 255;

      // Gradient navy -> deep teal
      const gradT = (x * 0.4 + y * 0.6) / SIZE;
      let r = Math.round(12 + gradT * 10);
      let g = Math.round(28 + gradT * 52);
      let b = Math.round(54 + gradT * 64);

      // Subtle radar ring
      const dCenter = Math.hypot(x - cx, y - cy);
      if (Math.abs(dCenter - 82) < 2.2) {
        r = 38;
        g = 152;
        b = 196;
      }

      // Pulse waveform in bright sky cyan
      let minLine = 999;
      for (let i = 0; i < pulsePts.length - 1; i += 1) {
        const d = distToSegment(
          x,
          y,
          pulsePts[i][0],
          pulsePts[i][1],
          pulsePts[i + 1][0],
          pulsePts[i + 1][1],
        );
        if (d < minLine) minLine = d;
      }

      if (minLine < 8.5) {
        const blend = minLine < 6 ? 1 : (8.5 - minLine) / 2.5;
        r = Math.round(r * (1 - blend) + 56 * blend);
        g = Math.round(g * (1 - blend) + 189 * blend);
        b = Math.round(b * (1 - blend) + 248 * blend);
      }

      // Corner network nodes in emerald/white
      for (const [nx, ny, nr] of nodes) {
        const dn = Math.hypot(x - nx, y - ny);
        if (dn < nr) {
          r = 52;
          g = 211;
          b = 153;
        } else if (dn < nr + 2.5) {
          r = 224;
          g = 242;
          b = 254;
        }
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = bgAlpha;
    }
  }

  return encodePng(SIZE, SIZE, rgba);
}

const outDir = path.resolve(process.cwd(), 'build');
fs.mkdirSync(outDir, { recursive: true });
const png = renderNetPulseIcon();
const ico = wrapPngInIco(png);
fs.writeFileSync(path.join(outDir, 'icon.png'), png);
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);
console.log('Ícones gerados em build/icon.png e build/icon.ico');
