// stripMarkup.js holds the linear comment/ref/link passes that replaced the
// regex chains of seasonalPatterns.js and wiki.js's stripWikitext (#967).
//
// The change is a change of mechanism, not of output, so the old chains are
// kept here as the agreement oracle: every case below — realistic cells,
// exhaustive short token sequences over the markers' alphabet, and seeded
// randoms — must come out byte-identical through both. The timing tests pin
// the mechanism: the old chains rescan the remainder per unclosed marker
// start (O(starts x length)); the new passes walk the text once.
const {
  stripComments,
  stripCommentsAndRefs,
  stripCommentsAndClosedRefs,
  linksToText,
  firstLinkTarget,
  stripExternalLinks,
  stripHtmlTags,
  stripAngleTags,
  stripElement
} = require('../src/services/stripMarkup');

// The regex chains #967 replaced, verbatim — the oracle only, never imported
// by the implementation.
function referenceStripCommentsAndRefs(text) {
  return String(text)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref[^>]*>[\s\S]*$/gi, '');
}

function referenceStripCommentsAndClosedRefs(text) {
  return String(text)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
}

function referenceLinksToText(text) {
  return String(text)
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2')
    .replace(/\[\[([^\]]*)\]\]/g, '$1');
}

describe('stripCommentsAndRefs', () => {
  test('comments and closed refs go with their contents', () => {
    expect(stripCommentsAndRefs('a<!--x-->b<ref name="y">c</ref>d')).toBe('abd');
    expect(stripCommentsAndRefs('a<ref name="y" />b')).toBe('ab');
  });

  test('an unclosed ref runs to the end of the text', () => {
    expect(stripCommentsAndRefs('keep <ref a>hidden')).toBe('keep ');
  });

  test('what follows a stray closer is the text again', () => {
    expect(stripCommentsAndRefs('<ref a>lost</ref>kept')).toBe('kept');
    expect(stripCommentsAndRefs('x</ref>y')).toBe('x</ref>y');
  });

  test('an unclosed comment matches nothing', () => {
    expect(stripCommentsAndRefs('a<!--b')).toBe('a<!--b');
  });

  test('a ref opened before a closed pair is swallowed by the pair', () => {
    expect(stripCommentsAndRefs('x<ref a>swallowed <ref b>pair</ref> tail')).toBe('x tail');
  });
});

describe('stripCommentsAndClosedRefs', () => {
  test('a closed ref goes with its contents', () => {
    expect(stripCommentsAndClosedRefs('a<ref>cite</ref>b')).toBe('ab');
  });

  test('an unclosed ref keeps its contents (the closer may sit in the neighbouring field)', () => {
    expect(stripCommentsAndClosedRefs('a<ref>kept')).toBe('a<ref>kept');
  });

  test('an unclosed comment matches nothing', () => {
    expect(stripCommentsAndClosedRefs('a<!--b')).toBe('a<!--b');
  });
});

describe('linksToText', () => {
  test('a piped link shows its label, a plain link its target', () => {
    expect(linksToText('[[8 December|8 Dec]] [[2026]]')).toBe('8 Dec 2026');
    expect(linksToText('[[8 December]] [[2026]]')).toBe('8 December 2026');
  });

  test('an unclosed [[ matches nothing', () => {
    expect(linksToText('a[[b')).toBe('a[[b');
  });

  test('a lone ] does not close a link', () => {
    expect(linksToText('[[a]b')).toBe('[[a]b');
  });

  test('a [[[ opens where the regex sees it', () => {
    expect(linksToText('[[[a|b]]')).toBe('b');
  });
});

