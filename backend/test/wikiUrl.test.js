// Pure unit tests for the shared wiki URL guard
// (shared/wikiUrl.js). They live here only to reuse this Jest setup;
// they touch no database and no app code.
const { isWikiPageUrl } = require('../../shared/wikiUrl');

describe('isWikiPageUrl', () => {
  it('accepts http and https on runescape.wiki with or without www', () => {
    expect(isWikiPageUrl('https://runescape.wiki/w/Fletching')).toBe(true);
    expect(isWikiPageUrl('http://www.runescape.wiki/w/Fletching')).toBe(true);
    expect(isWikiPageUrl('https://www.runescape.wiki/w/Fletching')).toBe(true);
    expect(isWikiPageUrl('http://runescape.wiki/w/Fletching')).toBe(true);
  });

  it('rejects everything else', () => {
    for (const value of [
      'file:///C:/Windows/win.ini',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'https://example.com/x',
      '//runescape.wiki/w/X',
      'runescape.wiki/w/X',
      'https://runescape.wiki.evil.example/w/X',
      'https://[redacted]@runescape.wiki/w/X',
      'https://runescape.wiki:8080/w/X',
      'http://user:pass@runescape.wiki/w/X',
      '',
      null,
      undefined,
      42,
      'not a url'
    ]) {
      expect(isWikiPageUrl(value)).toBe(false);
    }
  });
});