const { getAll, getOne, run } = require('../models/database');
const wiki = require('./wiki');
const weirdgloop = require('./weirdgloop');

const pageUrl =
  (wiki && typeof wiki.pageUrl === 'function')
    ? wiki.pageUrl
    : (title) =>
        'https://runescape.wiki/w/' +
        String(title || '')
          .split('/')
          .map((part) => encodeURIComponent(part))
          .join('/')
          .replace(/%3A/g, ':');

function normalizeName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

const ITEM_INDEX_CACHE = new WeakMap();

function normalizedItemIndex(itemsById) {
  if (!itemsById || typeof itemsById !== 'object') return null;
  const cached = ITEM_INDEX_CACHE.get(itemsById);
  if (cached) return cached;
  const index = new Map();
  const collect = (item) => {
    if (item && item.name) {
      const key = normalizeName(item.name);
      if (key && !index.has(key)) index.set(key, item.name);
    }
  };
  if (itemsById instanceof Map) {
    for (const v of itemsById.values()) collect(v);
  } else if (Array.isArray(itemsById)) {
    for (const v of itemsById) collect(v);
  } else {
    for (const v of Object.values(itemsById)) collect(v);
  }
  ITEM_INDEX_CACHE.set(itemsById, index);
  return index;
}

function candidateTitle(type, label, itemsById) {
  const t = String(type || '').trim().toLowerCase();
  const l = String(label || '').trim();
  if (!l) return null;
  if (t === 'skill') {
    return l.replace(/\s+\d+(\s*\([^)]*\))?\s*$/, '').trim() || null;
  }
  if (t === 'quest' || t === 'other') {
    return l;
  }
  if (t === 'item') {
    if (!itemsById) return null;
    const index = normalizedItemIndex(itemsById);
    if (!index) return null;
    return index.get(normalizeName(l)) || null;
  }
  // level/currency/etc. have no canonical page by label.
  return null;
}

function getCached(inputTitle) {
  if (!inputTitle) return null;
  return getOne(
    'SELECT input_title, title, page_id, missing, checked_at FROM wiki_titles WHERE input_title = ?',
    [inputTitle]
  );
}

// The same rows as getCached, in one bulk read. Decorating a list runs one
// lookup per requirement title of every row served; a route that decorates a
// list reads this map once per request and passes it down, so the cost is one
// prepare + query instead of one per requirement (getCached stays for the
// single-row callers). Rows carry the same columns getCached returns, so the
// two are interchangeable at the call site.
function getCachedAll() {
  const rows = getAll(
    'SELECT input_title, title, page_id, missing, checked_at FROM wiki_titles'
  );
  const map = new Map();
  for (const row of rows) map.set(row.input_title, row);
  return map;
}

function cacheResult(inputTitle, res) {
  if (!inputTitle) return;
  const missing = res && res.missing ? 1 : 0;
  const title = res && res.title ? res.title : null;
  const pageId =
    res && (res.page_id != null ? res.page_id : res.pageId != null ? res.pageId : null);
  run(
    `INSERT INTO wiki_titles (input_title, title, page_id, missing, checked_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(input_title) DO UPDATE SET
       title = excluded.title,
       page_id = excluded.page_id,
       missing = excluded.missing,
       checked_at = excluded.checked_at`,
    [inputTitle, title, pageId, missing, new Date().toISOString()]
  );
}

function getRequirementWiki(type, label, itemsById, titlesByInput) {
  const cand = candidateTitle(type, label, itemsById);
  if (!cand) return null;
  // titlesByInput (a getCachedAll map) when the caller read the cache in bulk
  // for this request; otherwise the per-title point query.
  const cached = titlesByInput ? titlesByInput.get(cand) || null : getCached(cand);
  if (!cached) return null;
  if (cached.missing) return null;
  if (!cached.title) return null;
  return { title: cached.title, page_id: cached.page_id, url: pageUrl(cached.title) };
}

function attachWiki(requirements, itemsById, titlesByInput) {
  const list = Array.isArray(requirements) ? requirements : [];
  return list.map((r) => ({
    type: r && r.type,
    label: r && r.label,
    wiki:
      r && r.wiki !== undefined
        ? r.wiki
        : getRequirementWiki(r && r.type, r && r.label, itemsById, titlesByInput)
  }));
}

function loadItemsByIdCached() {
  const mapping =
    typeof weirdgloop.getItemMappingCached === 'function'
      ? weirdgloop.getItemMappingCached()
      : null;
  if (!mapping) return null;
  return new Map((mapping || []).map((item) => [Number(item.id), item]));
}

async function loadItemsById() {
  const cached = loadItemsByIdCached();
  if (cached) return cached;
  try {
    const mapping = await weirdgloop.getItemMapping();
    return new Map((mapping || []).map((item) => [Number(item.id), item]));
  } catch {
    return new Map();
  }
}

