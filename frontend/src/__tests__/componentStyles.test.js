import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('component styles do not collide with page styles', () => {
  it('components.css does not define a bare .badge selector', () => {
    const css = readFileSync(join(__dirname, '..', 'styles', 'components.css'), 'utf8');
    // A bare `.badge` (not `.rs-badge`) would override Guides badges.
    expect(css).not.toMatch(/(^|[\s,{])\.badge(?![\w-])/m);
  });

  it('components.css does not define a ds-badge selector', () => {
    const css = readFileSync(join(__dirname, '..', 'styles', 'components.css'), 'utf8');
    // Badge has one namespace: rs-badge.
    expect(css).not.toMatch(/\.ds-badge/);
  });
});
