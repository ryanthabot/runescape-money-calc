const { politeGet: sharedPoliteGet } = require('./upstreamPolite');
// Remove every wiki template, content included, innermost first, in one pass
// over a stack. Shared with seasonalPatterns.js's plainText (#930); the
// one-level-per-pass do/while this replaces was quadratic on deeply nested
// pages (#839).
const { stripTemplates } = require('./stripTemplates');
// Comments, closed refs, links-to-text, external links and HTML tags in
// linear passes shared with seasonalPatterns.js's plainText (#967, #1015):
// the regex chains these replace rescanned the whole remainder per unclosed
// `<!--`, `<ref`, `[[`, `[http://` or `<tag` start.
const {
  stripCommentsAndClosedRefs,
  linksToText,
  stripExternalLinks,
  stripHtmlTags
} = require('./stripMarkup');

// MediaWiki API client for RS3 money-making guides on runescape.wiki.
//
// Source of truth (verified against the live wiki):
// - Guide pages transclude {{Mmgtable}} (hourly) or {{Mmgtable recurring}}
//   and are discovered via list=embeddedin on those two templates.
// - The profit number is NOT in the wikitext: the wiki computes it at render
//   time from GE prices ({{#invoke:Mmgtable|profit}}). It only exists in the
//   rendered HTML, so each page is fetched with prop=wikitext|text in one
//   API call: wikitext for the structured fields, HTML for the profit.
// - Legacy pages with no Mmgtable still sync: name falls back to the page
//   subpage title and every other field is null.

const API_BASE = 'https://runescape.wiki/api.php';
const PAGE_URL_BASE = 'https://runescape.wiki/w/';

const REQUEST_TIMEOUT = 15000;
const MAX_CONCURRENT = 3;

const INDEX_TEMPLATES = ['Template:Mmgtable', 'Template:Mmgtable recurring'];
const GUIDE_PREFIX = 'Money making guide/';
// Hub/archive pages that transclude the templates but are not individual guides.
const EXCLUDED_PREFIXES = [
  'Money making guide/Archive',
  'Money making guide/Obsolete guides',
  'Money making guide/Adding',
  'Money making guide/'
];

// ---------------------------------------------------------------------------
// Politeness: at most MAX_CONCURRENT of this client's requests in flight,
// and every request start reserved from the process-wide politeness budget
// (shared with weirdgloop.js and wikiBucket.js), no matter how the caller
// loops.
// ---------------------------------------------------------------------------

function createSlotLimiter(max) {
  let active = 0;
  const queue = [];
  return {
    async acquire() {
      if (active >= max) {
        await new Promise((resolve) => queue.push(resolve));
      } else {
        active++;
      }
      // Release hands the slot straight to the next waiter (no count drift).
      return () => {
        const next = queue.shift();
        if (next) next();
        else active--;
      };
    }
  };
}

const limiter = createSlotLimiter(MAX_CONCURRENT);

async function apiRequest(params) {
  const release = await limiter.acquire();
  try {
    // The shared politeGet core owns the reserve/429-retry loop; this client's
    // slot limiter stays held across retries, so at most MAX_CONCURRENT of this
    // client's requests are in flight.
    return await sharedPoliteGet(API_BASE, {
      params,
      timeout: REQUEST_TIMEOUT
    });
  } finally {
    release();
  }
}

async function apiGet(params) {
  const response = await apiRequest({ format: 'json', formatversion: 2, ...params });
  const data = response.data;
  if (data && data.error) {
    throw Object.assign(new Error(`Wiki API error: ${data.error.code}`), { status: 502 });
  }
  return data;
}

// Raw wikitext of one page, used for the GE bulk data modules. The API has no
// action=raw; action=parse with prop=wikitext returns the page source.
//
// A 200 whose body lacks the parse object, or whose wikitext is absent or
// present but not a string (an HTML error page, a truncated body), is
// UNREADABLE, not an empty page: parsing it to '' would reach
// fetchNumericModule, which degrades to {}, and fetchCatalog would merge and
// cache a price-stripped catalogue as a successful refresh for the full hour.
// Reject into the caller's error path instead — fetchNumericModule rethrows
// the typed error so getItemMapping serves stale with real prices and honest
// ages. A genuine empty-string wikitext present in the response still
// resolves ''; only a body without the key (or with a non-string one) is
// unreadable.
async function fetchRawPage(title) {
  const data = await apiGet({ action: 'parse', page: title, prop: 'wikitext', redirects: 1 });
  if (!data || typeof data !== 'object' || !data.parse || typeof data.parse !== 'object') {
    throw new UnreadableGuideResponse(
      `Unexpected parse response shape (wiki parse): ${describeBody(data)}`
    );
  }
  if (typeof data.parse.wikitext !== 'string') {
    throw new UnreadableGuideResponse(
      `Unexpected parse response shape (wiki parse): ${describeBody(data)}`
    );
  }
  return data.parse.wikitext;
}

