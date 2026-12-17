// Pure unit tests for the Electron shell's link policy
// (desktop/link-policy.js). They live here only to reuse this Jest setup;
// they touch no database and no app code.
const { classifyTarget, isAppRoute } = require('../../desktop/link-policy');

const APP = 'http://127.0.0.1:3003/';

describe('classifyTarget', () => {
  it('treats http(s) on the app origin as internal', () => {
    expect(classifyTarget('http://127.0.0.1:3003/', APP)).toBe('internal');
    expect(classifyTarget('http://127.0.0.1:3003/methods', APP)).toBe('internal');
    expect(classifyTarget('http://127.0.0.1:3003/#/methods?x=1', APP)).toBe('internal');
  });

  it('treats http(s) on another host, port or scheme as external', () => {
    expect(classifyTarget('https://runescape.wiki/wiki/Yew_longbow', APP)).toBe('external');
    expect(classifyTarget('https://runescape.wiki/', 'https://runescape.wiki')).toBe('internal');
    expect(classifyTarget('http://127.0.0.1:3004/', APP)).toBe('external');
    expect(classifyTarget('https://127.0.0.1:3003/', APP)).toBe('external');
    expect(classifyTarget('http://localhost:3003/', APP)).toBe('external');
  });

  it('blocks file, javascript, custom schemes and malformed URLs', () => {
    for (const url of [
      'file:///C:/Windows/win.ini',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'mailto:someone@example.com',
      'ms-settings:home',
      'shell:Downloads',
      '//runescape.wiki/wiki/Main_Page',
      '/methods',
      'wiki/Main_Page',
      'not a url',
      'https://[not-a-host',
      ''
    ]) {
      expect(classifyTarget(url, APP)).toBe('blocked');
    }
  });

  it('blocks non-string input and URLs carrying credentials', () => {
    expect(classifyTarget(undefined, APP)).toBe('blocked');
    expect(classifyTarget(null, APP)).toBe('blocked');
    expect(classifyTarget({}, APP)).toBe('blocked');
    expect(classifyTarget('http://user:pass@127.0.0.1:3003/', APP)).toBe('blocked');
  });

  it('blocks everything when the app origin itself is unusable', () => {
    expect(classifyTarget('https://runescape.wiki/', undefined)).toBe('blocked');
    expect(classifyTarget('https://runescape.wiki/', 'file:///app/index.html')).toBe('blocked');
  });
});

describe('isAppRoute', () => {
  it('accepts the app page and client-side routes under it', () => {
    expect(isAppRoute('http://127.0.0.1:3003/', APP)).toBe(true);
    expect(isAppRoute('http://127.0.0.1:3003/methods', APP)).toBe(true);
    expect(isAppRoute('http://127.0.0.1:3003/item/54', APP)).toBe(true);
    expect(isAppRoute('http://127.0.0.1:5173/', 'http://127.0.0.1:5173')).toBe(true);
    expect(isAppRoute('http://127.0.0.1:5173/calc', 'http://127.0.0.1:5173/calc/')).toBe(true);
  });

  it('rejects external and blocked targets', () => {
    expect(isAppRoute('https://runescape.wiki/wiki/Main_Page', APP)).toBe(false);
    expect(isAppRoute('file:///C:/Windows/win.ini', APP)).toBe(false);
    expect(isAppRoute('javascript:alert(1)', APP)).toBe(false);
  });

  it('rejects same-origin URLs that are not the app page', () => {
    expect(isAppRoute('http://127.0.0.1:3003/api/methods', APP)).toBe(false);
    expect(isAppRoute('http://127.0.0.1:3003/methods?sort=profit', APP)).toBe(false);
    expect(isAppRoute('http://127.0.0.1:3003/calc', 'http://127.0.0.1:5173/calc/')).toBe(false);
  });
});
