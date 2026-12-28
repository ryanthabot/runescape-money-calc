'use strict';
//
// Draws the offer-reader fixtures: backend/test/fixtures/offer-reader/*.png.
//
//   node backend/scripts/draw-offer-fixtures.js            (repo root)
//   node scripts/draw-offer-fixtures.js                    (from backend/)
//   node backend/scripts/draw-offer-fixtures.js --outDir DIR
//
// The fixtures are constructed, never recorded: the panels are drawn here
// with an anti-aliased stroke font that this script defines itself - every
// glyph is line and ellipse segments written by hand for this script, so no
// third-party font or data file enters the repository and the PNGs regenerate
// byte-for-byte deterministically (same inputs, same pixels, same bytes).
// The offer reader's tests read these files; run this script to regenerate
// them after changing a layout or a number.
//
// The four offer crops cover the game's common UI scales (scale 1 = 100%,
// scale 1.5 = 150%, drawn as 2 and 3 px per font unit), a buy and a sell
// offer, a sub-1k price and a 100m+ price, an optional guide-price row and an
// optional status row. The 150% pair carries the spec's hard shapes: a
// five-figure quantity whose total reads below the confidence floor, and a
// max-price offer whose ten-digit total the OCR reads as two adjacent
// fragments - the scan core verifies both totals against quantity x price,
// which is what carries them. The two negative crops are the game but not an
// offer slot (a chat box) and not the game at all (a gradient with a caption).

const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');

// ---------------------------------------------------------------------------
// The stroke font: glyphs on a 10x14 grid (x 0-10, y 0-14, y downwards).
// Every glyph is original line work written for this script.
// ---------------------------------------------------------------------------
const GLYPHS = {
  '0': { ellipses: [{ cx: 5, cy: 7, rx: 4, ry: 6.5 }] },
  '1': { segs: [[[2, 4], [5, 1]], [[5, 1], [5, 13]], [[3, 13], [8, 13]]] },
  '2': { segs: [[[1, 3], [3, 1], [7, 1], [9, 3]], [[9, 3], [2, 13], [9, 13]]] },
  '3': { segs: [[[1, 2], [3, 1], [6, 1], [8, 2], [9, 4], [8, 6], [5, 7]], [[5, 7], [8, 8], [9, 10], [8, 12], [6, 13], [3, 13], [1, 12]]] },
  '4': { segs: [[[7, 13], [7, 1], [1, 9], [9, 9]]] },
  '5': { segs: [[[9, 1], [3, 1], [2, 7], [5, 6], [7, 6], [9, 8], [9, 10], [8, 12], [6, 13], [3, 13], [1, 12]]] },
  '6': { segs: [[[8, 1], [3, 1], [1, 6], [1, 10], [3, 13], [6, 13], [8, 11], [8, 8], [6, 6], [3, 6], [1, 8]]] },
  '7': { segs: [[[1, 1], [9, 1], [4, 13]]] },
  '8': { ellipses: [{ cx: 5, cy: 4, rx: 3, ry: 3 }, { cx: 5, cy: 10, rx: 3.5, ry: 3 }] },
  '9': { segs: [[[2, 13], [7, 13], [9, 8], [9, 4], [7, 1], [4, 1], [2, 3], [2, 6], [4, 8], [7, 8], [9, 6]]] },
  ',': { segs: [[[5, 11], [4, 13], [5, 14]]] },
  A: { segs: [[[1, 13], [4, 1], [6, 1], [9, 13]], [[2, 8], [8, 8]]] },
  B: { segs: [[[2, 1], [2, 13]], [[2, 1], [7, 1], [9, 3], [9, 5], [7, 7], [2, 7]], [[2, 7], [7, 7], [9, 9], [9, 11], [7, 13], [2, 13]]] },
  C: { segs: [[[9, 2], [7, 1], [3, 1], [1, 3], [1, 11], [3, 13], [7, 13], [9, 12]]] },
  D: { segs: [[[2, 1], [2, 13]], [[2, 1], [6, 1], [9, 4], [9, 10], [6, 13], [2, 13]]] },
  E: { segs: [[[9, 1], [2, 1], [2, 13], [9, 13]], [[2, 7], [7, 7]]] },
  F: { segs: [[[2, 13], [2, 1], [9, 1]], [[2, 7], [7, 7]]] },
  G: { segs: [[[9, 2], [7, 1], [3, 1], [1, 3], [1, 11], [3, 13], [7, 13], [9, 11], [9, 7], [5, 7]]] },
  H: { segs: [[[2, 1], [2, 13]], [[8, 1], [8, 13]], [[2, 7], [8, 7]]] },
  I: { segs: [[[2, 1], [8, 1]], [[5, 1], [5, 13]], [[2, 13], [8, 13]]] },
  J: { segs: [[[8, 1], [8, 10], [6, 13], [3, 13], [1, 11]]] },
  K: { segs: [[[2, 1], [2, 13]], [[8, 1], [2, 7]], [[4, 6], [8, 13]]] },
  L: { segs: [[[2, 1], [2, 13], [9, 13]]] },
  M: { segs: [[[2, 13], [2, 1], [5, 8], [8, 1], [8, 13]]] },
  N: { segs: [[[2, 13], [2, 1], [8, 13], [8, 1]]] },
  O: { ellipses: [{ cx: 5, cy: 7, rx: 4, ry: 6 }] },
  P: { segs: [[[2, 13], [2, 1], [8, 1], [9, 3], [9, 5], [8, 7], [2, 7]]] },
  Q: { segs: [[[6, 9], [8, 13]]], ellipses: [{ cx: 5, cy: 7, rx: 4, ry: 6 }] },
  R: { segs: [[[2, 13], [2, 1], [7, 1], [9, 3], [9, 5], [7, 7], [2, 7]], [[4, 7], [9, 13]]] },
  S: { segs: [[[9, 2], [7, 1], [4, 1], [2, 2], [1, 4], [2, 6], [4, 7], [6, 7], [8, 8], [9, 10], [8, 12], [6, 13], [3, 13], [1, 12]]] },
  T: { segs: [[[1, 1], [9, 1]], [[5, 1], [5, 13]]] },
  U: { segs: [[[1, 1], [1, 10], [2, 12], [4, 13], [6, 13], [8, 12], [9, 10], [9, 1]]] },
  V: { segs: [[[1, 1], [5, 13]], [[9, 1], [5, 13]]] },
  W: { segs: [[[1, 1], [2, 13], [5, 5], [8, 13], [9, 1]]] },
  X: { segs: [[[1, 1], [9, 13]], [[9, 1], [1, 13]]] },
  Y: { segs: [[[1, 1], [5, 7]], [[9, 1], [5, 7]], [[5, 7], [5, 13]]] },
  Z: { segs: [[[1, 1], [9, 1], [1, 13], [9, 13]]] }
};

