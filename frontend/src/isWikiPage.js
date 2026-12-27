import WikiUrlDefault from '../../shared/wikiUrl.js';

// The frontend's one read of the shared wiki guard (shared/wikiUrl.js). The
// guard is a UMD module: through the CommonJS interop (the production bundle
// and Vitest) the default import is the guard object; the dev server evaluates
// it as plain ESM, where it registers itself on `self` instead. Exactly one of
// the two paths holds the object, so no build can drop it. True is returned
// only for a runescape.wiki page address; a page that stores or links an
// address a player typed, or that arrived in a share link, asks this first.
const WikiUrl = WikiUrlDefault || (typeof self !== 'undefined' ? self.WikiUrl : undefined);

export const isWikiPageUrl = (value) => (WikiUrl ? WikiUrl.isWikiPageUrl(value) : false);
