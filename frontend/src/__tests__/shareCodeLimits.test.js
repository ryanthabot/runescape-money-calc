import { describe, it, expect } from 'vitest';
import {
  MAX_SHARE_CODE_LENGTH,
  checkShareCodeLength,
  checkDecodedMethod,
  buildShareLink
} from '../shareCodeLimits';
// The shared codec is a UMD module: importing it registers self.MethodCodec
// (the same pattern ShareImport.test.js uses).
import '../../../shared/methodCodec.js';

const MethodCodec = typeof self !== 'undefined' ? self.MethodCodec : undefined;

// A hand-built code: encodeMethod caps its fields, so only a code from outside
// the app can carry values past them (same helpers as ShareImport.test.js).
function codeOf(payload) {
  const b64 = btoa(JSON.stringify(payload))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return 'RS3M1.' + b64;
}

function payload(overrides = {}) {
  return { v: 1, n: 'Shared', d: '', k: '', m: 1, t: '', r: [], i: [], o: [], x: 0, h: 0, u: '', ...overrides };
}

// The longest method encodeMethod can write from ordinary text: every capped
// string filled with three-byte UTF-8 characters (CJK), every list full. This
// code is the app's own product — the import limit has to admit it, or a link
// the app writes is refused on another machine's import with "Share code is
// too long". What JSON.stringify escapes is the share link builder's own
// describe below.
function worstCaseMethod() {
  return {
    name: '名'.repeat(200),
    description: 'あ'.repeat(5000),
    skill: '問'.repeat(100),
    intensity: '強'.repeat(50),
    requirements: Array.from({ length: 50 }, () => ({ type: 'currency', label: '要'.repeat(300) })),
    inputs: Array.from({ length: 50 }, () => ({ id: 9007199254740991, n: '物'.repeat(200), q: 1000000 })),
    outputs: Array.from({ length: 50 }, () => ({ id: 9007199254740991, n: '物'.repeat(200), q: 1000000 })),
    base_xp: 87.5,
    iterations_per_hour: 1000000,
    wiki_url: 'https://runescape.wiki/w/' + '頁'.repeat(480)
  };
}

// The code unit JSON.stringify escapes at the most characters: a control
// character (or a lone surrogate) writes \uXXXX — 6 characters, all one byte
// in UTF-8, against the 3 bytes the CJK worst case above spends per unit.
const CTRL = String.fromCharCode(1);
// A lone surrogate: never part of valid text, but a string can carry one
// (a truncated copy, a mangled file read) and it escapes the same way.
const LONE_SURROGATE = String.fromCharCode(0xd800);
// A short-escape control: \n writes 2 characters, under the budget.
const NEWLINE = String.fromCharCode(10);
// A real astral character, written as the two code units JavaScript stores
// it in: it encodes to 4 UTF-8 bytes and JSON.stringify never escapes it.
const GLYPH = String.fromCharCode(0xd83e) + String.fromCharCode(0xddff);

// The longest method encodeMethod can write, with every capped string filled
// with escaped characters instead of three-byte ones — each keeping one real
// leading character, so the stripped text is still a valid method.
function escapedTextMethod(fill) {
  return {
    name: 'M' + fill.repeat(199),
    description: 'D' + fill.repeat(4999),
    skill: 'S' + fill.repeat(99),
    intensity: 'I' + fill.repeat(49),
    requirements: Array.from({ length: 50 }, () => ({ type: 'currency', label: 'R' + fill.repeat(299) })),
    inputs: Array.from({ length: 50 }, () => ({ id: 9007199254740991, n: 'N' + fill.repeat(199), q: 1000000 })),
    outputs: Array.from({ length: 50 }, () => ({ id: 9007199254740991, n: 'O' + fill.repeat(199), q: 1000000 })),
    base_xp: 87.5,
    iterations_per_hour: 1000000,
    wiki_url: 'https://runescape.wiki/w/' + fill.repeat(475)
  };
}