// Distance from a point to a segment, for the anti-aliased stroke fill.
function segmentDistance(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const lengthSquared = abx * abx + aby * aby;
  let t = lengthSquared === 0 ? 0 : ((px - ax) * abx + (py - ay) * aby) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function drawGlyph(png, ch, x0, y0, unit, ink) {
  const glyph = GLYPHS[ch];
  if (!glyph) throw new Error(`no glyph for ${JSON.stringify(ch)}`);
  const halfWidth = 0.9 * unit;
  const put = (px, py, distance) => {
    const coverage = Math.max(0, Math.min(1, halfWidth - distance + 0.5));
    if (coverage <= 0) return;
    const alpha = coverage * ink.a;
    const idx = (png.width * py + px) << 2;
    png.data[idx] = Math.round(png.data[idx] * (1 - alpha) + ink.r * alpha);
    png.data[idx + 1] = Math.round(png.data[idx + 1] * (1 - alpha) + ink.g * alpha);
    png.data[idx + 2] = Math.round(png.data[idx + 2] * (1 - alpha) + ink.b * alpha);
  };
  const toPx = (p) => [x0 + p[0] * unit, y0 + p[1] * unit];
  for (const poly of glyph.segs || []) {
    for (let i = 0; i < poly.length - 1; i += 1) {
      const [ax, ay] = toPx(poly[i]);
      const [bx, by] = toPx(poly[i + 1]);
      const minX = Math.max(0, Math.floor(Math.min(ax, bx) - halfWidth - 1));
      const maxX = Math.min(png.width - 1, Math.ceil(Math.max(ax, bx) + halfWidth + 1));
      const minY = Math.max(0, Math.floor(Math.min(ay, by) - halfWidth - 1));
      const maxY = Math.min(png.height - 1, Math.ceil(Math.max(ay, by) + halfWidth + 1));
      for (let py = minY; py <= maxY; py += 1) {
        for (let px = minX; px <= maxX; px += 1) {
          put(px, py, segmentDistance(px + 0.5, py + 0.5, ax, ay, bx, by));
        }
      }
    }
  }
  for (const ellipse of glyph.ellipses || []) {
    const cx = x0 + ellipse.cx * unit;
    const cy = y0 + ellipse.cy * unit;
    const rx = ellipse.rx * unit;
    const ry = ellipse.ry * unit;
    const meanR = (rx + ry) / 2;
    const minX = Math.max(0, Math.floor(cx - rx - halfWidth - 2));
    const maxX = Math.min(png.width - 1, Math.ceil(cx + rx + halfWidth + 2));
    const minY = Math.max(0, Math.floor(cy - ry - halfWidth - 2));
    const maxY = Math.min(png.height - 1, Math.ceil(cy + ry + halfWidth + 2));
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const nx = (px + 0.5 - cx) / rx;
        const ny = (py + 0.5 - cy) / ry;
        // Distance to the ellipse's curve, outwards or inwards, so the
        // stroke fills a ring - not the whole interior.
        put(px, py, Math.abs((Math.hypot(nx, ny) - 1) * meanR));
      }
    }
  }
}

