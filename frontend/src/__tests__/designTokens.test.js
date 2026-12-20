import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

const frontend = join(__dirname, '..');
const stylesDir = join(frontend, 'styles');

function stylesheets(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? stylesheets(full) : [full];
  });
}

// The design system's own files: the shared components, every layout's
// arrangement files and the dev showcase's chrome.
const designSystemCss = [
  join(stylesDir, 'components.css'),
  ...stylesheets(join(stylesDir, 'layouts')),
  ...stylesheets(join(frontend, 'dev')),
].filter((file) => file.endsWith('.css'));

describe('design tokens: no colour literals outside tokens.css', () => {
  it('has no colour literal with numeric components in any stylesheet except tokens.css', () => {
    const files = readdirSync(stylesDir).filter((f) => f.endsWith('.css') && f !== 'tokens.css');
    // hex colours or rgb/rgba/hsl/hsla functions whose colour component is a number
    const colourLiteral = /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(\s*\d|rgba?\s*\(\s*var\([^)]*\)\s*,\s*\d|hsla?\s*\(\s*\d/i;
    const offenders = [];
    for (const file of files) {
      const content = readFileSync(join(stylesDir, file), 'utf8');
      const match = content.match(colourLiteral);
      if (match) offenders.push(`${file}: ${match[0]}`);
    }
    expect(offenders).toEqual([]);
  });

  it('has no colour at all outside tokens.css in the design system, layouts included', () => {
    expect(designSystemCss.length).toBeGreaterThan(3);
    // The same pattern, plus the two colour keywords a hex check would miss
    // (not the `white` of `white-space`).
    const colourLiteral =
      /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(\s*\d|rgba?\s*\(\s*var\([^)]*\)\s*,\s*\d|hsla?\s*\(\s*\d|(?<![\w-])(white|black)(?![\w-])/i;
    const offenders = [];
    for (const file of designSystemCss) {
      const content = readFileSync(file, 'utf8');
      const match = content.match(colourLiteral);
      if (match) offenders.push(`${file.replace(frontend, '')}: ${match[0]}`);
    }
    expect(offenders).toEqual([]);
  });
});

// The second slice folded the literals the first slice's review found into the
// scale (docs/design/direction.md, section 6). Each is defined once, for both
// themes, like the other shape, type and motion tokens.
describe('design tokens: the values the second slice added to the scale', () => {
  const css = readFileSync(join(stylesDir, 'tokens.css'), 'utf8');
  const darkStart = css.indexOf("[data-theme='dark'] {");
  const root = css.slice(css.indexOf(':root {'), darkStart);
  const dark = css.slice(darkStart);

  const added = [
    '--radius-kbd',
    '--font-size-title',
    '--line-height-title',
    '--motion-spinner',
    '--motion-skeleton',
  ];

  it('defines each one in :root and does not redefine it in the dark block', () => {
    for (const token of added) {
      expect(root, `:root lacks ${token}`).toMatch(new RegExp(`${token}\\s*:`));
      expect(dark, `the dark block redefines ${token}`).not.toMatch(new RegExp(`${token}\\s*:`));
    }
  });

  it('gives the page title its own step between lg and xl', () => {
    const size = (name) => parseFloat(root.match(new RegExp(`${name}:\\s*([\\d.]+)rem`))[1]);
    expect(size('--font-size-title')).toBeGreaterThan(size('--font-size-lg'));
    expect(size('--font-size-title')).toBeLessThan(size('--font-size-xl'));
  });
});
