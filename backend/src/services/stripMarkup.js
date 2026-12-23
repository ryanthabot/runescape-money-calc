// Linear strippers for the wiki markup around templates: HTML comments, <ref>
// citations and [[links]]. These are the passes seasonalPatterns.js's
// plainText and wiki.js's stripWikitext run beside stripTemplates.js, shared
// here the same way that module is (both callers strip the same wiki text and
// seasonalPatterns.js must not import the upstream client).
//
// The regex chains these replace (`<!--[\s\S]*?-->`, `<ref[^>]*>…</ref>`,
// `\[\[…\]\]`) rescan the whole remainder for every unclosed marker start, so
// one cell holding many `<!--`, `<ref` or `[[` opens and no closer cost
// O(starts x length) inside the harvest loop (#967). Each pass here walks the
// text once: a marker that can no longer close ends the pass, because the
// regex could not match past it either, and the repeated "first X at or after
// p" lookups share one forward scan through a cached finder, so no character
// is revisited.
//
// The output is the regex chains', byte for byte: same pass order, same
// left-to-right first-match-wins scanning, same spans. Pinned against the old
// chains (kept here only as the agreement oracle in
// backend/test/stripMarkup.test.js) by exhaustive and seeded-random
// comparisons over the markers' alphabet.
module.exports = { stripCommentsAndRefs, stripCommentsAndClosedRefs, linksToText };

// First index at or after `from` where `needle` occurs, A-Z folded to a-z —
// for the needles here (`<ref`, `</ref>`) that is the whole of what a regex's
// /i does: JS canonicalisation never folds a non-ASCII character onto an
// ASCII one. Callers only move forward, so the cached last answer turns every
// lookup it still covers into an O(1) check and the underlying scan crosses
// the text once.
function asciiFinder(text, needle) {
  const codes = [];
  for (let i = 0; i < needle.length; i += 1) codes.push(needle.charCodeAt(i));
  let from = 0;
  let at = null;
  return (after) => {
    if (at !== null && (at < 0 ? from <= after : at >= after)) return at;
    at = -1;
    const last = text.length - needle.length;
    for (let i = after; i <= last; i += 1) {
      let matched = true;
      for (let k = 0; k < codes.length; k += 1) {
        let c = text.charCodeAt(i + k);
        if (c >= 65 && c <= 90) c += 32;
        if (c !== codes[k]) {
          matched = false;
          break;
        }
      }
      if (matched) {
        at = i;
        break;
      }
    }
    from = after;
    return at;
  };
}

// First index at or after `from` where the character occurs, cached the same
// way. Callers only move forward.
function charFinder(text, ch) {
  let from = 0;
  let at = null;
  return (after) => {
    if (at !== null && (at < 0 ? from <= after : at >= after)) return at;
    at = text.indexOf(ch, after);
    from = after;
    return at;
  };
}

// First index at or after `from` where `]` or `|` occurs — the character a
// link's target part stops at — cached the same way.
function bracketOrPipeFinder(text) {
  let from = 0;
  let at = null;
  return (after) => {
    if (at !== null && (at < 0 ? from <= after : at >= after)) return at;
    at = -1;
    for (let i = after; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      if (c === 93 || c === 124) {
        // ']' '|'
        at = i;
        break;
      }
    }
    from = after;
    return at;
  };
}

// HTML comments go with their contents, first `-->` closing. A `<!--` left
// unclosed matches nothing — no later start could close either — so the rest
// of the text is kept as it stands.
function stripComments(text) {
  let out = '';
  let at = 0;
  for (;;) {
    const start = text.indexOf('<!--', at);
    if (start < 0) break;
    const end = text.indexOf('-->', start + 4);
    if (end < 0) break;
    out += text.slice(at, start);
    at = end + 3;
  }
  return out + text.slice(at);
}

// Self-closing refs (`<ref name="x" />`) go. A `<ref` whose first `>` has no
// `/` before it is not self-closing and stays in the text; no `<ref` can
// start inside the one just tried (its next three characters are r/e/f), so
// only the scan moves on — the output cursor does not.
function stripSelfClosingRefs(text) {
  let out = '';
  let emitted = 0;
  let scan = 0;
  const gtAfter = charFinder(text, '>');
  const refAfter = asciiFinder(text, '<ref');
  for (;;) {
    const start = refAfter(scan);
    if (start < 0) break;
    const gt = gtAfter(start + 4);
    if (gt < 0) break; // no '>' anywhere after: no attempt can succeed
    if (text.charCodeAt(gt - 1) === 47) {
      // '/'
      out += text.slice(emitted, start);
      emitted = gt + 1;
      scan = gt + 1;
    } else {
      scan = start + 4;
    }
  }
  return out + text.slice(emitted);
}

