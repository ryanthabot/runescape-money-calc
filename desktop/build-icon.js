// Generates desktop/assets/icon.png (256x256 gold coin, darker gold rim,
// transparent background) by encoding the PNG by hand (raw RGBA + zlib
// deflate — no image libraries), then wraps it into desktop/assets/icon.ico
// with png-to-ico. The outputs are committed; run `npm run icon` only to
// regenerate.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;
const CENTER = SIZE / 2;
const OUTER_R = 118; // outer edge of the rim (with 1px anti-aliased falloff)
const FACE_R = 102; // inner edge of the rim
const FACE = [242, 198, 78]; // bright gold
const RIM = [172, 122, 34]; // darker gold

function clamp(v, lo, hi) {
  return Math.min(Math.max(v, lo), hi);
}

function coinPixel(x, y) {
  const dx = x + 0.5 - CENTER;
  const dy = y + 0.5 - CENTER;
  const r = Math.sqrt(dx * dx + dy * dy);
  const coverage = Math.round(clamp(OUTER_R - r + 0.5, 0, 1) * 255);
  if (coverage <= 0) return [0, 0, 0, 0];

  let color;
  if (r > FACE_R) {
    color = RIM;
  } else {
    // Slight radial shading so the face reads as a coin, not a flat disc.
    const t = r / FACE_R;
    const shade = 1 - 0.2 * t * t;
    color = FACE.map((c) => Math.round(c * shade));
  }
  return [color[0], color[1], color[2], coverage];
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(rgba, width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  // compression(0), filter(0), interlace(0) are already zero bytes

  // Each scanline is prefixed with filter byte 0 (None).
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

async function main() {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const [r, g, b, a] = coinPixel(x, y);
      const offset = (y * SIZE + x) * 4;
      rgba[offset] = r;
      rgba[offset + 1] = g;
      rgba[offset + 2] = b;
      rgba[offset + 3] = a;
    }
  }

  const png = encodePng(rgba, SIZE, SIZE);
  const assetsDir = path.join(__dirname, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const pngPath = path.join(assetsDir, 'icon.png');
  fs.writeFileSync(pngPath, png);

  // png-to-ico v3 is ESM; under require() the function sits on `.default`.
  // It also derives 48/32/16px BMP entries from the 256px source.
  const pngToIco = require('png-to-ico').default;
  fs.writeFileSync(path.join(assetsDir, 'icon.ico'), await pngToIco(pngPath));

  console.log(`Wrote ${pngPath} (${png.length} bytes) and icon.ico`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
