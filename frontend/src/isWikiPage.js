import '../../shared/wikiUrl.js';

const WikiUrl = typeof self !== 'undefined' ? self.WikiUrl : undefined;

// The frontend's one read of the shared wiki guard (shared/wikiUrl.js): true
// only for a runescape.wiki page address. A page that stores or links an
// address a player typed, or that arrived in a share link, asks this first.
export const isWikiPageUrl = (value) => (WikiUrl ? WikiUrl.isWikiPageUrl(value) : false);