describe('agreement with the regex chains', () => {
  const REALISTIC = [
    '',
    '[[8 December]] [[2026]]',
    '[[8 December|8 Dec]] [[2026]]',
    'a<ref name="x">[[Some source]]</ref>b',
    '<ref name="x" /> between dates',
    'Before <!-- hidden: 9 December 2026 --> after',
    '<!-- unclosed <!-- nested --> closed tail',
    'Unknown <ref>no closer in this cell',
    'kept</ref> after a stray closer',
    '<ref a>swallowed <ref b>pair</ref> tail',
    '<ref/>a<ref/>b',
    '<REF NAME="x">upper case</REF>',
    '<ref>unclosed</ref',
    '[[File:example.jpg|thumb|caption]]',
    'a[[b|c]]d]]e[[f',
    '[[[[a|b]]',
    '[[a[b|c]]',
    '<!-- a -->b<ref>c<ref>d</ref>e',
    '{{font|color=red|[[5 May]]}}'
  ];

  test('realistic cells strip to the same text the chains produced', () => {
    for (const cell of REALISTIC) {
      expect(stripCommentsAndRefs(cell)).toBe(referenceStripCommentsAndRefs(cell));
      expect(stripCommentsAndClosedRefs(cell)).toBe(referenceStripCommentsAndClosedRefs(cell));
      expect(linksToText(cell)).toBe(referenceLinksToText(cell));
    }
  });

  const REF_TOKENS = ['<!--', '-->', '<ref>', '<ref a>', '<ref/>', '</ref>', 'a'];
  const LINK_TOKENS = ['[[', ']]', '|', '[', ']', 'a'];

  // Deterministic LCG (mulberry32): the same strings every run, so a failure
  // reproduces.
  function mulberry32(seed) {
    let a = seed;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomStrings(tokens, count, seed) {
    const next = mulberry32(seed);
    const strings = [];
    for (let i = 0; i < count; i += 1) {
      const length = 8 + Math.floor(next() * 17); // 8..24 tokens
      let s = '';
      for (let k = 0; k < length; k += 1) s += tokens[Math.floor(next() * tokens.length)];
      strings.push(s);
    }
    return strings;
  }

  function checkAgreement(strings) {
    const mismatches = [];
    for (const s of strings) {
      const wantRefs = referenceStripCommentsAndRefs(s);
      const wantClosed = referenceStripCommentsAndClosedRefs(s);
      const wantLinks = referenceLinksToText(s);
      const gotRefs = stripCommentsAndRefs(s);
      const gotClosed = stripCommentsAndClosedRefs(s);
      const gotLinks = linksToText(s);
      if (gotRefs !== wantRefs || gotClosed !== wantClosed || gotLinks !== wantLinks) {
        if (mismatches.length < 5) {
          mismatches.push(
            `input ${JSON.stringify(s)}\n` +
              `  stripCommentsAndRefs: ${JSON.stringify(gotRefs)} (chain: ${JSON.stringify(wantRefs)})\n` +
              `  stripCommentsAndClosedRefs: ${JSON.stringify(gotClosed)} (chain: ${JSON.stringify(wantClosed)})\n` +
              `  linksToText: ${JSON.stringify(gotLinks)} (chain: ${JSON.stringify(wantLinks)})`
          );
        }
      }
    }
    expect(mismatches).toEqual([]);
  }

  test('every comment/ref token sequence up to 6 tokens agrees', () => {
    const all = [''];
    let frontier = [''];
    for (let depth = 1; depth <= 6; depth += 1) {
      const next = [];
      for (const base of frontier) {
        for (const token of REF_TOKENS) next.push(base + token);
      }
      frontier = next;
      all.push(...frontier);
    }
    checkAgreement(all);
  });

  test('every link token sequence up to 6 tokens agrees', () => {
    const all = [''];
    let frontier = [''];
    for (let depth = 1; depth <= 6; depth += 1) {
      const next = [];
      for (const base of frontier) {
        for (const token of LINK_TOKENS) next.push(base + token);
      }
      frontier = next;
      all.push(...frontier);
    }
    checkAgreement(all);
  });

  test('seeded random long sequences agree', () => {
    checkAgreement(randomStrings(REF_TOKENS, 2000, 0x967));
    checkAgreement(randomStrings(LINK_TOKENS, 2000, 0x968));
  });

  // The #1015 passes, pinned the same way against their own regexes.
  function expectSame(strings, checks) {
    const mismatches = [];
    for (const s of strings) {
      for (const [label, got, want] of checks(s)) {
        if (got !== want && mismatches.length < 5) {
          mismatches.push(
            `input ${JSON.stringify(s)}\n  ${label}: ${JSON.stringify(got)} (regex: ${JSON.stringify(want)})`
          );
        }
      }
    }
    expect(mismatches).toEqual([]);
  }

  function exhaustive(tokens, depth) {
    const all = [''];
    let frontier = [''];
    for (let d = 1; d <= depth; d += 1) {
      const next = [];
      for (const base of frontier) for (const token of tokens) next.push(base + token);
      frontier = next;
      all.push(...frontier);
    }
    return all;
  }

  function referenceFirstLinkTarget(text) {
    const re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      const target = match[1].trim();
      if (target) return target;
    }
    return null;
  }

  test('comment sequences agree, with and without the space replacement', () => {
    const strings = exhaustive(['<!--', '-->', 'a', '<', '!', '-'], 5);
    expectSame(strings, (s) => [
      ['stripComments', stripComments(s), s.replace(/<!--[\s\S]*?-->/g, '')],
      ['stripComments space', stripComments(s, ' '), s.replace(/<!--[\s\S]*?-->/g, ' ')]
    ]);
  });

  test('external-link sequences agree', () => {
    const strings = exhaustive(['[http://', '[https://', '[', ']', ' ', 'a', ':'], 4);
    expectSame(strings, (s) => [
      ['stripExternalLinks', stripExternalLinks(s), s.replace(/\[https?:\/\/\S+\s+([^\]]+)\]/g, '$1')]
    ]);
  });

  test('html-tag sequences agree, with and without the space replacement', () => {
    const strings = exhaustive(['<', '>', '/', 'a', 'A', ' ', '!'], 5);
    expectSame(strings, (s) => [
      ['stripHtmlTags', stripHtmlTags(s), s.replace(/<\/?[a-z][^>]*>/gi, '')],
      ['stripHtmlTags space', stripHtmlTags(s, ' '), s.replace(/<\/?[a-z][^>]*>/gi, ' ')]
    ]);
  });

  test('bare angle spans agree', () => {
    const strings = exhaustive(['<', '>', 'a', ' ', '/'], 6);
    expectSame(strings, (s) => [
      ['stripAngleTags space', stripAngleTags(s, ' '), s.replace(/<[^>]+>/g, ' ')]
    ]);
  });

  test('element sequences agree', () => {
    const strings = exhaustive(['<script', '</script>', '<SCRIPT', '</SCRIPT>', '>', 'a', '<'], 4);
    expectSame(strings, (s) => [
      ['stripElement script', stripElement(s, 'script'), s.replace(/<script[\s\S]*?<\/script>/gi, ' ')],
      ['stripElement style', stripElement(s, 'style'), s.replace(/<style[\s\S]*?<\/style>/gi, ' ')]
    ]);
  });

  test('link-target sequences agree', () => {
    expectSame(exhaustive(['[[', ']]', ']', '|', '#', '[', 'a'], 6), (s) => [
      ['firstLinkTarget', firstLinkTarget(s), referenceFirstLinkTarget(s)]
    ]);
    expectSame(randomStrings(['[[', ']]', ']', '|', '#', '[', 'a', 'b#'], 2000, 0x1015), (s) => [
      ['firstLinkTarget', firstLinkTarget(s), referenceFirstLinkTarget(s)]
    ]);
  });

  test('a link-target filter skips a whole rejected match, never retries inside it', () => {
    expect(firstLinkTarget('[[x]] [[y]]', (target) => target !== 'x')).toBe('y');
    expect(firstLinkTarget('[[a[[b]]', () => false)).toBeNull();
  });
});

// The mechanism, pinned directly: the old chains took seconds on these
// (see seasonalPatterns.test.js and wikiStripWikitext.test.js for the
// caller-level regression tests); the passes here answer in milliseconds.
describe('linear time', () => {
  function timedMs(fn) {
    const start = process.hrtime.bigint();
    fn();
    return Number(process.hrtime.bigint() - start) / 1e6;
  }

  test('stripCommentsAndRefs walks unclosed runs once', () => {
    const cell = '<!--'.repeat(20000) + '<ref a>'.repeat(20000) + '[[x'.repeat(20000);
    expect(timedMs(() => stripCommentsAndRefs(cell))).toBeLessThan(1000);
  }, 30000);

  test('stripCommentsAndClosedRefs walks unclosed runs once', () => {
    const field = '<!--'.repeat(20000) + '<ref>a>'.repeat(20000);
    expect(timedMs(() => stripCommentsAndClosedRefs(field))).toBeLessThan(1000);
  }, 30000);

  test('linksToText walks unclosed links once', () => {
    const cell = '[[x'.repeat(50000) + '[https://example.com no closer';
    expect(timedMs(() => linksToText(cell))).toBeLessThan(1000);
  }, 30000);
});
