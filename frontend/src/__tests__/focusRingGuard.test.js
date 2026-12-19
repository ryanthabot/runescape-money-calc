import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

// The global rule (styles/index.css) gives every focused element a 2px gold
// ring: `:focus-visible { outline: 2px solid var(--focus-ring); }`. A page
// rule that sets `outline: none` on :focus is more specific (0,2,0 vs 0,1,0),
// so it wins on keyboard focus too and the ring disappears — leaving a 1px
// border-colour swap as the only indicator, which is not a visible focus
// indicator. The one sanctioned replacement is the design system's own
// ds-input treatment: outline: none plus a box-shadow ring in the same rule
// (styles/components.css, `.ds-input:focus-visible`). Anything else is a bug.
const OUTLINE_NONE = /outline\s*:\s*(?:none|0)\b/;
const FOCUS_SELECTOR = /:focus(?:-visible)?\b/;
const RING_SHADOW = /box-shadow\s*:[^;]*\b0\s+0\s+0\b/;

function stylesheets(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? stylesheets(full) : [full];
  });
}

const srcDir = join(__dirname, '..');
const allCss = stylesheets(srcDir).filter((file) => file.endsWith('.css')).sort();

// Blank out comments while preserving offsets, so line numbers stay truthful.
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

// Collect plain rules, recursing into at-rule bodies (@media and friends).
// Returns { selector, body, offset } with offsets into the padded source.
function collectRules(css, atRule = '', rules = [], start = 0) {
  let buf = '';
  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i];
    if (ch !== '{') {
      buf += ch;
      continue;
    }
    const prelude = buf.trim();
    buf = '';
    let depth = 1;
    let j = i + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') depth -= 1;
      j += 1;
    }
    const body = css.slice(i + 1, j - 1);
    if (prelude.startsWith('@')) {
      collectRules(body, prelude, rules, start + i + 1);
    } else {
      rules.push({ selector: prelude, body, offset: start + i, atRule });
    }
    i = j - 1;
    buf = '';
  }
  return rules;
}

function bareOutlineViolations(file) {
  const source = stripComments(readFileSync(file, 'utf8'));
  const rel = relative(srcDir, file);
  const violations = [];
  for (const rule of collectRules(source)) {
    if (!OUTLINE_NONE.test(rule.body)) continue;
    const sanctioned =
      FOCUS_SELECTOR.test(rule.selector) && RING_SHADOW.test(rule.body);
    if (sanctioned) continue;
    const line = source.slice(0, rule.offset).split('\n').length;
    const where = rule.atRule
      ? `${rel}:${line} (inside ${rule.atRule})`
      : `${rel}:${line}`;
    const fix = FOCUS_SELECTOR.test(rule.selector)
      ? 'remove the bare outline: none so the global ring shows'
      : 'an outline: none outside a :focus rule always defeats the global ring';
    violations.push(`${where}: \`${rule.selector}\` — ${fix}`);
  }
  return violations;
}

describe('no bare outline: none defeats the global gold focus ring', () => {
  it('scans the stylesheets', () => {
    expect(allCss.length).toBeGreaterThan(0);
  });

  for (const file of allCss) {
    const rel = relative(srcDir, file);
    it(`${rel} keeps the global focus ring visible`, () => {
      expect(bareOutlineViolations(file)).toEqual([]);
    });
  }
});
