import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.join(__dirname, '..');
const dirsToScan = ['pages', 'components', 'mockups'];

function walkJs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJs(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const allFiles = dirsToScan.flatMap((d) => walkJs(path.join(srcDir, d)));

// A local money formatter in a page is how the app ended up with four spellings
// of the same number. `frontend/src/money.js` is the only place they may live.
const LOCAL_FORMATTER =
  /\b(?:function|const|let|var)\s+(format(?:Gp|GpSigned|Number|Percent|Price|Profit|SignedGp|Qty))\b/;

const pagesDir = path.join(srcDir, 'pages');
const pageFiles = fs.readdirSync(pagesDir).filter((name) => name.endsWith('.js'));

// A bare `.toLocaleString()` with no arguments is a local money formatter under
// another name: it uses the OS locale and skips the shared module's rules. The
// four date formatters below are the only allowed exceptions, and only because
// their receiver is named `date`.
const DATE_EXCEPTION_FILES = new Set([
  'FrequentItems.js',
  'Guides.js',
  'Methods.js',
  'ShopDeals.js',
]);
const BARE_TO_LOCALE_STRING = /\.\s*toLocaleString\s*\(\s*\)/g;

describe('money formatters stay in the shared module', () => {
  it('checks the page sources', () => {
    expect(pageFiles.length).toBeGreaterThan(0);
  });

  for (const file of pageFiles) {
    it(`${file} defines no local money formatter`, () => {
      const source = fs.readFileSync(path.join(pagesDir, file), 'utf8');
      const match = LOCAL_FORMATTER.exec(source);
      expect(match?.[1] ?? null).toBeNull();
    });
  }
});

describe('no bare toLocaleString() outside the shared module', () => {
  it('scans pages, components and mockups', () => {
    expect(allFiles.length).toBeGreaterThan(0);
  });

  for (const file of allFiles) {
    const rel = path.relative(srcDir, file);
    it(`${rel} has no bare toLocaleString()`, () => {
      let source = fs.readFileSync(file, 'utf8');
      const base = path.basename(file);
      if (DATE_EXCEPTION_FILES.has(base)) {
        // Allow the date formatter: `date.toLocaleString()`.
        source = source.replace(/date\s*\.\s*toLocaleString\s*\(\s*\)/g, '');
      }
      const matches = source.match(BARE_TO_LOCALE_STRING);
      expect(matches).toBeNull();
    });
  }
});