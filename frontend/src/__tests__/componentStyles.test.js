import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const css = readFileSync(join(__dirname, '..', 'styles', 'components.css'), 'utf8');

describe('component styles do not collide with page styles', () => {
  it('components.css does not define a bare .badge selector', () => {
    // A bare `.badge` (not `.rs-badge`) would override a page's own badges.
    expect(css).not.toMatch(/(^|[\s,{])\.badge(?![\w-])/m);
  });

  it('components.css does not define a ds-badge selector', () => {
    // Badge has one namespace: rs-badge.
    expect(css).not.toMatch(/\.ds-badge/);
  });
});

describe('component styles stay one system', () => {
  it('has one button family and no per-dialog copy of it', () => {
    expect(css).toMatch(/\n\.ds-btn \{/)
    expect(css).not.toMatch(/\.modal-(cancel|confirm|primary)-btn/);
  });

  it('never hides a focus outline without drawing another indicator', () => {
    // The only `outline: none` is the text controls' (one rule, two
    // selectors), and the same rule gives them the gold border and halo
    // instead.
    const outlines = [...css.matchAll(/outline:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(outlines.filter((value) => value === 'none')).toHaveLength(1);
    for (const block of css.split('\n\n')) {
      if (/outline:\s*none;/.test(block)) {
        expect(block).toMatch(/box-shadow:/);
        expect(block).toMatch(/--ds-control-border: var\(--gold\)/);
      }
    }
    // Everything else draws the shared ring.
    expect(outlines.filter((value) => value !== 'none')).toEqual(
      outlines.filter((value) => value !== 'none').map(() => '2px solid var(--focus-ring)')
    );
  });
});
