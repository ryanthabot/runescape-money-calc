const { getAll, getOne, run } = require('../models/database');
const wiki = require('./wiki');
const weirdgloop = require('./weirdgloop');

function normalizeName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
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
    let found = null;
    const check = (item) => {
      if (item && item.name && normalizeName(item.name) === normalizeName(l)) {
        found = item.name;
        return true;
      }
      return false;
    };
    if (itemsById instanceof Map) {
      for (const v of itemsById.values()) {
        if (check(v)) break;
      }
    } else if (Array.isArray(itemsById)) {
      for (const v of itemsById) {
        if (check(v)) break;
      }
    }
    return found;
  }
  return null;
}

function getCached(inputTitle) {
  if (!inputTitle) return null;
  return getOne(
    'SELECT input_title, title, page_id, missing, checked_at FROM wiki_titles WHERE input_title = ?',
    [inputTitle]
  );
}

function cacheResult(inputTitle, res) {
  if (!inputTitle) return;
  const missing = res && res.missing ? 1 : 0;
  const title = res && res.title ? res.title : null;
  const pageId = res && (res.page_id != null ? res.page_id : res.pageId != null ? res.pageId : null);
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

function getRequirementWiki(type, label, itemsById) {
  const cand = candidateTitle(type, label, itemsById);
  if (!cand) return null;
  const cached = getCached(cand);
  if (!cached) return null;
  if (cached.missing) return null;
  if (!cached.title) return null;
  return { title: cached.title, page_id: cached.page_id, url: wiki.pageUrl(cached.title) };
}

function attachWiki(requirements, itemsById) {
  const list = Array.isArray(requirements) ? requirements : [];
  return list.map((r) => ({
    type: r && r.type,
    label: r && r.label,
    wiki: r ? getRequirementWiki(r.type, r.label, itemsById) : null
  }));
}

async function loadItemsById() {
  try {
    const mapping = await weirdgloop.getItemMapping();
    return new Map((mapping || []).map((item) => [Number(item.id), item]));
  } catch { /* ignore */
    return new Map();
  }
}

async function resolvePendingTitles() {
  try {
    const titlesSet = new Set();
    const rows = [];
    try { rows.push(...getAll('SELECT requirements FROM methods')); } catch { /* ignore */ }
    try { rows.push(...getAll('SELECT requirements FROM guides')); } catch { /* ignore */ }

    let itemsById = new Map();
    try { itemsById = await loadItemsById(); } catch { /* ignore */ }

    for (const row of rows) {
      let reqs = [];
      try { reqs = JSON.parse(row.requirements || '[]'); } catch { reqs = []; }
      if (!Array.isArray(reqs)) continue;
      for (const req of reqs) {
        const cand = candidateTitle(req && req.type, req && req.label, itemsById);
        if (!cand) continue;
        if (!getCached(cand)) titlesSet.add(cand);
      }
    }

    const pending = [...titlesSet];
    if (pending.length === 0) return;

    const resolved = await wiki.resolveTitles(pending);
    for (const t of pending) {
      const r = resolved instanceof Map ? resolved.get(t) : (resolved && resolved[t]);
      cacheResult(t, r || { missing: true });
    }
  } catch (err) {
    console.log('[wiki-titles] resolution failed, will retry next time:', err && err.message);
  }
}

const resolveTitles = wiki.resolveTitles;

module.exports = {
  candidateTitle,
  getCached,
  cacheResult,
  getRequirementWiki,
  attachWiki,
  loadItemsById,
  resolvePendingTitles,
  resolveTitles,
  resolveTitle: wiki.resolveTitle,
  normalizeName
};
