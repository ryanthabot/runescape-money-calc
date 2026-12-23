// Linear strippers for the wiki markup around templates: HTML comments, <ref>
// citations, [[links]], external links and HTML tags. These are the passes
// seasonalPatterns.js's plainText, wiki.js's stripWikitext and
// updateMatcher.js's htmlToText run beside stripTemplates.js, shared here the
// same way that module is (the callers strip the same wiki text and
// seasonalPatterns.js must not import the upstream client).
//
// The regex chains these replace (`<!--[\s\S]*?-->`, `<ref[^>]*>…</ref>`,
// `\[\[…\]\]`, `\[https?:\/\/\S+\s+[^\]]+\]`, `<\/?[a-z][^>]*>`) rescan the
// whole remainder for every unclosed marker start, so one cell holding many
// opens and no closer cost O(starts x length) inside the harvest loops
// (#967, #1015). Each pass here walks the text once: a marker that can no
// longer close ends the pass, because the regex could not match past it
// either, and the repeated "first X at or after p" lookups share one forward
// scan through a cached finder, so no character is revisited.
//
// The output is the regex chains', byte for byte: same pass order, same
// left-to-right first-match-wins scanning, same spans. Pinned against the old
// chains (kept in backend/test/stripMarkup.test.js only as the agreement
// oracle) by exhaustive and seeded-random comparisons over the markers'
// alphabet.
module.exports = {
  stripComments,
  stripCommentsAndRefs,
  stripCommentsAndClosedRefs,
  linksToText,
  firstLinkTarget,
  stripExternalLinks,
  stripHtmlTags,
  stripAngleTags,
  stripElement
};

// First index at or after `from` where any character of `chars` occurs,
// cached: callers only move forward, so a lookup the cache still covers is
// O(1) and the underlying scan crosses the text once.
function firstOfFinder(text, chars) {
  let from = 0;
  let at = null;
  return (after) => {
    if (at !== null && (at < 0 ? from <= after : at >= after)) return at;
    at = -1;
    for (let i = after; i < text.length; i += 1) {
      if (chars.includes(text[i])) {
        at = i;
        break;
      }
    }
    from = after;
    return at;
  };
}

// First index at or after `from` where `needle` occurs, A-Z folded to a-z —
// for the needles here (`<ref`, `</ref>`, `<script`) that is the whole of what
// a regex's /i does: JS canonicalisation never folds a non-ASCII character
// onto an ASCII one. Callers only move forward, so the cached last answer
// turns every lookup it still covers into an O(1) check and the underlying
// scan crosses the text once.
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

// The whitespace set of a JS regex's \s, asked one code unit at a time (every
// whitespace character is BMP, so a unit is a whole character).
const WHITESPACE = /\s/;

// First index at or after `from` holding a \s character, cached like the
// others.
function whitespaceFinder(text) {
  let from = 0;
  let at = null;
  return (after) => {
    if (at !== null && (at < 0 ? from <= after : at >= after)) return at;
    at = -1;
    for (let i = after; i < text.length; i += 1) {
      if (WHITESPACE.test(text[i])) {
        at = i;
        break;
      }
    }
    from = after;
    return at;
  };
}

