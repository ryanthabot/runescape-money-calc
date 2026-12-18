import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const PAGES_DIR = path.resolve(__dirname, '../pages');

describe('chart source scan', () => {
  const pageFiles = fs
    .readdirSync(PAGES_DIR)
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(PAGES_DIR, f));

  it('no page defines chart SVG markup or constants', () => {
    for (const file of pageFiles) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, `${file} defines chart SVG`).not.toMatch(/<svg|<polyline|viewBox|CHART_W/);
    }
  });

  it('pages that use the chart import it from ../components/PriceChart', () => {
    for (const name of ['Screener.js', 'HighAlch.js', 'ShopDeals.js']) {
      const src = fs.readFileSync(path.join(PAGES_DIR, name), 'utf8');
      expect(src).toMatch(/from ['"]\.\.\/components\/PriceChart['"]/);
    }
  });
});