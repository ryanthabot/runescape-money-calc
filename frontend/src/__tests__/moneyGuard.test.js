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

// A locale-dependent date call is how the app ended up with seven hand-rolled
// date formatters: dates floated with the host OS while money stayed pinned.
// `frontend/src/dateTime.js` is the only place they may live (like money.js it
// sits outside the scanned directories). Every `toLocale*` call must name its
// locale — a bare call or an `undefined` one uses the OS locale.
const UNPINNED_TO_LOCALE =
  /\.\s*toLocale(?:String|DateString|TimeString)\s*\(\s*(?:undefined\s*)?[),]/g;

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

describe('no locale-dependent toLocale* call outside the shared module', () => {
  it('scans pages, components and mockups', () => {
    expect(allFiles.length).toBeGreaterThan(0);
  });

  for (const file of allFiles) {
    const rel = path.relative(srcDir, file);
    it(`${rel} names a locale on every toLocale* call`, () => {
      const source = fs.readFileSync(file, 'utf8');
      const matches = source.match(UNPINNED_TO_LOCALE);
      expect(matches).toBeNull();
    });
  }
});