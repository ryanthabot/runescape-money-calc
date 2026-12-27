const fs = require('fs');
const path = require('path');

const updateMatcher = require('../src/services/updateMatcher');

// The recorded rendered Update page (the December 14, 2026 bolts rebalance),
// trimmed to the parts the tests assert.
const BOLTS_HTML = fs.readFileSync(path.join(__dirname, 'fixtures', 'update-page-bolts.html'), 'utf8');

describe('updateMatcher.normalizePhrase', () => {
  it.each([
    ['case folds', 'Dragonstone BOLTS', 'dragonstone bolts'],
    ['drops punctuation runs to single spaces', 'Ruby bolts (e) — 5%!', 'ruby bolts e 5'],
    ['drops possessive apostrophes', "Dragonstone's effect", 'dragonstones effect'],
    ['drops curly apostrophes', 'Players’ own bolts', 'players own bolts'],
    ['collapses whitespace', '  opal   bolts  ', 'opal bolts'],
    ['keeps variant digits', 'Prayer potion (3)', 'prayer potion 3'],
    ['answers empty for non-strings', undefined, '']
  ])('%s', (_label, input, expected) => {
    expect(updateMatcher.normalizePhrase(input)).toBe(expected);
  });
});

describe('updateMatcher.mentionedInText', () => {
  const TEXT =
    'Enchanted bolts have been rebalanced. Onyx bolts were in a reasonably good place, ' +
    'and onyx and dragonstone bolts do less than the tooltip advertises. The player ' +
    "gives up 5% of their own life points; Dragonstone's proc happens earlier. " +
    "We saw rightful call outs for bringing back 'old rubies'. The Ruby row keeps its proc, " +
    'and gifts cost RuneCoins.';

  it.each([
    ['finds a whole phrase', 'Dragonstone bolts', true],
    ['finds a phrase across a line the page wrapped differently', 'onyx bolts', true],
    ['case- and punctuation-normalises both sides', "Dragonstone's bolts", false],
    ['tolerates a trailing plural on the name', 'Ruby bolt', false],
    ['tolerates a possessive before the next word', 'dragonstone bolts', true],
    ['matches inside possessive-normalised text', 'Dragonstone', true],
    ['matches a short name at a word boundary', 'Ruby', true],
    ['never matches inside another word (RuneCoins)', 'Coins', false],
    ['never matches an irregular plural (rubies)', 'Ruby bolts', false],
    ['never matches a substring spanning words (agonstone bo)', 'agonstone bo', false],
    ['answers false for empty sides', '', false]
  ])('%s', (_label, name, expected) => {
    expect(updateMatcher.mentionedInText(name, TEXT)).toBe(expected);
  });

  it('tolerates a directly following plural s (singular name, plural text)', () => {
    expect(updateMatcher.mentionedInText('Ruby bolt', 'the ruby bolts were rebalanced')).toBe(true);
    expect(updateMatcher.mentionedInText('Ruby bolt', 'the ruby boltess was here')).toBe(false);
  });

  it('tolerates a directly following es (box/boxes)', () => {
    expect(updateMatcher.mentionedInText('Ring box', 'three ring boxes opened')).toBe(true);
  });
});

describe('updateMatcher.mentionedInNormalizedText', () => {
  const TEXT =
    'Enchanted bolts have been rebalanced. Onyx bolts were in a reasonably good place, ' +
    'and onyx and dragonstone bolts do less than the tooltip advertises.';

  it.each([
    ['Dragonstone bolts', TEXT],
    ["Dragonstone's bolts", TEXT],
    ['Ruby bolt', 'the ruby bolts were rebalanced'],
    ['Ring box', 'three ring boxes opened'],
    ['Coins', 'RuneCoins'],
    ['', TEXT],
    ['Ruby', '']
  ])('matches the normalised wrapper: %s', (name, text) => {
    const phrase = updateMatcher.normalizePhrase(name);
    const hay = updateMatcher.normalizePhrase(text);
    expect(updateMatcher.mentionedInNormalizedText(phrase, hay)).toBe(
      updateMatcher.mentionedInText(name, text)
    );
  });

  it('answers false for non-string inputs', () => {
    expect(updateMatcher.mentionedInNormalizedText(123, 'x')).toBe(false);
    expect(updateMatcher.mentionedInNormalizedText('x', null)).toBe(false);
  });
});

describe('updateMatcher.labelForName', () => {
  it.each([
    ['a long specific name asserts', 'Dragonstone bolts', 'match'],
    ['another long specific name asserts', 'Abyssal whip', 'match'],
    ['a name just below the threshold never asserts', 'Whisper', 'candidate'],
    ['a name just at the threshold asserts', 'Feathers', 'match'],
    ['a short name is a candidate', 'Ruby', 'candidate'],
    ['a short name made of a common word is a candidate', 'Coal', 'candidate'],
    ['a long name of all-common words is a candidate (rune names)', 'Fire rune', 'candidate'],
    ['a long name with one specific word asserts (Bolt racks)', 'Bolt racks', 'match'],
    ['a long name with one specific word asserts (Rune pouch)', 'Rune pouch', 'match'],
    ['an empty name is a candidate', '', 'candidate']
  ])('%s', (_label, name, expected) => {
    expect(updateMatcher.labelForName(name)).toBe(expected);
  });
});

