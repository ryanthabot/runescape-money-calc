import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const stylesDir = join(__dirname, '..', 'styles');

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
});