async function resolvePendingTitles() {
  try {
    const titlesSet = new Set();
    const rows = [];
    try {
      rows.push(...getAll('SELECT requirements FROM methods'));
    } catch {
      // ignore
    }
    try {
      rows.push(...getAll('SELECT requirements FROM guides'));
    } catch {
      // ignore
    }

    let itemsById = null;
    const ensureItems = async () => {
      if (itemsById !== null) return itemsById;
      try {
        itemsById = await loadItemsById();
      } catch {
        itemsById = new Map();
      }
      return itemsById;
    };

    for (const row of rows) {
      let reqs = [];
      try {
        reqs = JSON.parse(row.requirements || '[]');
      } catch {
        reqs = [];
      }
      if (!Array.isArray(reqs)) continue;
      for (const req of reqs) {
        const type = req && req.type;
        let ib = null;
        if (String(type || '').trim().toLowerCase() === 'item') {
          ib = await ensureItems();
        }
        const cand = candidateTitle(type, req && req.label, ib);
        if (!cand) continue;
        if (!getCached(cand)) titlesSet.add(cand);
      }
    }

    const pending = [...titlesSet];
    if (pending.length === 0) return;

    let resolved = null;
    if (wiki && typeof wiki.resolveTitles === 'function') {
      resolved = await wiki.resolveTitles(pending);
    } else {
      return;
    }
    for (const t of pending) {
      const r = resolved instanceof Map ? resolved.get(t) : null;
      cacheResult(t, r || { missing: true });
    }
  } catch (err) {
    console.log('[wiki-titles] resolution failed, will retry next time:', err && err.message);
  }
}

// --- Triggered re-resolution ---------------------------------------------------
//
// The startup pass in wikiRefresh.js runs before a fresh install has any
// methods or guides (it fires together with the very harvest/sync that
// populate them), so writes that land new requirement rows — a methods
// harvest, a guides sync, a custom-method save — must trigger a pass too,
// or labels stay unresolved until the next restart.
//
// schedulePendingTitlesResolution is the one entry point all triggers call:
// a trailing debounce coalesces bursts (a harvest finishing while a guides
// sync is still landing rows, a save followed by a duplicate), and a pass
// already in flight queues exactly one rerun so titles that arrived mid-pass
// are not lost. Fire-and-forget: callers never await it, so a harvest, sync
// or route response never waits on the wiki API; a pass in flight never
// blocks its caller either. Failure handling matches the startup call —
// resolvePendingTitles logs and leaves the titles uncached, so the next
// trigger (or restart) retries them.
const PENDING_TITLES_DEBOUNCE_MS = 1000;

let pendingTimer = null;
let pendingRunning = false;
let pendingRerunQueued = false;

function schedulePendingTitlesResolution() {
  if (pendingTimer) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    if (pendingRunning) {
      pendingRerunQueued = true;
      return;
    }
    pendingRunning = true;
    Promise.resolve()
      .then(() => resolvePendingTitles())
      .catch((err) => {
        console.log('[wiki-titles] resolution failed, will retry next time:', err && err.message);
      })
      .finally(() => {
        pendingRunning = false;
        if (pendingRerunQueued) {
          pendingRerunQueued = false;
          schedulePendingTitlesResolution();
        }
      });
  }, PENDING_TITLES_DEBOUNCE_MS);
  // Fire-and-forget background work: never keep the process (or a test run)
  // alive just for this timer.
  if (typeof pendingTimer.unref === 'function') pendingTimer.unref();
}

// Stops a scheduled-but-not-yet-fired pass and drops any rerun queued behind a
// pass already in flight, so triggers can shut the background work down
// cleanly — a Jest test file's afterAll clearing what its writes scheduled,
// because a timer left pending at teardown fires into the torn-down
// environment (noise, and in suites without a wiki stub a live upstream call).
// Safe no-op when idle. A pass already running is not interrupted: it finishes
// and logs any failure itself, and clearing the rerun flag keeps its
// completion handler from rescheduling behind the cancel.
function cancelPendingTitlesResolution() {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  pendingRerunQueued = false;
}

const resolveTitles =
  wiki && typeof wiki.resolveTitles === 'function' ? wiki.resolveTitles : async () => new Map();
const resolveTitle =
  wiki && typeof wiki.resolveTitle === 'function'
    ? wiki.resolveTitle
    : async (title) => {
        const r = await resolveTitles([title]);
        return r instanceof Map ? r.get(String(title || '').trim()) || null : null;
      };

module.exports = {
  candidateTitle,
  getCached,
  getCachedAll,
  cacheResult,
  getRequirementWiki,
  attachWiki,
  loadItemsById,
  loadItemsByIdCached,
  resolvePendingTitles,
  schedulePendingTitlesResolution,
  cancelPendingTitlesResolution,
  resolveTitles,
  resolveTitle,
  normalizeName
};