describe('share code length limit', () => {
  it('admits the longest code encodeMethod can write, multi-byte text included', () => {
    const code = MethodCodec.encodeMethod(worstCaseMethod());
    expect(code.length).toBeLessThanOrEqual(MAX_SHARE_CODE_LENGTH);
    expect(() => checkShareCodeLength(code)).not.toThrow();
    const decoded = checkDecodedMethod(MethodCodec.decodeMethod(code));
    expect(decoded.name).toBe('名'.repeat(200));
    expect(decoded.inputs).toHaveLength(50);
  });

  it('still refuses a hostile fragment at the limit itself', () => {
    expect(() => checkShareCodeLength('RS3M1.' + 'A'.repeat(MAX_SHARE_CODE_LENGTH + 1))).toThrow(
      'Share code is too long'
    );
  });
});

describe('share link builder: escaped text', () => {
  // JSON.stringify does not only escape the three-byte characters the
  // measured worst case above assumes: it escapes control characters and
  // lone surrogates as \uXXXX — 6 characters per unit, twice those 3 UTF-8
  // bytes — and encodeMethod caps lengths, not contents (shared/methodCodec.js).
  // The pages build their links with buildShareLink, which strips exactly
  // those characters from the payload first: a method within every cap whose
  // text carries them (pasted formatting, copied-from-a-log descriptions)
  // shares a link the app's own import admits again.

  it('control-character text at every cap builds an importable link, controls stripped, formatting kept', () => {
    const method = escapedTextMethod(CTRL);
    // A newline is an escape the strip keeps: it writes 2 characters, under
    // the 3-byte budget, so a description's line breaks travel with it.
    method.description = 'D' + NEWLINE + CTRL.repeat(4998);
    const url = buildShareLink(method, 'http://127.0.0.1:3003');
    expect(() => checkShareCodeLength(url)).not.toThrow();
    const decoded = MethodCodec.decodeMethod(url);
    expect(decoded.name).toBe('M');
    expect(decoded.description).toBe('D' + NEWLINE);
    expect(decoded.inputs[0].n).toBe('N');
    expect(decoded.wiki_url).toBe('https://runescape.wiki/w/');
  });

  it('a lone surrogate cannot blow the link past the limit, and a real astral character survives it', () => {
    const method = escapedTextMethod(CTRL);
    method.name = LONE_SURROGATE + method.name;
    method.description = GLYPH + method.description;
    const url = buildShareLink(method, 'http://127.0.0.1:3003');
    expect(() => checkShareCodeLength(url)).not.toThrow();
    const decoded = MethodCodec.decodeMethod(url);
    // The broken unit is gone; the real character travelled whole.
    expect(decoded.name).toBe('M');
    expect(decoded.description.slice(0, 2)).toBe(GLYPH);
  });

  it('ordinary text shares exactly as before: for it the builder is the codec', () => {
    const method = worstCaseMethod();
    expect(buildShareLink(method, 'http://127.0.0.1:3003')).toBe(
      MethodCodec.buildShareUrl(method, 'http://127.0.0.1:3003')
    );
  });

  it('refuses with a clear message before a link is shown when one is still past the limit', () => {
    // After the strip nothing within the caps can pass the limit — every
    // remaining unit writes at most 3 bytes, the budget the measurement
    // assumes — so the guard is pinned through the only seam that can reach
    // it: an origin that pushes the built link past what the import admits.
    // It must refuse here, not hand out a link the import will reject.
    const longOrigin = 'http://a'.padEnd(200010, 'a');
    expect(() => buildShareLink(worstCaseMethod(), longOrigin)).toThrow(
      /too large to share as a link/
    );
  });
});

