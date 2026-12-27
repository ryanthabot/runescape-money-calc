import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// The shared error banner (styles/index.css) carries a message and sometimes
// an action beside it, such as a Retry. Its arrangement is asserted from the
// source because jsdom has no layout: without a flex row and a token gap the
// action sits flush against the message.
const css = readFileSync(join(__dirname, '..', 'styles', 'index.css'), 'utf8');
const block = css.match(/\.error-message \{([^}]*)\}/)?.[1] ?? '';

describe('the shared error banner', () => {
  it('arranges a message and its action apart', () => {
    expect(block).toMatch(/display:\s*flex;/);
    expect(block).toMatch(/align-items:\s*center;/);
    expect(block).toMatch(/gap:\s*var\(--space-\d+\);/);
  });
});
