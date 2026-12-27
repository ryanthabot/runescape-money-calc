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
  'history-chart-plot',
  'history-chart-svg',
  'history-area',
  'history-price-line',
  'history-price-dot',
  'history-price-dot-last',
  'history-vol-bar',
  'chart-gap-band',
  'chart-gap-label',
  'chart-grid-line',
  'chart-grid-line-axis',
  'chart-text',
  'chart-text-dim',
  'chart-crosshair',
  'chart-probe-dot',
  'chart-date-pill',
  'chart-date-text',
  'history-chart-note',
  'history-chart-loading',
  'history-chart-empty',
  'chart-controls',
  'chart-overlays',
  'chart-toggle',
  'chart-toggle-reason',
  'history-chart-legend',
  'legend-item',
  'legend-term',
  'legend-value',
  'legend-swatch',
  'legend-swatch-price',
  'legend-swatch-volume',
  'legend-swatch-line',
  'chart-visually-hidden'
];

// `.chart-text` as a whole class name, not the start of `.chart-text-dim`.
const classRule = (cls) => new RegExp(`\\.${cls}(?![\\w-])`);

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

  it('pages show the chart through the shared DetailDrawer, which imports PriceChart', () => {
    // The three market pages render their history chart inside the shared
    // drawer (components/DetailDrawer.js), which is the only one of them
    // that imports PriceChart directly; a page importing its own copy would
    // fork the chart's wiring.
    const drawerSrc = fs.readFileSync(
      path.resolve(__dirname, '../components/DetailDrawer.js'),
      'utf8'
    );
    expect(drawerSrc).toMatch(/from ['"]\.\/PriceChart['"]/);
    for (const name of ['Screener.js', 'HighAlch.js', 'ShopDeals.js']) {
      const src = fs.readFileSync(path.join(PAGES_DIR, name), 'utf8');
      expect(src, `${name} must show the history chart through DetailDrawer`).toMatch(
        /from ['"]\.\.\/components\/DetailDrawer['"]/
      );
    }
  });
});

describe('chart style ownership', () => {
  const priceChartCss = fs.readFileSync(path.join(STYLES_DIR, 'PriceChart.css'), 'utf8');
  // Every stylesheet a page brings, now or later: all but the app's base
  // styles, the tokens and the chart's own file.
  const OWNED_BY_OTHERS = ['PriceChart.css', 'index.css', 'tokens.css'];
  const pageStylesheets = fs
    .readdirSync(STYLES_DIR)
    .filter((f) => f.endsWith('.css') && !OWNED_BY_OTHERS.includes(f));

  it('PriceChart.css defines every base chart class', () => {
    for (const cls of CHART_STYLE_CLASSES) {
      expect(priceChartCss, `PriceChart.css is missing .${cls}`).toMatch(classRule(cls));
    }
  });

  it('no page stylesheet defines chart classes', () => {
    expect(pageStylesheets.length).toBeGreaterThan(5);
    for (const name of pageStylesheets) {
      const src = fs.readFileSync(path.join(STYLES_DIR, name), 'utf8');
      for (const cls of CHART_STYLE_CLASSES) {
        expect(src, `${name} defines .${cls}; chart styles belong in PriceChart.css`).not.toMatch(
          classRule(cls)
        );
      }
    }
  });

  it('PriceChart.css takes every colour from a token', () => {
    const withoutComments = priceChartCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(withoutComments).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(withoutComments).not.toMatch(/\brgba?\(|\bhsla?\(/);
  });
});