// Paired refs (`<ref …>contents</ref>`) go with their contents, the first
// `</ref>` closing. A ref left unclosed in this text fails here, and every
// later start would search for a closer from the same point onward — so the
// pass ends; what a stray closer hands back is the cell's own text again.
function stripPairedRefs(text) {
  let out = '';
  let emitted = 0;
  let scan = 0;
  const gtAfter = charFinder(text, '>');
  const closerAfter = asciiFinder(text, '</ref>');
  const refAfter = asciiFinder(text, '<ref');
  for (;;) {
    const start = refAfter(scan);
    if (start < 0) break;
    const gt = gtAfter(start + 4);
    if (gt < 0) break; // nothing opens any more
    const closer = closerAfter(gt + 1);
    if (closer < 0) break; // nothing closes any more
    out += text.slice(emitted, start);
    emitted = closer + 6;
    scan = closer + 6;
  }
  return out + text.slice(emitted);
}

// An unclosed ref runs to the end of the text, its contents with it: the
// first `<ref` that opens at all takes everything from it to the end (the
// regex's `[\s\S]*$`).
function stripUnclosedRefs(text) {
  const start = asciiFinder(text, '<ref')(0);
  if (start < 0) return text;
  if (text.indexOf('>', start + 4) < 0) return text;
  return text.slice(0, start);
}

// A piped link `[[target|label]]` becomes its label, the first `]]` after the
// pipe closing. A `[[` whose target part hits `]` before any `|`, or whose
// label part hits a lone `]`, matches nothing and stays in the text; the
// regex retries at its second bracket (where a nested `[[` may live), so only
// the scan moves on — the output cursor does not.
function stripPipedLinks(text) {
  let out = '';
  let emitted = 0;
  let scan = 0;
  const stopAfter = bracketOrPipeFinder(text);
  const bracketAfter = charFinder(text, ']');
  for (;;) {
    const open = text.indexOf('[[', scan);
    if (open < 0) break;
    const bar = stopAfter(open + 2);
    if (bar < 0 || text.charCodeAt(bar) !== 124) {
      scan = open + 1; // '|' — target closed before any pipe
      continue;
    }
    const close = bracketAfter(bar + 1);
    if (close < 0 || text.charCodeAt(close + 1) !== 93) {
      scan = open + 1; // ']' — label closed without ']]'
      continue;
    }
    out += text.slice(emitted, open) + text.slice(bar + 1, close);
    emitted = close + 2;
    scan = close + 2;
  }
  return out + text.slice(emitted);
}

// A plain link `[[target]]` becomes its target, `]]` closing. A `[[` closed
// by a lone `]` matches nothing and stays; the scan retries at its second
// bracket.
function stripPlainLinks(text) {
  let out = '';
  let emitted = 0;
  let scan = 0;
  const bracketAfter = charFinder(text, ']');
  for (;;) {
    const open = text.indexOf('[[', scan);
    if (open < 0) break;
    const close = bracketAfter(open + 2);
    if (close < 0 || text.charCodeAt(close + 1) !== 93) {
      scan = open + 1; // ']'
      continue;
    }
    out += text.slice(emitted, open) + text.slice(open + 2, close);
    emitted = close + 2;
    scan = close + 2;
  }
  return out + text.slice(emitted);
}

// Wiki links to their display text, so "[[8 December]] [[2026]]" reads as one
// date and "[[8 December|8 Dec]]" still names a month. Piped links go first,
// over the whole text, then plain ones — the two passes the regex chain ran.
function linksToText(text) {
  return stripPlainLinks(stripPipedLinks(String(text)));
}

// Comments and refs dropped with their contents, the seasonal harvest's cell
// semantics: neither is page text, and both can hold dates or links that are
// not the cell's own. A ref left unclosed in the cell (its `</ref>` sits in
// another cell, or nowhere) runs to the end of the cell; what follows a
// stray closer is the cell's own text again.
function stripCommentsAndRefs(text) {
  const stripped = stripPairedRefs(stripSelfClosingRefs(stripComments(String(text))));
  return stripUnclosedRefs(stripped);
}

// Comments and closed refs only — the guide sync's field semantics: a field's
// unclosed ref keeps its contents, because its `</ref>` may sit in a
// neighbouring field of the same page.
function stripCommentsAndClosedRefs(text) {
  return stripPairedRefs(stripSelfClosingRefs(stripComments(String(text))));
}