describe('share link builder: compact payload spellings', () => {
  // encodeMethod accepts the compact payload spelling its header documents
  // (n, d, k, t, u, r, i, o — the wire format itself), and the walker's
  // contract comment promises buildShareLink accepts it too. Every field
  // honoured that but requirements: its walk read only the friendly
  // spelling and its key was always overwritten with the walk's result, so
  // a compact r reached the rebuilt link as nothing at all — no error, just
  // a method shared onward without its requirements.
  const compactMethod = () => ({
    n: 'Prayer potion mixing',
    d: 'Mix potions',
    k: 'Herblore',
    m: 1,
    t: 'Medium',
    r: [{ type: 'skill', label: 'Herblore 38' }, { type: 'quest', label: 'Druidic Ritual' }],
    i: [{ id: 99, n: 'Ranarr potion (unf)', q: 1 }],
    o: [{ id: 139, n: 'Prayer potion (3)', q: 1 }],
    x: 87.5,
    h: 2000,
    u: 'https://runescape.wiki/w/Herblore'
  });

  it('a compact r re-encodes whole instead of arriving as nothing', () => {
    const decoded = MethodCodec.decodeMethod(buildShareLink(compactMethod(), 'http://127.0.0.1:3003'));
    expect(decoded.requirements).toEqual([
      { type: 'skill', label: 'Herblore 38' },
      { type: 'quest', label: 'Druidic Ritual' }
    ]);
  });

  it('a compact r whose entries carry name instead of label still lands labelled', () => {
    // The codec's own requirements tolerance is entry.label ?? entry.name
    // (shared/methodCodec.js); the walker's walk tolerates the same, so a
    // compact entry in the codec's other entry spelling keeps its label too.
    const method = compactMethod();
    method.r = [{ type: 'skill', name: 'Herblore 38' }, { type: 'quest', name: 'Druidic Ritual' }];
    const decoded = MethodCodec.decodeMethod(buildShareLink(method, 'http://127.0.0.1:3003'));
    expect(decoded.requirements).toEqual([
      { type: 'skill', label: 'Herblore 38' },
      { type: 'quest', label: 'Druidic Ritual' }
    ]);
  });

  it('an empty compact r shares as no requirements', () => {
    const method = compactMethod();
    method.r = [];
    expect(MethodCodec.decodeMethod(buildShareLink(method, 'http://127.0.0.1:3003')).requirements).toEqual([]);
  });

  it('a compact payload with no requirements key at all shares as none', () => {
    const method = compactMethod();
    delete method.r;
    expect(MethodCodec.decodeMethod(buildShareLink(method, 'http://127.0.0.1:3003')).requirements).toEqual([]);
  });

  it('a friendly requirements list wins over r when a payload carries both', () => {
    // encodeMethod reads method.requirements ?? method.r (shared/methodCodec.js);
    // the walker picks the same one, so both spellings present agree with what
    // the codec would have written from the payload it was handed.
    const method = compactMethod();
    method.requirements = [{ type: 'skill', label: 'Friendly wins' }];
    const decoded = MethodCodec.decodeMethod(buildShareLink(method, 'http://127.0.0.1:3003'));
    expect(decoded.requirements).toEqual([{ type: 'skill', label: 'Friendly wins' }]);
  });

  it('the compact spelling of every other field the walker accepts keeps travelling', () => {
    const decoded = MethodCodec.decodeMethod(buildShareLink(compactMethod(), 'http://127.0.0.1:3003'));
    expect(decoded.name).toBe('Prayer potion mixing');
    expect(decoded.description).toBe('Mix potions');
    expect(decoded.skill).toBe('Herblore');
    expect(decoded.intensity).toBe('Medium');
    expect(decoded.wiki_url).toBe('https://runescape.wiki/w/Herblore');
    expect(decoded.inputs).toEqual([{ id: 99, n: 'Ranarr potion (unf)', q: 1 }]);
    expect(decoded.outputs).toEqual([{ id: 139, n: 'Prayer potion (3)', q: 1 }]);
  });

  it('the friendly spelling the pages share keeps its requirements', () => {
    const method = compactMethod();
    delete method.n;
    delete method.r;
    method.name = 'Prayer potion mixing';
    method.requirements = [{ type: 'skill', label: 'Herblore 38' }];
    const decoded = MethodCodec.decodeMethod(buildShareLink(method, 'http://127.0.0.1:3003'));
    expect(decoded.requirements).toEqual([{ type: 'skill', label: 'Herblore 38' }]);
  });
});

