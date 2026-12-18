import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const tokensPath = join(__dirname, '..', 'styles', 'tokens.css');

function block(css, selector) {
  const i = css.indexOf(selector);
  if (i < 0) throw new Error(`missing ${selector}`);
  const j = css.indexOf('{', i);
  let depth = 0;
  let k = j;
  while (k < css.length) {
    if (css[k] === '{') depth += 1;
    else if (css[k] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(j + 1, k);
    }
    k += 1;
  }
  throw new Error(`unterminated ${selector}`);
}

function parseVars(b) {
  const out = {};
  for (const m of b.matchAll(/(--[\w-]+)\s*:\s*(.*?);/gs)) {
    out[m[1]] = m[2].trim();
  }
  return out;
}

function hexToRgb(h) {
  h = h.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (h.length === 4) h = h.slice(0, 3).split('').map((c) => c + c).join('');
  if (h.length === 8) h = h.slice(0, 6);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function parseColor(v) {
  v = v.trim();
  const hm = v.match(/^#([0-9a-fA-F]{3,8})/);
  if (hm) return hexToRgb('#' + hm[1]);
  const rm = v.match(/^rgba?\((.+)\)$/);
  if (rm) {
    const inner = rm[1];
    if (inner.includes('var(')) return null;
    const parts = inner.split(',').map((p) => p.trim());
    return [parseInt(parseFloat(parts[0])), parseInt(parseFloat(parts[1])), parseInt(parseFloat(parts[2]))];
  }
  return null;
}

function relLum(rgb) {
  const ch = (c) => {
    c = c / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(rgb[0]) + 0.7152 * ch(rgb[1]) + 0.0722 * ch(rgb[2]);
}

function contrast(c1, c2) {
  const l1 = relLum(c1);
  const l2 = relLum(c2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

const textTokens = [
  '--text-primary', '--text-secondary', '--text-muted',
  '--accent-color', '--accent-hover',
  '--success-color', '--error-color', '--error-hover',
  '--warning-color',
  '--trend-positive', '--trend-negative', '--trend-neutral',
  '--gold-text', '--focus-ring',
];

const surfaces = ['--bg-primary', '--bg-secondary', '--bg-tertiary'];

describe('design tokens: AA contrast', () => {
  const css = readFileSync(tokensPath, 'utf8');
  const lightVars = parseVars(block(css, ':root'));
  const darkVars = parseVars(block(css, "[data-theme='dark']"));

  for (const [theme, vars] of [['light', lightVars], ['dark', darkVars]]) {
    for (const token of textTokens) {
      if (!(token in vars)) continue;
      it(`${theme}: ${token} reaches 4.5:1 on all surfaces`, () => {
        const fg = parseColor(vars[token]);
        expect(fg).not.toBeNull();
        for (const surf of surfaces) {
          const bg = parseColor(vars[surf]);
          expect(bg).not.toBeNull();
          expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }

  // The fills a solid button wears, with the ink that goes on them: the pair
  // must hold on hover as well, or the label fades below AA as the pointer lands.
  const buttonFills = [
    ['--gold', '--on-gold'],
    ['--gold-hover', '--on-gold'],
    ['--error-color', '--on-error'],
    ['--error-hover', '--on-error'],
  ];

  for (const [theme, vars] of [['light', lightVars], ['dark', darkVars]]) {
    for (const [fill, ink] of buttonFills) {
      if (!(fill in vars) || !(ink in vars)) continue;
      it(`${theme}: ${ink} reaches 4.5:1 on ${fill}`, () => {
        expect(contrast(parseColor(vars[ink]), parseColor(vars[fill]))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
