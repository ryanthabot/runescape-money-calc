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
  '--accent-color', '--accent-hover', '--accent-text',
  '--success-color', '--error-color', '--error-hover',
  '--warning-color',
  '--trend-positive', '--trend-negative', '--trend-neutral',
  '--gold-text', '--focus-ring',
];

const surfaces = [
  // The three every page styles from, and the three the direction added: the
  // canvas the navigation sits on, the work area behind the cards, and what
  // floats above the page.
  '--bg-primary', '--bg-secondary', '--bg-tertiary',
  '--bg-canvas', '--bg-page', '--bg-elevated',
];

describe('design tokens: the direction', () => {
  // docs/design/direction.md: the surface ladder, the control outline, the
  // pill, the sans voice and the retired effects, in both themes.
  const css = readFileSync(tokensPath, 'utf8');

  function themeBlock(selector) {
    // The light block runs from its selector to the dark block; the dark block
    // runs to the end of the file (a comment may name the other selector).
    const darkStart = css.indexOf("[data-theme='dark'] {");
    expect(darkStart).toBeGreaterThan(0);
    const start = css.indexOf(`${selector} {`);
    expect(start).toBeGreaterThanOrEqual(0);
    return selector === ':root' ? css.slice(start, darkStart) : css.slice(darkStart);
  }

  // Colours: one value per theme.
  const colourTokens = [
    '--bg-canvas', '--bg-page', '--bg-elevated',
    '--border-control', '--gold-border',
    '--shadow-gold', '--scrollbar-thumb',
    '--trend-positive-soft', '--trend-negative-soft',
  ];
  // Shape, type and the shell: the same in both themes, so defined once (the
  // hover thumb is the theme's own gold, through a variable).
  const sharedTokens = [
    '--radius-pill', '--radius-pop',
    '--tracking-tight', '--tracking-label',
    '--sidebar-width', '--page-gutter-x', '--page-gutter-y',
    '--motion-slow', '--scrollbar-thumb-hover',
  ];

  it('defines the colour tokens of the direction once per theme', () => {
    for (const selector of [':root', "[data-theme='dark']"]) {
      const block = themeBlock(selector);
      for (const token of colourTokens) {
        expect(block, `${selector} lacks ${token}`).toMatch(new RegExp(`${token}\\s*:`));
      }
    }
  });

  it('defines the shape, type and shell tokens of the direction once, for both themes', () => {
    const root = themeBlock(':root');
    const dark = themeBlock("[data-theme='dark']");
    for (const token of sharedTokens) {
      expect(root, `:root lacks ${token}`).toMatch(new RegExp(`${token}\\s*:`));
      expect(dark, `the dark block redefines ${token}`).not.toMatch(new RegExp(`${token}\\s*:`));
    }
  });

  it('sets headings in the sans voice: a serif family is neither shipped nor named', () => {
    // `sans-serif` is the last fallback; a bare `serif` (Palatino, Georgia) is out.
    expect(css).not.toMatch(/(?<!sans-)serif/i);
    expect(css).toMatch(/--font-display:\s*'Segoe UI Variable Display'/);
    expect(css).toMatch(/--font-mono:\s*'Cascadia Mono'/);
  });

  it('gives every heading level the display voice', () => {
    // h1 to h6, so no level is left to the browser's default bold in the body face.
    const base = readFileSync(join(__dirname, '..', 'styles', 'index.css'), 'utf8');
    expect(base).toMatch(
      /h1,\s*h2,\s*h3,\s*h4,\s*h5,\s*h6\s*\{[^}]*font-family:\s*var\(--font-display\);[^}]*font-weight:\s*600;/
    );
  });

  it('keeps the retired effects neutral, so an older page style computes to no glow or bevel', () => {
    const root = themeBlock(':root');
    expect(root).toMatch(/--glow-gold:\s*0 0 0 0 rgba\([^)]*,\s*0\)/);
    expect(root).toMatch(/--glow-ambient:\s*rgba\([^)]*,\s*0\)/);
    expect(root).toMatch(/--edge-highlight:\s*rgba\([^)]*,\s*0\)/);
    // The dark block inherits them: it does not redefine any of the three.
    const dark = themeBlock("[data-theme='dark']");
    for (const token of ['--glow-gold', '--glow-ambient', '--edge-highlight']) {
      expect(dark).not.toMatch(new RegExp(`${token}\\s*:`));
    }
  });
});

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

  // WCAG 1.4.11 (non-text contrast): the one line that on its own outlines a
  // text control or a checkbox reaches 3:1 on every surface a control sits on.
  for (const [theme, vars] of [['light', lightVars], ['dark', darkVars]]) {
    it(`${theme}: --border-control reaches 3:1 on the control surfaces`, () => {
      const line = parseColor(vars['--border-control']);
      expect(line).not.toBeNull();
      for (const surf of ['--bg-primary', '--bg-secondary', '--bg-tertiary', '--bg-elevated']) {
        expect(contrast(line, parseColor(vars[surf])), `${surf}`).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
