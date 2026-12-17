import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const pagesDir = path.join(__dirname, '..', 'pages');

// A local money formatter in a page is how the app ended up with four spellings
// of the same number. `frontend/src/money.js` is the only place they may live.
const LOCAL_FORMATTER =
  /\b(?:function|const|let|var)\s+(format(?:Gp|GpSigned|Number|Percent|Price|Profit|SignedGp|Qty))\b/;

const pageFiles = fs.readdirSync(pagesDir).filter((name) => name.endsWith('.js'));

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
