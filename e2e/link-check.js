// Offline checker for the wiki links the app renders (Goal 3's done-check).
// Pure functions only: e2e/link-check.spec.js collects { href, target, rel }
// from the page and calls checkWikiLink; backend/test/linkCheck.test.js pins
// the rules without a browser or a database.
//
// The canonical form is the one the app builds: backend/src/services/wiki.js
// pageUrl() encodes each path segment with encodeURIComponent and restores the
// colon of a namespace prefix.
const WIKI_PAGE_PREFIX = 'https://runescape.wiki/w/';

function expectedHref(title) {
  return (
    WIKI_PAGE_PREFIX +
    String(title)
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')
      .replace(/%3A/g, ':')
  );
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * Check one rendered wiki anchor.
 *
 * @param {string} href the anchor's href attribute, exactly as written
 * @param {{ target?: string|null, rel?: string|null }} attributes
 * @param {Set<string>|string[]} knownTitles item names of the recorded
 *   catalogue mapping plus the recorded wiki page titles
 * @returns {{ ok: true, title: string } | { ok: false, reason: string }}
 *   reason is one of not-wiki-page-address, malformed, unknown-title,
 *   opens-in-app
 */
function checkWikiLink(href, { target, rel } = {}, knownTitles) {
  if (typeof href !== 'string' || !href.startsWith(WIKI_PAGE_PREFIX)) {
    return { ok: false, reason: 'not-wiki-page-address' };
  }

  const path = href.slice(WIKI_PAGE_PREFIX.length);
  // An empty or trailing segment (".../w/", ".../Abyssal%20whip/") is never a
  // page address; expectedHref() of the decoded title would keep the slash.
  if (!path || path.endsWith('/')) {
    return { ok: false, reason: 'malformed' };
  }

  const title = decode(path);
  if (title === null) {
    return { ok: false, reason: 'malformed' };
  }

  // Double encoding (%2520 for a space) decodes once to something that still
  // decodes: the href is not the canonical form of any title. A literal % in a
  // title ("50% off") encodes as %25 and does not decode a second time.
  const twice = decode(title);
  if (twice !== null && twice !== title) {
    return { ok: false, reason: 'malformed' };
  }

  // Any character that is not exactly what pageUrl() writes: a raw space or
  // non-ASCII character, an over-encoded parenthesis, a fragment, and so on.
  if (href !== expectedHref(title)) {
    return { ok: false, reason: 'malformed' };
  }

  const known = knownTitles instanceof Set ? knownTitles : new Set(knownTitles || []);
  if (!known.has(title)) {
    return { ok: false, reason: 'unknown-title' };
  }

  const relTokens = String(rel || '').split(/\s+/).filter(Boolean);
  if (
    target !== '_blank' ||
    !relTokens.includes('noopener') ||
    !relTokens.includes('noreferrer')
  ) {
    return { ok: false, reason: 'opens-in-app' };
  }

  return { ok: true, title };
}

module.exports = { expectedHref, checkWikiLink, WIKI_PAGE_PREFIX };
