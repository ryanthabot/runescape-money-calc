import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cwd } from 'node:process';

// Pages that used to carry their own money formatters. Reading the sources
// from disk means a formatter copy-pasted back into any of them fails here,
// even if no test happens to render that page.
const PAGES = [
  'HighAlch',
  'Screener',
  'ShopDeals',
  'Methods',
  'MyMethods',
  'Guides',
  'Search',
  'CollectionDetail'
];

const FORBIDDEN = [
  'formatGp',
  'formatGpSigned',
  'formatSignedGp',
  'formatNumber',
  'formatPercent',
  'formatPrice',
  'formatProfit'
];

describe('one money module', () => {
  for (const page of PAGES) {
    it(`${page} imports money.js and keeps no local formatter`, () => {
      const source = readFileSync(resolve(cwd(), 'src', 'pages', `${page}.js`), 'utf8');

      expect(source, `${page} must import from ../money`).toMatch(/from '\.\.\/money'/);

      for (const name of FORBIDDEN) {
        const localDefinition = new RegExp(`(?:function|const)\\s+${name}\\s*[(=]`);
        expect(source, `${page} defines its own ${name}`).not.toMatch(localDefinition);
      }
    });
  }
});
