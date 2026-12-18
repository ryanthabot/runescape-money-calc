const axios = require('axios').default;
const upstreamLimiter = require('./upstreamLimiter');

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

// Same etiquette as the WeirdGloop client: descriptive User-Agent with a contact.
const USER_AGENT = `RS3-MoneyCalc/2.0 (${process.env.RS_CALC_CONTACT || 'local-desktop-app'})`;

const REQUEST_TIMEOUT = 15000;
const MAX_CONCURRENT = 3;
// A full pass over ~590 pages eventually trips the wiki's rate limiter
// (HTTP 429). Throttled requests back off and retry instead of turning into
// sync errors; anything still throttled after the retries is a real error.
const MAX_RETRIES = 4;
const BACKOFF_BASE_MS = 2000;
const BACKOFF_MAX_MS = 60000;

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
    let retries = 0;
    for (;;) {
      // Start slot from the shared budget; the reservation happens
      // synchronously, so concurrent callers can never share a slot.
      await upstreamLimiter.reserve();
      try {
        return await axios.get(API_BASE, {
          params,
          headers: { 'User-Agent': USER_AGENT },
          timeout: REQUEST_TIMEOUT
        });
      } catch (err) {
        const throttled = err.response && err.response.status === 429;
        if (!throttled || retries >= MAX_RETRIES) throw err;
        retries += 1;
        // Slow the whole budget, not just this client: every client's next
        // reservation waits out the back-off, and this retry re-enters
        // reserve() to do the same. The slot limiter stays held meanwhile.
        upstreamLimiter.slowDown(backoffMs(err.response.headers, retries));
      }
    }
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
async function fetchRawPage(title) {
  const data = await apiGet({ action: 'parse', page: title, prop: 'wikitext', redirects: 1 });
  return (data && data.parse && data.parse.wikitext) || '';
}

// Honor a seconds-valued Retry-After when the wiki sends one; otherwise
// exponential backoff (2s, 4s, 8s, 16s), capped so a bad header can't stall
// the sync indefinitely.
function backoffMs(headers, retries) {
  const retryAfter = Number(headers && headers['retry-after']);
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, BACKOFF_MAX_MS);
  }
  return Math.min(BACKOFF_BASE_MS * 2 ** (retries - 1), BACKOFF_MAX_MS);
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
      for (const page of data.query.embeddedin || []) {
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

async function fetchGuidePage(key) {
  const data = await apiGet({
    action: 'parse',
    page: key,
    prop: 'wikitext|text',
    redirects: 1
  });
  const wikitext = (data.parse && data.parse.wikitext) || '';
  const html = (data.parse && data.parse.text) || '';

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
    rawWikitext: wikitext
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
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<ref[^>]*\/>/gi, '');
  s = s.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
  let previous;
  do {
    previous = s;
    s = s.replace(/\{\{[^{}]*\}\}/g, ''); // innermost templates first, loop for nesting
  } while (s !== previous);
  s = s.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1');
  s = s.replace(/\[\[([^\]]*)\]\]/g, '$1');
  s = s.replace(/\[https?:\/\/\S+\s+([^\]]+)\]/g, '$1');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/'{2,3}/g, '');
  s = s.replace(/<\/?[a-z][^>]*>/gi, '');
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

// The stated profit lives only in the rendered table: the first data cell
// after the "Profit" (or "Profit per instance" for recurring guides) header
// that contains a number. The immediately-following cell can be the row's
// image container, so several cells are scanned.
function parseProfitFromHtml(html) {
  if (!html) return null;
  const headerMatch = /<th[^>]*>[^<]*\bProfit\b[^<]*<\/th>/i.exec(html);
  if (!headerMatch) return null;
  const after = html.slice(headerMatch.index + headerMatch[0].length);
  const cellRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
  let cellMatch;
  let cellsChecked = 0;
  while ((cellMatch = cellRe.exec(after)) !== null && cellsChecked++ < 6) {
    const text = cellMatch[1].replace(/<[^>]+>/g, ' ');
    const numberMatch = /[−-]?\d[\d,]*(?:\.\d+)?/.exec(text);
    if (!numberMatch) continue;
    const value = parseFloat(numberMatch[0].replace(/[−,]/g, (c) => (c === '−' ? '-' : '')));
    if (Number.isFinite(value)) return value;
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
  const expose = (key, value) => {
    result.set(key, value);
    // Allow callers that treat the result as a plain object too.
    result[key] = value;
  };

  for (let i = 0; i < unique.length; i += TITLE_BATCH_SIZE) {
    const batch = unique.slice(i, i + TITLE_BATCH_SIZE);
    const data = await apiGet({ action: 'query', titles: batch.join('|'), redirects: 1 });

    const normalized = (data && data.query && data.query.normalized) || [];
    const redirects = (data && data.query && data.query.redirects) || [];
    const pages = (data && data.query && data.query.pages) || [];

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
        expose(input, { title: null, page_id: null, pageId: null, missing: true, url: null });
      } else {
        expose(input, {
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
      expose(input, { title: null, page_id: null, pageId: null, missing: true, url: null });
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
  resolveTitles,
  resolveTitle,
  TITLE_BATCH_SIZE,
  MAX_CONCURRENT
};