function describeBody(data) {
  let text;
  try {
    text = typeof data === 'string' ? data : JSON.stringify(data);
  } catch {
    text = null;
  }
  return text == null ? String(data) : String(text).slice(0, 200);
}
function pageUrl(title) {
  return PAGE_URL_BASE + title.split('/').map(encodeURIComponent).join('/').replace(/%3A/g, ':');
}

// ---------------------------------------------------------------------------
// Index: all mainspace pages transcluding a money-making-guide table template.
// ---------------------------------------------------------------------------

async function fetchGuideIndex() {
  const titles = new Set();
  for (const template of INDEX_TEMPLATES) {
    let continueParams = {};
    do {
      const data = await apiGet({
        action: 'query',
        list: 'embeddedin',
        eititle: template,
        einamespace: 0,
        eilimit: 500,
        ...continueParams
      });
      if (
        !data ||
        typeof data !== 'object' ||
        !data.query ||
        typeof data.query !== 'object' ||
        !Array.isArray(data.query.embeddedin)
      ) {
        throw Object.assign(
          new Error(
            `Unexpected embeddedin response shape (wiki query): ${describeBody(data)}`
          ),
          { status: 502 }
        );
      }
      for (const page of data.query.embeddedin) {
        titles.add(page.title);
      }
      continueParams = data.continue || null;
    } while (continueParams);
  }
  return [...titles]
    .filter((title) => GUIDE_PREFIX.length < title.length && !isExcluded(title))
    .sort()
    .map((title) => ({ key: title, url: pageUrl(title) }));
}

function isExcluded(title) {
  return EXCLUDED_PREFIXES.some((prefix) => title === prefix || title.startsWith(prefix + '/'));
}

// ---------------------------------------------------------------------------
// Single-page fetch + parse
// ---------------------------------------------------------------------------

// A 200 whose body has no parse object is UNREADABLE, not a table-less
// legacy page: reading it as '' makes the sync upsert null fields over a
// stored guide. Reject into the caller's error path instead (see #224/#252).
class UnreadableGuideResponse extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnreadableGuideResponse';
    this.status = 502;
  }
}

async function fetchGuidePage(key) {
  const data = await apiGet({
    action: 'parse',
    page: key,
    prop: 'wikitext|text',
    redirects: 1
  });
  if (!data || typeof data !== 'object' || !data.parse || typeof data.parse !== 'object') {
    throw new UnreadableGuideResponse(
      `Unexpected parse response shape (wiki parse): ${describeBody(data)}`
    );
  }
  // An absent or wrong-shaped wikitext or text field is an unreadable body,
  // not a table-less legacy page: reading it as '' would resolve a
  // legacy-shaped page and the sync would count it as cleanly synced (or the
  // refresh route would stamp a fresh wiki_fetched_at) over a body the wiki
  // never really sent. Reject into the caller's error path instead —
  // upsertWikiGuide is never reached, so a stored guide's fields survive. A
  // genuine empty string still resolves; only an absent key (or a non-string
  // one) is unreadable.
  if (
    typeof data.parse.wikitext !== 'string' ||
    typeof data.parse.text !== 'string'
  ) {
    throw new UnreadableGuideResponse(
      `Unexpected parse response shape (wiki parse): ${describeBody(data)}`
    );
  }
  const wikitext = data.parse.wikitext;
  const html = data.parse.text;

  const params = extractTemplateParams(wikitext);
  const hasTable = Object.keys(params).length > 0;
  const name =
    stripWikitext(params.activity) ||
    (key.includes('/') ? key.slice(key.indexOf('/') + 1) : key);

  return {
    name,
    category: stripWikitext(params.category) || mmgCategoryFromWikitext(wikitext),
    members: parseMembers(params.members),
    // Without an Mmgtable the page is a legacy list; any "Profit" header in
    // its HTML belongs to some other table, so don't claim a number.
    profitPerHourStated: hasTable ? parseProfitFromHtml(html) : null,
    requirements: parseRequirements(params),
    description: stripWikitext(params.details),
    wikiUrl: pageUrl(key),
    rawWikitext: wikitext,
    revisionId: Number.isInteger(data.parse.revid) ? data.parse.revid : null,
    // Stable page identity for the review ledger (issue #753): the id the
    // page has, whatever its current title.
    pageId:
      Number.isInteger(data.parse.pageid) && data.parse.pageid > 0 ? data.parse.pageid : null
  };
}