// Text starts at x0 and advances 11 units per character (10 wide + 1 space).
function drawText(png, text, x0, y0, unit, ink) {
  let x = x0;
  for (const raw of text) {
    if (raw !== ' ') drawGlyph(png, raw.toUpperCase(), x, y0, unit, ink);
    x += 12 * unit;
  }
  return x;
}

function fill(png, r, g, b) {
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
}

// ---------------------------------------------------------------------------
// The panels. One row slot is 24 units tall, the glyphs 14: the ten-unit gap
// between a label row and its value row keeps tesseract's line grouping from
// fusing a label with a narrow value underneath it (a lone "5" must survive
// as its own word). Values sit in input-box outlines like the game's fields.
// ---------------------------------------------------------------------------
const ROW_UNITS = 24;
const GLYPH_UNITS = 14;
const INK = {
  heading: { r: 232, g: 188, b: 96, a: 1 },   // the game's gold accent
  value: { r: 235, g: 233, b: 208, a: 1 },    // the bright figure ink
  label: { r: 172, g: 172, b: 160, a: 1 },    // the quiet label ink
  status: { r: 146, g: 208, b: 120, a: 1 },   // the completion green
  box: { r: 58, g: 62, b: 70, a: 1 }          // the input-box outline
};

function outlineBox(png, x, y, width, height, ink, unit) {
  const strokes = [
    [[x, y], [x + width, y]],
    [[x + width, y], [x + width, y + height]],
    [[x + width, y + height], [x, y + height]],
    [[x, y + height], [x, y]]
  ];
  for (const [a, b] of strokes) drawGlyphSegments(png, a, b, ink, unit);
}

function drawGlyphSegments(png, a, b, ink, unit) {
  const halfWidth = 0.9 * unit;
  const [ax, ay] = a;
  const [bx, by] = b;
  const put = (px, py, distance) => {
    const coverage = Math.max(0, Math.min(1, halfWidth - distance + 0.5));
    if (coverage <= 0) return;
    const alpha = coverage * ink.a;
    const idx = (png.width * py + px) << 2;
    png.data[idx] = Math.round(png.data[idx] * (1 - alpha) + ink.r * alpha);
    png.data[idx + 1] = Math.round(png.data[idx + 1] * (1 - alpha) + ink.g * alpha);
    png.data[idx + 2] = Math.round(png.data[idx + 2] * (1 - alpha) + ink.b * alpha);
  };
  const minX = Math.max(0, Math.floor(Math.min(ax, bx) - halfWidth - 1));
  const maxX = Math.min(png.width - 1, Math.ceil(Math.max(ax, bx) + halfWidth + 1));
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - halfWidth - 1));
  const maxY = Math.min(png.height - 1, Math.ceil(Math.max(ay, by) + halfWidth + 1));
  for (let py = minY; py <= maxY; py += 1) {
    for (let px = minX; px <= maxX; px += 1) {
      put(px, py, segmentDistance(px + 0.5, py + 0.5, ax, ay, bx, by));
    }
  }
}

function panelSize(rows, unit) {
  const widest = Math.max(...rows.map((row) => row.text.length));
  return {
    width: 10 * unit * 2 + widest * 12 * unit,
    height: 8 * unit * 2 + rows.length * ROW_UNITS * unit
  };
}

function drawPanel(rows, unit) {
  const { width, height } = panelSize(rows, unit);
  const png = new PNG({ width, height });
  // The offer panel's dark surface.
  fill(png, 34, 36, 42);
  rows.forEach((row, index) => {
    const y = 8 * unit + index * ROW_UNITS * unit;
    if (row.box) {
      // An input-box outline around a value, 5 units of padding past the
      // glyphs, like the game's quantity and price fields - and far enough
      // from the glyphs that the outline never reads as part of them.
      const textWidth = row.text.length * 12 * unit;
      outlineBox(png, 10 * unit - 5 * unit, y - 5 * unit, textWidth + 10 * unit, GLYPH_UNITS * unit + 10 * unit, INK.box, unit);
    }
    drawText(png, row.text, 10 * unit, y, unit, INK[row.ink || 'value']);
  });
  return PNG.sync.write(png);
}

