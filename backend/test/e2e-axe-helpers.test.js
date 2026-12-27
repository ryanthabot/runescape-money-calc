// Issue #1191: the e2e specs kept re-declaring three helpers per file — the
// setPreference init-script writer, the animation settle and the axe scan —
// each copy drifting a little (document vs region scope, blocking-only vs the
// full violation list), and the panels spec's loaded live-prices state was the
// one state of its three that never got scanned. This suite pins the
// deduplication: the helpers live only in e2e/axe.js, every spec that uses one
// imports it there instead of defining or injecting its own, and the loaded
// state scans like its siblings. It reads files only — no linter, no app, no
// browser, none of the root's dependencies (which CI's backend job does not
// install); each failure's received value names the file it is about.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const e2eDir = path.join(root, 'e2e');
// Line endings differ between checkouts; normalise them before matching.
const readText = (name) => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');

const specFiles = fs.readdirSync(e2eDir).filter((name) => name.endsWith('.spec.js'));

// A local definition of any of the trio, under any of the names the drift
// produced (scan, scanPage, scanDocument, scanStrip, scanPalette).
const DEFINITIONS = [
  { helper: 'setPreference', pattern: /\bfunction\s+setPreference\s*\(/ },
  { helper: 'settle', pattern: /\bfunction\s+settle\s*\(/ },
  { helper: 'scan', pattern: /\bfunction\s+scan\w*\s*\(/ }
];

const definedHelpers = (source) =>
  DEFINITIONS.filter(({ pattern }) => pattern.test(source)).map(({ helper }) => helper);

describe('the shared e2e axe helpers (#1191)', () => {
  test('e2e/axe.js defines the trio and exports it', () => {
    const source = readText('e2e/axe.js');
    expect({
      defined: definedHelpers(source),
      exports: /module\.exports = \{ setPreference, settle, scan \}/.test(source)
    }).toEqual({ defined: ['setPreference', 'settle', 'scan'], exports: true });
  });

  test.each(specFiles)('%s defines none of the trio itself', (name) => {
    expect({ file: name, defined: definedHelpers(readText(`e2e/${name}`)) }).toEqual({
      file: name,
      defined: []
    });
  });

  test.each(specFiles)('%s injects axe-core nowhere but through the shared scan', (name) => {
    expect({ file: name, injects: readText(`e2e/${name}`).includes('addScriptTag') }).toEqual({
      file: name,
      injects: false
    });
  });

  test('every spec that scans, settles or sets a preference imports e2e/axe.js', () => {
    const unimported = specFiles.filter((name) => {
      const source = readText(`e2e/${name}`);
      const uses = /\b(?:setPreference|settle|scan\w*)\s*\(/.test(source);
      return uses && !source.includes("require('./axe')");
    });
    expect({ unimported }).toEqual({ unimported: [] });
  });

  test("the panels spec's loaded live-prices state settles and scans like its siblings", () => {
    const source = readText('e2e/item-live-prices-panels.spec.js');
    const loaded = source.indexOf("test('panels: the loaded path fills the live-prices row'");
    const tail = loaded === -1 ? '' : source.slice(loaded);
    expect({
      testFound: loaded !== -1,
      settles: /\bsettle\s*\(/.test(tail),
      scans: /\bscan\s*\(/.test(tail)
    }).toEqual({ testFound: true, settles: true, scans: true });
  });
});