// Find the first {{Mmgtable}} / {{Mmgtable recurring}} invocation in the page
// (tabbed pages contain several) and split its top-level |name = value| pairs.
// Nested templates and [[wiki|links]] must not be split on their pipes, so
// both brace and bracket depth are tracked.
function extractTemplateParams(wikitext) {
  const params = {};
  if (typeof wikitext !== 'string') return params;

  const startMatch = /\{\{\s*Mmgtable(\s+recurring)?\s*[\n|]/i.exec(wikitext);
  if (!startMatch) return params;

  const openIndex = startMatch.index;
  const closeIndex = findBalancedEnd(wikitext, openIndex);
  if (closeIndex < 0) return params;

  const body = wikitext
    .slice(openIndex + 2, closeIndex - 2) // drop {{ and }}
    .slice(startMatch[0].length - 2); // drop the template name itself

  for (const part of splitTopLevel(body, '|')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key && params[key] === undefined) {
      params[key] = part.slice(eq + 1).trim();
    }
  }
  return params;
}

// Given text starting at a '{{', return the index just past its matching '}}'.
function findBalancedEnd(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length - 1; i++) {
    if (text[i] === '{' && text[i + 1] === '{') {
      depth++;
      i++;
    } else if (text[i] === '}' && text[i + 1] === '}') {
      depth--;
      i++;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const pair = text.substr(i, 2);
    if (pair === '{{' || pair === '[[') {
      depth++;
      current += pair;
      i++;
    } else if (pair === '}}' || pair === ']]') {
      depth--;
      current += pair;
      i++;
    } else if (text[i] === separator && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += text[i];
    }
  }
  parts.push(current);
  return parts;
}

// Best-effort plain text from wikitext for display fields.
function stripWikitext(text) {
  if (!text || typeof text !== 'string') return null;
  let s = text;
  // An unclosed ref keeps its contents here, unlike the seasonal harvest's
  // cells: a guide field's `</ref>` may sit in a neighbouring field.
  s = stripCommentsAndClosedRefs(s);
  s = stripTemplates(s);
  s = linksToText(s);
  s = stripExternalLinks(s);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/'{2,3}/g, '');
  s = stripHtmlTags(s);
  s = s.replace(/^[#*:;]+\s*/gm, '- ');
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/\n{3,}/g, '\n\n');
  s = s.trim();
  return s || null;
}

// Requirements from the four Mmgtable fields. Each holds one or more
// {{mmgreq|...}} templates (possibly nested inside each other); every
// occurrence is scanned separately so nested ones are still picked up.
function parseRequirements(params) {
  const fields = [
    ['skill', params.skill],
    ['item', params.item],
    ['quest', params.quest],
    ['other', params.other]
  ];
  const requirements = [];
  for (const [type, value] of fields) {
    if (!value) continue;
    for (const label of extractMmgreqLabels(value)) {
      if (requirements.length >= 40) return requirements;
      requirements.push({ type, label });
    }
  }
  return requirements;
}

// Connectives used in "a or {{mmgreq|b}}" style requirement lists — never a
// requirement name themselves.
const REQ_STOPWORDS = new Set(['or', 'and', 'then', 'with', 'either']);

function extractMmgreqLabels(value) {
  const labels = [];
  const marker = /\{\{\s*mmgreq\s*\|/gi;
  while (marker.exec(value) !== null && labels.length < 8) {
    const args = readTemplateArgs(value, marker.lastIndex);
    const name = args.find(
      (arg) =>
        arg &&
        !arg.includes('=') &&
        !arg.includes('{{') &&
        arg.trim() &&
        !REQ_STOPWORDS.has(arg.trim().toLowerCase())
    );
    if (name) {
      const level = args.find((arg, i) => i > args.indexOf(name) && /^\d+$/.test(arg.trim()));
      const label = level ? `${name.trim()} ${level.trim()}` : name.trim();
      if (label.length <= 200) labels.push(label);
    }
  }
  return labels;
}

// Read |-separated arguments after "{{mmgreq|" until the matching "}}",
// respecting nested templates.
function readTemplateArgs(text, startIndex) {
  const args = [];
  let current = '';
  let depth = 1; // the mmgreq call itself
  for (let i = startIndex; i < text.length - 1; i++) {
    const pair = text.substr(i, 2);
    if (pair === '{{') {
      depth++;
      current += pair;
      i++;
    } else if (pair === '}}') {
      depth--;
      if (depth === 0) break;
      current += pair;
      i++;
    } else if (text[i] === '|' && depth === 1) {
      args.push(current.trim());
      current = '';
    } else {
      current += text[i];
    }
  }
  args.push(current.trim());
  return args;
}

function parseMembers(value) {
  if (!value) return null;
  const lowered = stripWikitext(value);
  if (!lowered) return null;
  if (/^\s*yes/i.test(lowered)) return true;
  if (/^\s*no/i.test(lowered)) return false;
  return null;
}

// Fallback category tag: guide pages end with [[Category:MMG/<category>]].
function mmgCategoryFromWikitext(wikitext) {
  const match = /\[\[\s*Category\s*:\s*MMG\/([^\]|]+)/i.exec(wikitext);
  return match ? match[1].trim() : null;
}

// The stated profit lives only in the rendered table, and only a per-hour
// figure may be stored (#1443): the column documents "what the wiki claims"
// per hour and every consumer reads it that way.
// - An hourly {{Mmgtable}} states the hourly figure under "<th>Profit</th>"
//   (the cell is the hourly number, bare or "after tax" — the plain table
//   is hourly by the template's own definition).
// - A recurring {{Mmgtable recurring}} states it under "<th>Effective
//   profit</th>" with "per hour" beside the number. The same-position
//   "<th>Profit per instance</th>" figure is a different quantity (an
//   instance may take minutes or days), so it is never stored under the
//   hour column; the page stores null when that is all it states — the app
//   never scales or derives the wiki's figure.
// One table decides: the FIRST Profit header belongs to the first Mmgtable
// — the same table every other parsed field reads (extractTemplateParams
// reads the first template) — and its header or cell decides the shape.
// The recurring table's "Effective profit" row is then searched only up to
// the next table's Profit header, so a later tab's stated figure is never
// stored beside the first tab's name on a mixed page.
// The immediately-following cell can be the row's image container, so
// several cells are scanned; the first cell carrying a number decides.
function parseProfitFromHtml(html) {
  if (!html) return null;

  // The first cell carrying a number from `from` on (at most six — the
  // row's image container can sit between the header and the value).
  function firstNumberCell(text, from) {
    const cellRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    cellRe.lastIndex = from || 0;
    let cellMatch;
    let cellsChecked = 0;
    while ((cellMatch = cellRe.exec(text)) !== null && cellsChecked++ < 6) {
      const plain = cellMatch[1].replace(/<[^>]+>/g, ' ');
      const numberMatch = /[−-]?\d[\d,]*(?:\.\d+)?/.exec(plain);
      if (!numberMatch) continue;
      const value = parseFloat(numberMatch[0].replace(/[−,]/g, (c) => (c === '−' ? '-' : '')));
      if (!Number.isFinite(value)) continue;
      return { value, text: plain };
    }
    return null;
  }

  // The first table's Profit header and the next table's: the "Effective
  // profit" header contains the word "Profit" too, so it is skipped when
  // looking for the shape-deciding headers.
  const headerRe = /<th[^>]*>[^<]*\bProfit\b[^<]*<\/th>/gi;
  let headerMatch;
  let firstTable = null;
  let nextTableStart = html.length;
  while ((headerMatch = headerRe.exec(html)) !== null) {
    const headerText = headerMatch[0].replace(/<[^>]+>/g, ' ');
    if (/effective\s+profit/i.test(headerText)) continue;
    if (!firstTable) {
      firstTable = { cellFrom: headerRe.lastIndex, headerText };
    } else {
      nextTableStart = headerMatch.index;
      break;
    }
  }
  if (!firstTable) return null;

  const profitCell = firstNumberCell(
    html.slice(firstTable.cellFrom, nextTableStart)
  );
  if (!profitCell) return null;
  const perInstance =
    /per\s+instance/i.test(firstTable.headerText) ||
    /per\s+instance/i.test(profitCell.text);
  // The plain hourly template: the figure under "Profit" IS the hourly
  // figure, whatever wording surrounds it.
  if (!perInstance) return profitCell.value;

  // The recurring template: the stated hourly figure is the "Effective
  // profit" row inside the same table — the search is bounded by the next
  // table's Profit header above. A cell that does not say "per hour" is
  // not a stated hourly figure, and a page stating only a per-instance
  // figure stores null.
  const tableRegion = html.slice(firstTable.cellFrom, nextTableStart);
  const effectiveHeader = /<th[^>]*>[^<]*\bEffective profit\b[^<]*<\/th>/i.exec(tableRegion);
  if (effectiveHeader) {
    const effectiveCell = firstNumberCell(
      tableRegion.slice(effectiveHeader.index + effectiveHeader[0].length)
    );
    if (effectiveCell && /per\s+hour/i.test(effectiveCell.text)) {
      return effectiveCell.value;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Title resolution: action=query over titles, redirects included, in batches
// of at most 50. Returns a Map keyed by the original input title; each value
// is { title, page_id, pageId, missing, url } (missing pages remembered).
// ---------------------------------------------------------------------------
const TITLE_BATCH_SIZE = 50;

async function resolveTitles(inputTitles) {
  const titles = Array.isArray(inputTitles)
    ? inputTitles
    : inputTitles == null
      ? []
      : [inputTitles];
  const unique = [];
  const seen = new Set();
  for (const t of titles) {
    if (typeof t !== 'string') continue;
    const trimmed = t.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }

  const result = new Map();

  for (let i = 0; i < unique.length; i += TITLE_BATCH_SIZE) {
    const batch = unique.slice(i, i + TITLE_BATCH_SIZE);
    const data = await apiGet({ action: 'query', titles: batch.join('|'), redirects: 1 });

    if (
      !data ||
      typeof data !== 'object' ||
      !data.query ||
      typeof data.query !== 'object'
    ) {
      throw Object.assign(
        new Error(`Unexpected titles response shape (wiki query): ${describeBody(data)}`),
        { status: 502 }
      );
    }
    const normalizedRaw = data.query.normalized;
    const redirectsRaw = data.query.redirects;
    const pagesRaw = data.query.pages;
    if (normalizedRaw != null && !Array.isArray(normalizedRaw)) {
      throw Object.assign(
        new Error(`Unexpected titles response shape (wiki query): ${describeBody(data)}`),
        { status: 502 }
      );
    }
    if (redirectsRaw != null && !Array.isArray(redirectsRaw)) {
      throw Object.assign(
        new Error(`Unexpected titles response shape (wiki query): ${describeBody(data)}`),
        { status: 502 }
      );
    }
    if (!Array.isArray(pagesRaw)) {
      throw Object.assign(
        new Error(`Unexpected titles response shape (wiki query): ${describeBody(data)}`),
        { status: 502 }
      );
    }
    const normalized = normalizedRaw || [];
    const redirects = redirectsRaw || [];
    const pages = pagesRaw;

    const normMap = new Map();
    for (const n of normalized) normMap.set(n.from, n.to);

    const redirMap = new Map();
    for (const r of redirects) redirMap.set(r.from, r.to);

    function finalTitle(input) {
      let t = normMap.get(input) || input;
      const visited = new Set();
      while (redirMap.has(t) && !visited.has(t)) {
        visited.add(t);
        t = redirMap.get(t);
      }
      return t;
    }

    const pagesByTitle = new Map();
    for (const p of pages) pagesByTitle.set(p.title, p);

    for (const input of batch) {
      const canon = finalTitle(input);
      const page = pagesByTitle.get(canon);
      if (!page || page.pageid == null || page.missing !== undefined) {
        result.set(input, { title: null, page_id: null, pageId: null, missing: true, url: null });
      } else {
        result.set(input, {
          title: page.title,
          page_id: page.pageid,
          pageId: page.pageid,
          missing: false,
          url: pageUrl(page.title)
        });
      }
    }
  }

  for (const input of unique) {
    if (!result.has(input)) {
      result.set(input, { title: null, page_id: null, pageId: null, missing: true, url: null });
    }
  }

  return result;
}

async function resolveTitle(title) {
  if (title == null) return null;
  const key = String(title).trim();
  if (!key) return null;
  const result = await resolveTitles([key]);
  return result.get(key) || null;
}

module.exports = {
  fetchGuideIndex,
  fetchGuidePage,
  fetchRawPage,
  pageUrl,
  apiRequest,
  apiGet,
  describeBody,
  resolveTitles,
  resolveTitle,
  UnreadableGuideResponse,
  TITLE_BATCH_SIZE,
  MAX_CONCURRENT,
  // Balanced-wikitext helpers, shared with backend/scripts/review-sweep.js
  // (the Goal 2 audit's scanner): the page census reads every balanced
  // Mmgtable block, not only the first. The exports are additive; nothing
  // existing changes shape.
  findBalancedEnd,
  splitTopLevel
};
