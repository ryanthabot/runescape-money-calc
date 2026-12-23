// The named, deterministic matcher behind the update warnings (Goal 9): does a
// wiki Update page's text mention a watched or held item's name, and how far
// may that be asserted?
//
// The whole rule, so it stays one thing:
// - Normalisation is case-, punctuation- and possessive-normalising: lowercase,
//   apostrophe-like marks dropped (so "Dragonstone's" reads "dragonstones"),
//   every non letter/digit run becomes one space.
// - A name is "mentioned" when the normalised text contains it as a whole
//   phrase — the match may not start or end inside a word — with one tolerant
//   boundary: a directly-following "s" or "es" (the plural of the name's last
//   word: "Ruby bolt" is mentioned by "ruby bolts"). Irregular plurals
//   ("ruby" / "rubies") are not tolerated: the matcher never guesses them.
// - The label says how far the mention may be asserted. A name shorter than
//   SHORT_NAME_MIN normalised characters, or one every word of which is in
//   COMMON_WORDS (rune names and stack-generic words), is a `candidate` — a
//   hit worth showing, never an assertion. Everything longer and more specific
//   is a `match`.
//
// Pure functions, no I/O; the harvest and the read route share this module.

// The linear script/style/comment/tag passes (#1015): the lazy regexes they
// replace rescanned the whole remainder per unclosed marker start.
const { stripComments, stripElement, stripAngleTags } = require('./stripMarkup');

// Below this many normalised characters a name is never asserted: "Ruby",
// "Opal", "Coal", "Bond" all appear as words of other phrases.
const SHORT_NAME_MIN = 8;

// Words too common to assert on their own. A name every word of which is in
// this set is a `candidate` even when it is long ("Fire rune" is nine
// characters, but "fire" and "rune" are prose words as much as item words).
// Judgement, shipped as data on purpose; the tests pin the behaviours the
// warnings rely on.
const COMMON_WORDS = new Set([
  // Elemental and combination rune names.
  'air', 'water', 'earth', 'fire', 'mind', 'body', 'cosmic', 'chaos',
  'astral', 'blood', 'soul', 'law', 'death', 'mist', 'dust', 'smoke',
  'steam', 'lava', 'mud',
  // Stack-generic words.
  'rune', 'runes', 'arrow', 'arrows', 'bolt', 'bolts', 'dart', 'darts',
  'ore', 'ores', 'log', 'logs', 'bar', 'bars', 'bone', 'bones', 'seed',
  'seeds', 'gem', 'gems', 'ring', 'rings', 'charm', 'charms', 'tab',
  'tabs', 'vial', 'vials', 'set', 'sets', 'kit', 'kits'
]);

// Lowercase, drop apostrophe-like marks, punctuation runs become spaces.
function normalizePhrase(text) {
  if (typeof text !== 'string') return '';
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u00B4`']/g, '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Whole-phrase containment with word boundaries and a tolerated trailing
// plural "s"/"es", over already-normalised strings. Pure match: no
// normalisation happens here, so callers that have normalised once can reuse
// the result.
function mentionedInNormalizedText(phrase, hay) {
  if (typeof phrase !== 'string' || typeof hay !== 'string') return false;
  if (!phrase || !hay) return false;
  const pattern = new RegExp(`(?<![a-z0-9])${escapeRegExp(phrase)}(?:s|es)?(?![a-z0-9])`);
  return pattern.test(hay);
}

// Whole-phrase containment with word boundaries and a tolerated trailing
// plural "s"/"es".
function mentionedInText(name, text) {
  const phrase = normalizePhrase(name);
  const hay = normalizePhrase(text);
  return mentionedInNormalizedText(phrase, hay);
}

// `match` asserts the page is about the item; `candidate` says "worth a look".
function labelForNormalizedPhrase(phrase) {
  if (typeof phrase !== 'string' || !phrase) return 'candidate';
  if (phrase.length < SHORT_NAME_MIN) return 'candidate';
  const words = phrase.split(' ');
  if (words.every((word) => COMMON_WORDS.has(word))) return 'candidate';
  return 'match';
}

function labelForName(name) {
  const phrase = normalizePhrase(name);
  return labelForNormalizedPhrase(phrase);
}

// ---------------------------------------------------------------------------
// Official news post addresses. The wiki's Update pages copy Jagex's posts
// verbatim and embed the post's canonical address; the official RSS feed
// spells the same address on the other host (live-verified 2026-12-20):
//   https://rs.runescape.com/news/19770-enchanted-bolts-rebalance--cosmetic-gifting-
//   https://secure.runescape.com/m=news/enchanted-bolts-rebalance--cosmetic-gifting-
// The post's slug is the one thing both spellings carry unchanged, so the
// exact-match join canonicalises each URL to that slug — the numeric post id
// prefix exists only on the rs.runescape.com form and is stripped there alone
// (an m=news slug may legitimately begin with digits: "2009-christmas-event").
// ---------------------------------------------------------------------------

const RS_POST_RE = /^https?:\/\/rs\.runescape\.com\/news\/([^\s/?#]+)\/?(?:[?#].*)?$/i;
const MNEWS_POST_RE = /^https?:\/\/secure\.runescape\.com\/m=news\/([^\s/?#]+)\/?(?:[?#].*)?$/i;

function slugFromSegment(segment, stripPostId) {
  const trimmed = segment.trim();
  if (!trimmed) return null;
  const withoutId = stripPostId ? trimmed.replace(/^\d+-/, '') : trimmed;
  return withoutId.toLowerCase() || null;
}

function officialPostSlug(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  let match = RS_POST_RE.exec(trimmed);
  if (match) return slugFromSegment(match[1], true);
  match = MNEWS_POST_RE.exec(trimmed);
  if (match) return slugFromSegment(match[1], false);
  return null;
}

const OFFICIAL_HREF_RE = /^https?:\/\/(?:rs\.runescape\.com\/news\/|secure\.runescape\.com\/m=news\/)/i;
const HREF_RE = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function decodeEntities(text) {
  return String(text)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

// The official post URLs a rendered Update page embeds, in page order,
// deduplicated.
function extractOfficialUrls(html) {
  if (typeof html !== 'string') return [];
  const urls = [];
  const seen = new Set();
  let match;
  HREF_RE.lastIndex = 0;
  while ((match = HREF_RE.exec(html)) !== null) {
    const href = decodeEntities(match[1] !== undefined ? match[1] : match[2]).trim();
    if (!OFFICIAL_HREF_RE.test(href)) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    urls.push(href);
  }
  return urls;
}

// The page's rendered text as plain words, for the matcher. The script,
// style and comment passes are the shared linear walkers (#1015), with the
// regex chain's space replacements.
function htmlToText(html) {
  if (typeof html !== 'string') return '';
  let text = decodeEntities(html);
  text = stripElement(text, 'script', ' ');
  text = stripElement(text, 'style', ' ');
  text = stripComments(text, ' ');
  text = stripAngleTags(text, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

module.exports = {
  SHORT_NAME_MIN,
  COMMON_WORDS,
  normalizePhrase,
  mentionedInText,
  mentionedInNormalizedText,
  labelForName,
  labelForNormalizedPhrase,
  officialPostSlug,
  extractOfficialUrls,
  htmlToText
};
