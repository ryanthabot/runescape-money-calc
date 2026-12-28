// Unit tests for the offline wiki link checker (e2e/link-check.js). Pure
// functions: no database, no browser, no app code. The same checker runs over
// every view in e2e/link-check.spec.js; this pins its rules.
const { expectedHref, checkWikiLink } = require('../../e2e/link-check');
const { pageUrl } = require('../src/services/wiki');

const KNOWN = new Set([
  'Abyssal whip',
  'Money making guide/Crafting air runes (free-to-play)',
  "O'Brien's axe",
  'RuneScape:Grand Exchange Market Watch'
]);
const EXTERNAL = { target: '_blank', rel: 'noopener noreferrer' };

function check(href, attributes = EXTERNAL, knownTitles = KNOWN) {
  return checkWikiLink(href, attributes, knownTitles);
}

describe('expectedHref', () => {
  it.each([
    'Abyssal whip',
    'Crafting air runes (free-to-play)',
    "O'Brien's axe",
    "Swordfish & tuna",
    'RuneScape:Grand Exchange Market Watch',
    'Money making guide/Smelting steel bars',
    'Portent of restoration VIII',
    '50% off',
    'Café page'
  ])('is the same address pageUrl builds for %s', (title) => {
    expect(expectedHref(title)).toBe(pageUrl(title));
  });
});

describe('checkWikiLink', () => {
  it('passes a canonical link to a known title', () => {
    expect(check(expectedHref('Abyssal whip'))).toEqual({ ok: true, title: 'Abyssal whip' });
  });

  it('passes a title with slashes, parens and a namespace colon', () => {
    expect(check(expectedHref('Money making guide/Crafting air runes (free-to-play)'))).toEqual({
      ok: true,
      title: 'Money making guide/Crafting air runes (free-to-play)'
    });
    expect(check(expectedHref("O'Brien's axe"))).toEqual({ ok: true, title: "O'Brien's axe" });
    expect(check(expectedHref('RuneScape:Grand Exchange Market Watch'))).toEqual({
      ok: true,
      title: 'RuneScape:Grand Exchange Market Watch'
    });
  });

  it('rejects anything that is not a runescape.wiki page address', () => {
    for (const href of [
      'http://runescape.wiki/w/Abyssal%20whip',
      'https://example.com/w/Abyssal%20whip',
      'https://runescape.wiki/wiki/Abyssal_whip',
      'https://runescape.wiki/',
      '',
      'not a url'
    ]) {
      expect({ href, result: check(href) }).toEqual({
        href,
        result: { ok: false, reason: 'not-wiki-page-address' }
      });
    }
  });

  it('rejects a raw space', () => {
    expect(check('https://runescape.wiki/w/Abyssal whip')).toEqual({
      ok: false,
      reason: 'malformed'
    });
  });

  it('rejects double encoding', () => {
    expect(check('https://runescape.wiki/w/Abyssal%2520whip')).toEqual({
      ok: false,
      reason: 'malformed'
    });
  });

  it('rejects a trailing slash', () => {
    expect(check('https://runescape.wiki/w/Abyssal%20whip/')).toEqual({
      ok: false,
      reason: 'malformed'
    });
  });

  it('rejects a fragment', () => {
    expect(check('https://runescape.wiki/w/Abyssal%20whip#History')).toEqual({
      ok: false,
      reason: 'malformed'
    });
  });

  it('rejects a raw non-ASCII character', () => {
    expect(check('https://runescape.wiki/w/Abyssal%20whipé')).toEqual({
      ok: false,
      reason: 'malformed'
    });
  });

  // encodeURIComponent (and so pageUrl) leaves ( ) ' unencoded: a raw
  // parenthesis or apostrophe is the canonical form. Over-encoding it is not.
  it('keeps raw parens canonical but rejects an over-encoded one', () => {
    expect(check(expectedHref('Money making guide/Crafting air runes (free-to-play)')).ok).toBe(
      true
    );
    expect(check('https://runescape.wiki/w/Abyssal%20whip%20%28b%29')).toEqual({
      ok: false,
      reason: 'malformed'
    });
  });

  it('rejects a broken percent escape', () => {
    expect(check('https://runescape.wiki/w/Abyssal%20whip%E0%A4%A')).toEqual({
      ok: false,
      reason: 'malformed'
    });
  });

  it('rejects a title that is neither an item nor a recorded page, naming the fixture', () => {
    expect(check(expectedHref('Unrecorded page'))).toEqual({
      ok: false,
      reason: 'unknown-title',
      detail:
        '"Unrecorded page" is neither an item of the recorded catalogue mapping nor a title ' +
        'recorded in e2e/fixtures/wiki-titles.json; verify it through the wiki API ' +
        '(action=query&titles=<title>&redirects=1) and record it there, or fix the link.'
    });
  });

  it('rejects a file-redirect address that is not a recorded page, naming the fixture', () => {
    const result = check('https://runescape.wiki/w/Special:FilePath/Rune_sword.png');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('unknown-title');
    expect(result.detail).toContain('e2e/fixtures/wiki-titles.json');
  });

  it('rejects a link that would open inside the app', () => {
    const href = expectedHref('Abyssal whip');
    for (const attributes of [
      { rel: 'noopener noreferrer' }, // target missing
      { target: '_self', rel: 'noopener noreferrer' },
      { target: '_blank', rel: 'noopener' },
      { target: '_blank', rel: 'noreferrer' },
      { target: '_blank' }
    ]) {
      expect({ attributes, result: check(href, attributes) }).toEqual({
        attributes,
        result: { ok: false, reason: 'opens-in-app' }
      });
    }
  });
});