// First index at or after `from` that is not a \s character (the end of a
// whitespace run), cached like the others. -1 when the run reaches the end.
function nonWhitespaceFinder(text) {
  let from = 0;
  let at = null;
  return (after) => {
    if (at !== null && (at < 0 ? from <= after : at >= after)) return at;
    at = -1;
    for (let i = after; i < text.length; i += 1) {
      if (!WHITESPACE.test(text[i])) {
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
// of the text is kept as it stands. `replacement` is what each removed comment
// becomes: '' where comments are dropped, ' ' where the regex chain put a
// space (htmlToText).
function stripComments(text, replacement = '') {
  let out = '';
  let at = 0;
  for (;;) {
    const start = text.indexOf('<!--', at);
    if (start < 0) break;
    const end = text.indexOf('-->', start + 4);
    if (end < 0) break;
    out += text.slice(at, start) + replacement;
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
  const gtAfter = firstOfFinder(text, '>');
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
  const gtAfter = firstOfFinder(text, '>');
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
  const stopAfter = firstOfFinder(text, ']|');
  const bracketAfter = firstOfFinder(text, ']');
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
  const bracketAfter = firstOfFinder(text, ']');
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

// The target part of the first [[wiki link]] the regex scanner would report,
// for /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g: `target` of
// `[[target]]`, `[[target#fragment]]` or `[[target|label]]`, trimmed, skipping
// empty targets and any `accept` rejects. Null when no link matches.
//
// Linear: one forward finder per terminator set. A start whose target
// terminates at `t` shares everything after `t` with every later start before
// `t` (the target class admits '[' itself, so those starts scan to the same
// `t`), so when the attempt fails the scan jumps to `t` instead of retrying
// each of them; a target that can no longer be found ends the pass.
function firstLinkTarget(text, accept = () => true) {
  const source = String(text);
  const stopAfter = firstOfFinder(source, ']|#');
  const partAfter = firstOfFinder(source, ']|');
  const closeAfter = firstOfFinder(source, ']');
  let scan = 0;
  for (;;) {
    const open = source.indexOf('[[', scan);
    if (open < 0) return null;
    const target = stopAfter(open + 2);
    if (target < 0) return null;
    if (target === open + 2) {
      // The target part is `+`: an empty one matches nothing.
      scan = open + 1;
      continue;
    }
    let close = -1;
    if (source[target] === ']') {
      if (source[target + 1] === ']') close = target;
    } else if (source[target] === '#') {
      const fragment = partAfter(target + 1);
      if (fragment < 0) return null;
      if (source[fragment] === ']') {
        if (source[fragment + 1] === ']') close = fragment;
      } else {
        const label = closeAfter(fragment + 1);
        if (label < 0) return null;
        if (source[label + 1] === ']') close = label;
      }
    } else {
      // '|'
      const label = closeAfter(target + 1);
      if (label < 0) return null;
      if (source[label + 1] === ']') close = label;
    }
    if (close < 0) {
      scan = target;
      continue;
    }
    const candidate = source.slice(open + 2, target).trim();
    scan = close + 2;
    if (!candidate) continue;
    if (accept(candidate)) return candidate;
  }
}

// External links to their label, the regex chain's pass:
// /\[https?:\/\/\S+\s+([^\]]+)\]/g. Linear: the scheme start, the first
// whitespace after it and the first ']' are found by shared forward finders,
// so an unclosed '[http://a ' run is crossed once instead of rescanned from
// every start. The label is the regex's own: \s+ takes the whitespace run
// whole when a character follows it before the ']', and backs off one
// whitespace when the ']' sits right after the run.
function stripExternalLinks(text) {
  const source = String(text);
  let out = '';
  let emitted = 0;
  let scan = 0;
  const spaceAfter = whitespaceFinder(source);
  const runEndAfter = nonWhitespaceFinder(source);
  const closeAfter = firstOfFinder(source, ']');
  for (;;) {
    const open = source.indexOf('[', scan);
    if (open < 0) break;
    const scheme = source.startsWith('[https://', open)
      ? 9
      : source.startsWith('[http://', open)
        ? 8
        : 0;
    if (!scheme) {
      scan = open + 1;
      continue;
    }
    const body = open + scheme;
    if (body >= source.length || WHITESPACE.test(source[body])) {
      scan = open + 1;
      continue;
    }
    const space = spaceAfter(body);
    if (space < 0) break; // no whitespace after any start any more
    const runEnd = runEndAfter(space);
    const close = closeAfter(space + 1);
    if (close < 0) break; // no ']' after any start any more
    let captureStart = -1;
    if (runEnd < 0) {
      // The whitespace run reaches the end of the text: close would be -1.
    } else if (close > runEnd) {
      captureStart = runEnd; // \s+ takes the run, the label starts after it
    } else if (close === runEnd && runEnd - space >= 2) {
      captureStart = close - 1; // \s+ backs off one whitespace for the label
    }
    if (captureStart < 0) {
      scan = open + 1;
      continue;
    }
    out += source.slice(emitted, open) + source.slice(captureStart, close);
    emitted = close + 1;
    scan = close + 1;
  }
  return out + source.slice(emitted);
}

// The `<tag>` and `</tag>` markup of an HTML field, the regex chain's pass:
// /<\/?[a-z][^>]*>/gi. Linear: from '<', an optional '/', an ASCII letter,
// then to the first '>'; a '<' with no '>' after it ends the pass, because no
// later start can find one either, and the '>' lookup is shared.
function stripHtmlTags(text, replacement = '') {
  let out = '';
  let emitted = 0;
  let scan = 0;
  const gtAfter = firstOfFinder(text, '>');
  for (;;) {
    const lt = text.indexOf('<', scan);
    if (lt < 0) break;
    let i = lt + 1;
    if (text.charCodeAt(i) === 47) i += 1; // '/'
    const c = text.charCodeAt(i);
    const isLetter = (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
    if (!isLetter) {
      scan = lt + 1;
      continue;
    }
    const gt = gtAfter(i);
    if (gt < 0) break;
    out += text.slice(emitted, lt) + replacement;
    emitted = gt + 1;
    scan = gt + 1;
  }
  return out + text.slice(emitted);
}

// The bare angle-bracket spans of /<[^>]+>/g: from '<' to the first '>' with
// at least one character between them. A '<' whose next '>' is adjacent fails
// and the scan moves on; a '<' with no '>' after it ends the pass.
function stripAngleTags(text, replacement = '') {
  let out = '';
  let emitted = 0;
  let scan = 0;
  const gtAfter = firstOfFinder(text, '>');
  for (;;) {
    const lt = text.indexOf('<', scan);
    if (lt < 0) break;
    const gt = gtAfter(lt + 1);
    if (gt < 0) break;
    if (gt === lt + 1) {
      scan = lt + 1;
      continue;
    }
    out += text.slice(emitted, lt) + replacement;
    emitted = gt + 1;
    scan = gt + 1;
  }
  return out + text.slice(emitted);
}

// One element's span, contents included, as the lazy regex
// /<tag[\s\S]*?<\/tag>/gi takes it: from `<tag` (case-insensitive) to the
// first `</tag>`. An unclosed `<tag` matches nothing and ends the pass: every
// later start would search for a closer from the same point onward.
function stripElement(text, tag, replacement = ' ') {
  let out = '';
  let emitted = 0;
  let scan = 0;
  const openAfter = asciiFinder(text, `<${tag}`);
  const closeAfter = asciiFinder(text, `</${tag}>`);
  const span = tag.length + 3;
  for (;;) {
    const open = openAfter(scan);
    if (open < 0) break;
    const close = closeAfter(open + tag.length + 1);
    if (close < 0) break;
    out += text.slice(emitted, open) + replacement;
    emitted = close + span;
    scan = emitted;
  }
  return out + text.slice(emitted);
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