// One offer panel: side heading, item name, Quantity, Price and Total rows
// with their values, then the optional guide-price and status rows. The
// value rows carry box: true - the game draws them inside input fields.
function offerRows({ side, item, quantity, price, total, guide, status }) {
  const rows = [
    { text: `${side} OFFER`, ink: 'heading' },
    { text: item, ink: 'value' },
    { text: 'Quantity', ink: 'label' },
    { text: quantity, ink: 'value', box: true },
    { text: 'Price', ink: 'label' },
    { text: price, ink: 'value', box: true },
    { text: 'Total', ink: 'label' },
    { text: total, ink: 'value', box: true }
  ];
  if (guide) {
    rows.push({ text: 'Guide price', ink: 'label' });
    rows.push({ text: guide, ink: 'value', box: true });
  }
  if (status) {
    rows.push({ text: status, ink: 'status' });
  }
  return rows;
}

// The game but not an offer slot: a chat box, with numbers in it and no
// offer row anywhere (no side word, no Quantity/Price labels).
const CHAT_ROWS = [
  { text: 'Welcome to RuneScape', ink: 'heading' },
  { text: 'You have earned 12,000 XP in Farming', ink: 'value' },
  { text: 'Your Grand Exchange clone has been removed', ink: 'value' },
  { text: 'SCaper77 anyone trading magic logs', ink: 'status' }
];

// Not the game at all: a smooth two-colour gradient with a caption.
function drawGradient(caption) {
  const unit = 2;
  const width = 10 * unit * 2 + caption.length * 11 * unit;
  const height = 8 * unit * 2 + 2 * ROW_UNITS * unit;
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    const t = y / (height - 1);
    const r = Math.round(38 + (12 - 38) * t);
    const g = Math.round(84 + (152 - 84) * t);
    const b = Math.round(148 + (196 - 148) * t);
    for (let x = 0; x < width; x += 1) {
      const idx = (png.width * y + x) << 2;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }
  drawText(png, caption, 10 * unit, height - 8 * unit - GLYPH_UNITS * unit, unit, INK.value);
  return PNG.sync.write(png);
}

// The fixtures. Item names are catalogue names (the tests resolve them
// through the mock catalogue, which carries the same entries); quantities
// and prices come out of the reader exact. quantity x price equals the total
// on every offer, and stays inside the trade log's exact-product bound.
const FIXTURES = [
  {
    file: 'offer-buy-100.png',
    unit: 2, // the game's 100% UI scale
    panel: offerRows({
      side: 'BUY',
      item: 'Magic logs',
      quantity: '12,000',
      price: '211', // sub-1k price
      total: '2,532,000',
      guide: '210',
      status: null
    })
  },
  {
    file: 'offer-sell-100.png',
    unit: 2,
    panel: offerRows({
      side: 'SELL',
      item: 'Abyssal whip',
      quantity: '5',
      price: '137,000,000', // 100m+ price
      total: '685,000,000',
      guide: null,
      status: 'OFFER COMPLETE'
    })
  },
  {
    file: 'offer-buy-150.png',
    unit: 3, // the game's 150% UI scale
    panel: offerRows({
      side: 'BUY',
      item: 'Rune sword',
      quantity: '12,500', // the spec's shape: the total reads below the floor
      price: '1,020',
      total: '12,750,000',
      guide: '1,024',
      status: null
    })
  },
  {
    file: 'offer-sell-150.png',
    unit: 3,
    panel: offerRows({
      side: 'SELL',
      item: 'Abyssal whip',
      quantity: '2', // the spec's shape: a max-price offer
      price: '2,147,483,647', // the game's 32-bit price cap
      total: '4,294,967,294', // ten digits - the OCR reads it as two fragments
      guide: null,
      status: 'OFFER COMPLETE'
    })
  },
  {
    file: 'not-an-offer.png',
    unit: 2,
    panel: CHAT_ROWS
  }
];

function parseArgs(argv) {
  const args = { outDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--outDir') {
      args.outDir = argv[i + 1];
      i += 1;
    } else if (argv[i].startsWith('--outDir=')) {
      args.outDir = argv[i].slice('--outDir='.length);
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = args.outDir
    ? path.resolve(process.cwd(), args.outDir)
    : path.resolve(__dirname, '..', 'test', 'fixtures', 'offer-reader');
  fs.mkdirSync(outDir, { recursive: true });
  for (const fixture of FIXTURES) {
    fs.writeFileSync(path.join(outDir, fixture.file), drawPanel(fixture.panel, fixture.unit));
  }
  fs.writeFileSync(path.join(outDir, 'not-a-game.png'), drawGradient('Screenshot'));
  console.log(`Wrote ${FIXTURES.length + 1} offer-reader fixtures to ${outDir}`);
}

main();