describe('decoded numeric bounds', () => {
  it.each([
    ['iterations_per_hour', { h: 1e12 }, /invalid iterations-per-hour rate/],
    ['iterations_per_hour', { h: -5 }, /invalid iterations-per-hour rate/],
    ['iterations_per_hour', { h: 12.5 }, /invalid iterations-per-hour rate/],
    ['iterations_per_hour', { h: 1000001 }, /invalid iterations-per-hour rate/],
    ['base_xp', { x: -1 }, /invalid base XP/],
    ['base_xp', { x: -0.5 }, /invalid base XP/]
  ])('refuses a hand-edited link with %s past the encode bounds', (_field, patch, message) => {
    const decoded = MethodCodec.decodeMethod(codeOf(payload(patch)));
    expect(() => checkDecodedMethod(decoded)).toThrow(message);
  });

  it('admits the numeric bounds encodeMethod itself writes', () => {
    const decoded = checkDecodedMethod(MethodCodec.decodeMethod(codeOf(payload({ x: 87.5, h: 1000000 }))));
    expect(decoded.base_xp).toBe(87.5);
    expect(decoded.iterations_per_hour).toBe(1000000);
    expect(checkDecodedMethod(MethodCodec.decodeMethod(codeOf(payload({ x: 0, h: 0 }))))).toBeTruthy();
  });

  it('a non-numeric base_xp arrives as 0 — decodeMethod coerces it before the checks see it', () => {
    // x: "abc" never carries past decode: Number("abc") || 0 is 0, the same
    // value encodeMethod writes for it, so there is nothing left to refuse;
    // the numeric checks bound what survives the coercion.
    const decoded = checkDecodedMethod(MethodCodec.decodeMethod(codeOf(payload({ x: 'abc' }))));
    expect(decoded.base_xp).toBe(0);
  });

  it('the published 2.0.0 share link still imports', () => {
    // The upgrade fixture's real link (backend/test/upgrade.test.js pins it
    // verbatim): the bounds must never refuse what the encoder writes.
    const LEGACY_SHARE_LINK =
      'RS3M1.eyJ2IjoxLCJuIjoiUHJheWVyIHBvdGlvbiBtaXhpbmcgKGN1c3RvbSkiLCJkIjoiQ3VzdG9tIHRlc3QgbWV0aG9kIiwiayI6IkhlcmJsb3JlIiwibSI6MSwidCI6Ik1lZGl1bSIsInIiOlt7InR5cGUiOiJza2lsbCIsImxhYmVsIjoiSGVyYmxvcmUgMzgifV0sImkiOlt7ImlkIjo5OSwibiI6IlJhbmFyciBwb3Rpb24gKHVuZmluaXNoZWQpIiwicSI6MX0seyJpZCI6MjMxLCJuIjoiU25hcGUgZ3Jhc3MiLCJxIjoxfV0sIm8iOlt7ImlkIjoxMzksIm4iOiJQcmF5ZXIgcG90aW9uICgzKSIsInEiOjF9XSwieCI6ODcuNSwiaCI6MjAwMCwidSI6Imh0dHBzOi8vcnVuZXNjYXBlLndpa2kvdy9IZXJibG9yZSJ9';
    const decoded = checkDecodedMethod(MethodCodec.decodeMethod(LEGACY_SHARE_LINK));
    expect(decoded.name).toBe('Prayer potion mixing (custom)');
    expect(decoded.base_xp).toBe(87.5);
    expect(decoded.iterations_per_hour).toBe(2000);
  });
});
