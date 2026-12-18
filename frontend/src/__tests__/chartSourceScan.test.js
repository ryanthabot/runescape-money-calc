import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const PAGES_DIR = path.resolve(__dirname, '../pages');
const STYLES_DIR = path.resolve(__dirname, '../styles');

// Every class the shared chart component relies on for its base rendering.
// They belong in PriceChart.css, next to PriceChart.js — never in a page
// stylesheet, so the chart is usable from any page.
const CHART_STYLE_CLASSES = [
  'history-chart',
  'history-chart-svg',
  'history-price-line',
  'history-price-dot',
  'history-price-dot-last',
  'history-vol-bar',
  'chart-grid-line',
  'chart-text',
  'chart-text-dim',
  'history-chart-note',
  'history-chart-loading',
  'history-chart-empty',
  'history-chart-error',
  'history-chart-legend',
  'legend-item',
  'legend-swatch',
  'legend-swatch-price',
  'legend-swatch-volume',
  'legend-swatch-line'
];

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

describe('chart style ownership', () => {
  const priceChartCss = fs.readFileSync(path.join(STYLES_DIR, 'PriceChart.css'), 'utf8');

  it('PriceChart.css defines every base chart class', () => {
    for (const cls of CHART_STYLE_CLASSES) {
      expect(priceChartCss, `PriceChart.css is missing .${cls}`).toContain(`.${cls}`);
    }
  });

  it('no page stylesheet defines chart classes', () => {
    for (const name of ['Screener.css', 'HighAlch.css', 'ShopDeals.css']) {
      const src = fs.readFileSync(path.join(STYLES_DIR, name), 'utf8');
      for (const cls of CHART_STYLE_CLASSES) {
        expect(src, `${name} defines .${cls}; chart styles belong in PriceChart.css`).not.toContain(
          `.${cls}`
        );
      }
    }
  });
});