describe('updateMatcher.officialPostSlug', () => {
  it('canonicalises both host spellings of one post to the same slug', () => {
    const rs = 'https://rs.runescape.com/news/19770-enchanted-bolts-rebalance--cosmetic-gifting-';
    const mnews = 'https://secure.runescape.com/m=news/enchanted-bolts-rebalance--cosmetic-gifting-';
    expect(updateMatcher.officialPostSlug(rs)).toBe('enchanted-bolts-rebalance--cosmetic-gifting-');
    expect(updateMatcher.officialPostSlug(mnews)).toBe('enchanted-bolts-rebalance--cosmetic-gifting-');
    expect(updateMatcher.officialPostSlug(rs)).toBe(updateMatcher.officialPostSlug(mnews));
  });

  it('strips the numeric post id only from the rs.runescape.com form', () => {
    // An m=news slug may legitimately begin with digits ("2009-christmas-event");
    // stripping the id there would corrupt it.
    expect(updateMatcher.officialPostSlug('https://secure.runescape.com/m=news/2009-christmas-event')).toBe(
      '2009-christmas-event'
    );
    expect(updateMatcher.officialPostSlug('https://rs.runescape.com/news/1234-2009-christmas-event')).toBe(
      '2009-christmas-event'
    );
  });

  it.each([
    ['trailing slash', 'https://secure.runescape.com/m=news/enchanted-bolts/', 'enchanted-bolts'],
    ['http', 'http://secure.runescape.com/m=news/enchanted-bolts', 'enchanted-bolts'],
    ['query and fragment dropped', 'https://secure.runescape.com/m=news/enchanted-bolts?utm=x#top', 'enchanted-bolts'],
    ['case folded', 'https://secure.runescape.com/m=news/Enchanted-Bolts', 'enchanted-bolts']
  ])('normalises %s', (_label, url, expected) => {
    expect(updateMatcher.officialPostSlug(url)).toBe(expected);
  });

  it.each([
    ['another host', 'https://www.runescape.com/news/enchanted-bolts'],
    ['another path', 'https://secure.runescape.com/m=newslist/enchanted-bolts'],
    ['not a url', 'enchanted-bolts'],
    ['empty', '   '],
    ['non-string', null]
  ])('answers null for %s', (_label, url) => {
    expect(updateMatcher.officialPostSlug(url)).toBeNull();
  });
});

describe('updateMatcher.extractOfficialUrls', () => {
  it('extracts the recorded page’s official post URLs in page order, deduplicated', () => {
    expect(updateMatcher.extractOfficialUrls(BOLTS_HTML)).toEqual([
      'https://rs.runescape.com/news/19770-enchanted-bolts-rebalance--cosmetic-gifting-',
      'https://rs.runescape.com/news/19771-what-happens-at-the-end-of-the-free-membership-trial',
      'https://rs.runescape.com/news/19769-rs-plugins---behind-the-scenes-december'
    ]);
  });

  it('reads single-quoted hrefs and decodes entities', () => {
    const html = `<a href='https://secure.runescape.com/m=news/a-&amp;-b'>x</a><a href="https://secure.runescape.com/m=news/a-&amp;-b">y</a>`;
    expect(updateMatcher.extractOfficialUrls(html)).toEqual(['https://secure.runescape.com/m=news/a-&-b']);
  });

  it('ignores non-official links and answers empty for non-strings', () => {
    const html = '<a href="/w/Ruby">Ruby</a><a href="https://example.com/news/1-x">x</a>';
    expect(updateMatcher.extractOfficialUrls(html)).toEqual([]);
    expect(updateMatcher.extractOfficialUrls(undefined)).toEqual([]);
  });
});

describe('updateMatcher.htmlToText', () => {
  it('strips tags, decodes entities and collapses whitespace', () => {
    const html = '<p>Enchanted bolts &amp; rings</p><table><tr><td>Opal</td></tr></table><!-- note -->';
    expect(updateMatcher.htmlToText(html)).toBe('Enchanted bolts & rings Opal');
  });

  it('keeps the phrases the matcher needs from the recorded page', () => {
    const text = updateMatcher.htmlToText(BOLTS_HTML);
    expect(updateMatcher.mentionedInText('Dragonstone bolts', text)).toBe(true);
    expect(updateMatcher.mentionedInText('Onyx bolts', text)).toBe(true);
    expect(updateMatcher.mentionedInText('Ruby', text)).toBe(true);
    expect(updateMatcher.mentionedInText('Abyssal whip', text)).toBe(false);
    expect(updateMatcher.mentionedInText('Coins', text)).toBe(false);
  });

  it('answers empty for non-strings', () => {
    expect(updateMatcher.htmlToText(null)).toBe('');
  });

  // The regression tests for issue #1015: the lazy comment/script/style
  // regexes and the tag regex rescan the whole remainder per unclosed start,
  // so one Update page holding many `<!--`, `<script` or `<tag ` opens and no
  // closer cost O(starts x length) during the news harvest. The bound is loose
  // (about 100x the linear time) so a slow CI machine cannot fail it.
  function timedMs(fn) {
    const start = process.hrtime.bigint();
    fn();
    return Number(process.hrtime.bigint() - start) / 1e6;
  }

  it('a long run of unclosed comments is stripped in linear time', () => {
    const run = '<!--'.repeat(50000);
    const start = process.hrtime.bigint();
    const text = updateMatcher.htmlToText(run);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    // An unclosed comment matches nothing, so the run survives.
    expect(text.startsWith('<!--')).toBe(true);
    expect(ms).toBeLessThan(1000);
  }, 30000);

  it('a long run of unclosed scripts is stripped in linear time', () => {
    expect(timedMs(() => updateMatcher.htmlToText('<script'.repeat(50000)))).toBeLessThan(1000);
  }, 30000);

  it('a long run of unclosed tags is stripped in linear time', () => {
    expect(timedMs(() => updateMatcher.htmlToText('<tag '.repeat(50000)))).toBeLessThan(1000);
  }, 30000);
});
