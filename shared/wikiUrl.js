/*!
 * Wiki URL guard — isomorphic (Node CJS + browser/ESM default import).
 *
 * A "wiki page address" is an absolute http(s) URL on runescape.wiki
 * (with or without a leading www.) with no username, password or port.
 * Everything else is rejected, so untrusted input (share links, typed text)
 * can never become a link to another site or a javascript:/data: address.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WikiUrl = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ABSOLUTE_HTTP = /^https?:\/\//i;

  function isWikiPageUrl(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (trimmed === '') return false;
    if (!ABSOLUTE_HTTP.test(trimmed)) return false;
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = String(parsed.hostname || '').toLowerCase();
    if (host !== 'runescape.wiki' && host !== 'www.runescape.wiki') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port !== '') return false;
    return true;
  }

  return { isWikiPageUrl };
});