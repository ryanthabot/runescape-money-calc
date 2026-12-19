import { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  getMethods, getMethod, duplicateMethod, getMethodsHarvestStatus, harvestMethods, getApiErrorMessage
} from '../api';
// The shared codec is a UMD module (CJS + browser global). Vite only converts
// CJS inside node_modules, so this import is for the side effect of evaluating
// it — in the browser it registers itself on `self` as MethodCodec.
import '../../../shared/methodCodec.js';

const MethodCodec = typeof self !== 'undefined' ? self.MethodCodec : undefined;
import { formatGp, formatNumber } from '../money';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import { CoinsIcon } from '../components/icons';
import '../styles/Methods.css';

const PAGE_SIZE = 20;

// Master–detail cap: opening a 9th tab evicts the least-recently-activated one.
const MAX_OPEN_TABS = 8;

// Skills that appear across the seeded methods. "Gathering" is a category,
// not a skill, so it is sent via the category param instead of skill.
const SKILL_OPTIONS = [
  'Fletching',
  'Herblore',
  'Crafting',
  'Summoning',
  'Smithing',
  'Runecrafting',
  'Cooking',
  'Firemaking',
  'Divination',
  'Mining',
  'Woodcutting'
];
const GATHERING_VALUE = 'category:gathering';

// Origin filter -> GET /api/methods?origin=… (wiki = wiki-recipe + wiki-mmg).
const ORIGIN_OPTIONS = [
  { value: 'all', label: 'All sources' },
  { value: 'seed', label: 'Built-in' },
  { value: 'wiki', label: 'Wiki' },
  { value: 'custom', label: 'Mine' }
];

const SOURCE_BADGES = {
  'wiki-recipe': 'wiki recipe',
  'wiki-mmg': 'wiki guide'
};

// Harvest stages reported by /api/methods/harvest-status.
const STAGE_LABELS = {
  recipes: 'wiki recipes',
  mmg: 'money-making guides',
  complete: 'complete'
};

function formatDateTime(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  return isNaN(date.getTime()) ? iso : date.toLocaleString();
}

const SORT_OPTIONS = [
  { value: 'profit_hr', label: 'Profit / hour' },
  { value: 'profit_iter', label: 'Profit / iteration' },
  { value: 'xp_hr', label: 'XP / hour' },
  { value: 'name', label: 'Name' }
];

// List rows carry a tiny provenance dot; the label rides in the title tooltip.
const sourceKind = (method) => {
  if (method.source === 'custom') return 'custom';
  if (SOURCE_BADGES[method.source]) return 'wiki';
  return 'seed';
};

const SOURCE_DOT_LABELS = {
  wiki: 'From the wiki',
  seed: 'Built-in method',
  custom: 'Your method'
};

function toSharePayload(method) {
  return {
    name: method.name,
    description: method.description || '',
    skill: method.skill || '',
    members: !!method.members,
    intensity: method.intensity || '',
    requirements: (method.requirements || []).map((r) => ({ type: r.type, label: r.label })),
    inputs: (method.inputs || []).map((i) => ({ id: i.id, name: i.name, quantity: i.quantity })),
    outputs: (method.outputs || []).map((o) => ({ id: o.id, name: o.name, quantity: o.quantity })),
    base_xp: method.base_xp ?? 0,
    iterations_per_hour: method.iterations_per_hour ?? 0,
    wiki_url: method.wiki_url || ''
  };
}

// navigator.clipboard first, legacy execCommand fallback for older/insecure contexts
async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    console.warn('Clipboard API failed, falling back:', err);
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch (err) {
    console.error('Copy failed:', err);
    return false;
  }
}

const profitClass = (value) =>
  value === null || value === undefined || value === 0
    ? 'trend-neutral'
    : value > 0
      ? 'trend-positive'
      : 'trend-negative';

// A line total exists only when the backend priced the entry; an unknown
// price stays missing (—) rather than folding in as 0 gp (issue 243).
const lineTotal = (item) => (item.total != null ? item.total : null);

// Sum over known line totals; null when any entry is unpriced, so list
// totals and the detail math inherit the missing marker instead of a
// folded sum.
const listTotal = (items) => {
  const entries = items || [];
  return entries.some((item) => lineTotal(item) == null)
    ? null
    : entries.reduce((sum, item) => sum + lineTotal(item), 0);
};

function Methods() {
  const [searchParams] = useSearchParams();
  const [methods, setMethods] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [deepLinkError, setDeepLinkError] = useState(null);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [skill, setSkill] = useState('all');
  const [members, setMembers] = useState('all');
  const [origin, setOrigin] = useState('all');
  const [sort, setSort] = useState('profit_hr');
  const [direction, setDirection] = useState('desc');
  const [offset, setOffset] = useState(0);

  // Detail tabs: one per OPEN method, in open order. lastActivated drives the
  // eviction cap without shuffling tabs around when the user re-activates one.
  const [openTabs, setOpenTabs] = useState([]);
  const [activeTabId, setActiveTabId] = useState(null);

  const [shareCode, setShareCode] = useState(null);
  const [copied, setCopied] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState(null);
  const [actionMessage, setActionMessage] = useState(null);

  // Wiki harvest: it runs only when POST /api/methods/harvest starts it (the
  // button below; the backend's startup refresh is the other trigger) — reads
  // never start one. The UI tracks progress and refreshes the list when it
  // lands.
  const [harvestRunning, setHarvestRunning] = useState(false);
  const [harvestProgress, setHarvestProgress] = useState(null);
  const [harvestError, setHarvestError] = useState(null);
  const [lastHarvest, setLastHarvest] = useState(null);

  const detailPaneRef = useRef(null);
  const tablistRef = useRef(null);
  const mouseInsideDetailRef = useRef(false);

  // Debounce the search box by 300ms before it hits the API.
  // A new search always lands back on the first page.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const fetchMethods = useCallback(async () => {
    try {
      setLoading(true);
      const params = { sort, direction, limit: PAGE_SIZE, offset };
      if (search) params.search = search;
      if (skill === GATHERING_VALUE) params.category = 'gathering';
      else if (skill !== 'all') params.skill = skill;
      if (members !== 'all') params.members = members;
      if (origin !== 'all') params.origin = origin;
      const response = await getMethods(params);
      setMethods(response.data.methods || []);
      setTotal(response.data.total || 0);
      setError(null);
    } catch (err) {
      console.error('Fetch error:', err);
      setError(getApiErrorMessage(err, 'Failed to load methods'));
    } finally {
      setLoading(false);
    }
  }, [search, skill, members, origin, sort, direction, offset]);

  useEffect(() => {
    fetchMethods();
  }, [fetchMethods]);

  // On mount, pick up an already-running wiki harvest (and the last stamp).
  useEffect(() => {
    let cancelled = false;
    getMethodsHarvestStatus()
      .then((response) => {
        if (cancelled) return;
        const status = response.data || {};
        if (status.last_harvest) setLastHarvest(status.last_harvest);
        if (status.status === 'running') {
          setHarvestProgress(status);
          setHarvestRunning(true);
        }
      })
      .catch(() => { /* progress is cosmetic; ignore transient failures */ });
    return () => { cancelled = true; };
  }, []);

  // Poll harvest-status every 5s while a harvest runs; on completion, reload
  // the list once so the wiki methods flood in without a manual refresh.
  useEffect(() => {
    if (!harvestRunning) return undefined;
    const interval = setInterval(async () => {
      try {
        const response = await getMethodsHarvestStatus();
        const status = response.data || {};
        setHarvestProgress(status);
        if (status.status === 'running') return;
        setHarvestRunning(false);
        setHarvestError(
          status.status === 'error' ? 'Wiki method harvest failed — try again in a moment.' : null
        );
        if (status.last_harvest) setLastHarvest(status.last_harvest);
        if (offset !== 0) {
          setOffset(0);
        } else {
          fetchMethods();
        }
      } catch {
        // Keep polling; a single failed status check isn't fatal.
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [harvestRunning, fetchMethods, offset]);

  // On-demand wiki import. Reads never start a harvest (the backend serves
  // what is on disk), so this button is the page's only trigger besides the
  // startup refresh. A 409 means a harvest is already running elsewhere —
  // watch it instead of erroring.
  const handleHarvest = async () => {
    setHarvestError(null);
    try {
      await harvestMethods();
      setHarvestRunning(true);
    } catch (err) {
      if (err.response?.status === 409) {
        setHarvestRunning(true);
      } else {
        setHarvestError(getApiErrorMessage(err, 'Failed to start wiki method harvest.'));
      }
    }
  };

  // List refreshes/re-sorts must not close tabs: refresh their data in place
  // and keep the last-known copy for methods no longer on the current page.
  useEffect(() => {
    setOpenTabs((prev) => prev.map((tab) => {
      const fresh = methods.find((m) => m.id === tab.id);
      return fresh ? { ...tab, method: fresh } : tab;
    }));
  }, [methods]);

  // Any filter change should land back on the first page.
  const resetPage = (setter) => (value) => {
    setter(value);
    setOffset(0);
  };

  const openMethod = useCallback((method) => {
    setOpenTabs((prev) => {
      const now = Date.now();
      if (prev.some((tab) => tab.id === method.id)) {
        // Already open: refresh its copy from the row and bump its recency.
        return prev.map((tab) =>
          tab.id === method.id ? { ...tab, method, lastActivated: now } : tab
        );
      }
      const next = [...prev, { id: method.id, method, lastActivated: now }];
      // Cap: drop the least-recently-activated tab when exceeding the cap.
      while (next.length > MAX_OPEN_TABS) {
        let oldest = 0;
        for (let i = 1; i < next.length; i += 1) {
          if (next[i].lastActivated < next[oldest].lastActivated) oldest = i;
        }
        next.splice(oldest, 1);
      }
      return next;
    });
    setActiveTabId(method.id);
  }, []);

  // Deep link: /methods?method=<id> opens that method as the active tab even
  // when it is not on the current list page. The effect only runs when the
  // parameter changes, so closing the tab does not reopen it.
  const methodParam = searchParams.get('method');
  useEffect(() => {
    if (!methodParam) return undefined;
    const id = Number(methodParam);
    if (!Number.isInteger(id) || id <= 0) {
      setDeepLinkError('Method not found.');
      return undefined;
    }
    let cancelled = false;
    getMethod(id)
      .then((response) => {
        if (cancelled) return;
        setDeepLinkError(null);
        openMethod(response.data.method);
      })
      .catch((err) => {
        if (!cancelled) setDeepLinkError(getApiErrorMessage(err, 'Method not found.'));
      });
    return () => { cancelled = true; };
  }, [methodParam, openMethod]);

  const activateTab = useCallback((id) => {
    const now = Date.now();
    setActiveTabId(id);
    setOpenTabs((prev) =>
      prev.map((tab) => (tab.id === id ? { ...tab, lastActivated: now } : tab))
    );
  }, []);

  const closeTab = useCallback((id) => {
    const idx = openTabs.findIndex((tab) => tab.id === id);
    if (idx === -1) return;
    const remaining = openTabs.filter((tab) => tab.id !== id);
    setOpenTabs(remaining);
    // If the closed tab was active, hand off to the neighbor that slides
    // into its slot (next tab, else the previous one, else the empty state).
    if (activeTabId === id) {
      setActiveTabId(remaining.length ? remaining[Math.min(idx, remaining.length - 1)].id : null);
    }
    if (shareCode && shareCode.id === id) {
      setShareCode(null);
      setCopied(false);
    }
  }, [openTabs, activeTabId, shareCode]);

  // Esc closes the active tab, but only when the detail pane is involved
  // (focus or mouse inside it) and no text field owns the keystroke.
  useEffect(() => {
    if (!activeTabId) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      const pane = detailPaneRef.current;
      if (!pane) return;
      const inside = pane.contains(document.activeElement) || mouseInsideDetailRef.current;
      if (!inside) return;
      const el = e.target;
      const tag = el && el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el && el.isContentEditable)) {
        return;
      }
      closeTab(activeTabId);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId, closeTab]);

  // Arrow keys roam the tablist (roving tabindex: only the active tab tabs in).
  const handleTablistKeyDown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (openTabs.length < 2) return;
    const delta = e.key === 'ArrowLeft' ? -1 : 1;
    const idx = openTabs.findIndex((tab) => tab.id === activeTabId);
    const nextTab = openTabs[(idx + delta + openTabs.length) % openTabs.length];
    activateTab(nextTab.id);
    const el = tablistRef.current?.querySelector(`[data-tab-id="${nextTab.id}"]`);
    if (el) el.focus();
  };

  const handleDuplicate = async (method) => {
    if (duplicatingId) return;
    try {
      setDuplicatingId(method.id);
      setActionMessage(null);
      const response = await duplicateMethod(method.id);
      setActionMessage({
        type: 'success',
        text: `Duplicated "${method.name}" as "${response.data.method.name}". Open My Methods to edit it.`
      });
    } catch (err) {
      console.error('Duplicate error:', err);
      setActionMessage({
        type: 'error',
        text: getApiErrorMessage(err, 'Failed to duplicate method')
      });
    } finally {
      setDuplicatingId(null);
    }
  };

  const handleShare = (method) => {
    setCopied(false);
    try {
      const url = MethodCodec.buildShareUrl(toSharePayload(method), window.location.origin);
      setShareCode({ id: method.id, url });
    } catch (err) {
      console.error('Share encode error:', err);
      setActionMessage({
        type: 'error',
        text: err.message || 'Failed to build the share link'
      });
    }
  };

  const handleCopyShare = async () => {
    if (!shareCode) return;
    const ok = await copyToClipboard(shareCode.url);
    setCopied(ok);
    if (!ok) {
      setActionMessage({
        type: 'error',
        text: 'Could not access the clipboard — select the link and copy it manually.'
      });
    }
  };

  const renderIoTable = (label, items) => (
    <div className="io-block">
      <h4>{label} ({items.length})</h4>
      {items.length === 0 ? (
        <p className="io-empty">None</p>
      ) : (
        <table className="io-table">
          <thead>
            <tr>
              <th>Item</th>
              <th className="io-num">Qty</th>
              <th className="io-num">Unit price</th>
              <th className="io-num">Total</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  {item.wiki_url ? (
                    <WikiLink href={item.wiki_url} label={item.name} />
                  ) : (
                    item.name
                  )}
                </td>
                <td className="io-num">{formatNumber(item.quantity)}</td>
                <td className="io-num">{formatGp(item.price)}</td>
                <td className="io-num">{formatGp(lineTotal(item))}</td>
              </tr>
            ))}
            <tr className="io-total-row">
              <td colSpan="3">{label} total</td>
              <td className="io-num">{formatGp(listTotal(items))}</td>
            </tr>
          </tbody>
        </table>
      )}
    </div>
  );

  const renderDetail = (method) => {
    const inputsTotal = listTotal(method.inputs);
    const outputsTotal = listTotal(method.outputs);
    // Missing on either side stays missing: null - null is 0 in JS, which
    // would present an exact profit built on unknown prices.
    const perIteration =
      outputsTotal != null && inputsTotal != null ? outputsTotal - inputsTotal : null;

  return (
    <div className="method-detail" key={method.id}>
      <div className="detail-header">
          <h3 className="detail-title">{method.name}</h3>
          <div className="detail-badges">
            {method.skill && <span className="skill-badge">{method.skill}</span>}
            {method.intensity && (
              <span className="intensity-badge">Intensity: {method.intensity}</span>
            )}
            <span className={`access-tag ${method.members ? 'members' : 'f2p'}`}>
              {method.members ? 'Members' : 'F2P'}
            </span>
            {method.source && SOURCE_BADGES[method.source] && (
              <span className="source-tag source-tag-wiki">
                {SOURCE_BADGES[method.source]}
              </span>
            )}
            {method.source === 'custom' && <span className="source-tag">custom</span>}
          </div>
        </div>

        {method.description && <p className="method-description">{method.description}</p>}

        <div className="detail-columns">
          {renderIoTable('Inputs', method.inputs || [])}
          {renderIoTable('Outputs', method.outputs || [])}
        </div>

        <div className="math-breakdown">
          <div className="math-row">
            <span>Σ outputs − Σ inputs = profit per iteration:</span>
            <span className={profitClass(perIteration)}>
              {formatGp(outputsTotal)} − {formatGp(inputsTotal)} ={' '}
              {formatGp(perIteration)}
            </span>
          </div>
          {method.iterations_per_hour ? (
            <div className="math-row">
              <span>× {formatNumber(method.iterations_per_hour)} iterations/hr:</span>
              {/* The backend figure only: recomputing from the entries would
                  fold unknown prices in as 0 and show an exact lie. */}
              <span className={profitClass(method.profitPerHour)}>
                {formatGp(method.profitPerHour)}/hr
              </span>
            </div>
          ) : (
            <div className="math-row">
              <span>Iterations per hour:</span>
              <span className="trend-neutral">not set</span>
            </div>
          )}
          {method.xpPerHour !== null && method.xpPerHour !== undefined && (
            <div className="math-row">
              <span>XP per hour:</span>
              <span className="trend-neutral">{formatNumber(method.xpPerHour)} xp/hr</span>
            </div>
          )}
          {method.stated_profit ? (
            <div className="math-row math-row-wiki">
              <span>Wiki estimate (their prices, last update):</span>
              <span className="trend-neutral">{formatGp(method.stated_profit)}/hr</span>
            </div>
          ) : null}
        </div>

        {(method.requirements || []).length > 0 && (
          <div className="detail-section">
            <h4>Requirements</h4>
            <div className="requirement-chips">
              {method.requirements.map((req, index) => (
                <span key={index} className="requirement-chip">
                  <span className="requirement-type">{req.type}</span>{' '}
                  {req.wiki ? (
                    <WikiLink href={req.wiki.url} label={req.label} />
                  ) : (
                    req.label
                  )}
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="method-actions">
          <button
            className="primary-btn"
            onClick={() => handleDuplicate(method)}
            disabled={duplicatingId === method.id}
          >
            {duplicatingId === method.id ? 'Duplicating...' : 'Duplicate to My Methods'}
          </button>
          <button className="secondary-btn" onClick={() => handleShare(method)}>
            Share
          </button>
          {method.source === 'custom' && (
            <Link to="/my-methods" className="secondary-btn link-btn">
              Edit in My Methods
            </Link>
          )}
          {method.wiki_url && (
            <WikiLink href={method.wiki_url} className="secondary-btn link-btn" />
          )}
        </div>

        {shareCode && shareCode.id === method.id && (
          <div className="share-box">
            <input type="text" readOnly value={shareCode.url} onFocus={(e) => e.target.select()} />
            <button className="secondary-btn" onClick={handleCopyShare}>
              Copy
            </button>
            {copied && <span className="copied-flag" role="status" aria-live="polite">Copied!</span>}
          </div>
        )}
      </div>
    );
  };

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE_SIZE, total);

  const subtitle =
    origin === 'wiki'
      ? `${formatNumber(total)} wiki methods — recipes and money-making guides from runescape.wiki`
      : origin === 'seed'
        ? `${formatNumber(total)} built-in methods`
        : origin === 'custom'
          ? `${formatNumber(total)} of your methods`
          : null;

  const importedTotal =
    (harvestProgress?.imported_recipes || 0) + (harvestProgress?.imported_mmg || 0);

  const openTabIds = new Set(openTabs.map((tab) => tab.id));
  const activeTab = openTabs.find((tab) => tab.id === activeTabId) || null;

  return (
    <div className="methods-page">
      <h2 className="page-title">Methods</h2>
      <WikiAttribution />
      {subtitle && (
        <p className="methods-subtitle" aria-live="polite">
          {subtitle}
        </p>
      )}

      {harvestRunning && (
        <div className="harvest-progress" role="status">
          <div className="loading-spinner harvest-spinner"></div>
          <span>
            Harvesting wiki methods… stage: {STAGE_LABELS[harvestProgress?.stage] || 'starting'} (
            {formatNumber(importedTotal)} imported)
          </span>
          <button type="button" className="secondary-btn harvest-refresh" onClick={fetchMethods}>
            Refresh list
          </button>
        </div>
      )}
      {harvestError && <div className="error-message" role="alert" aria-live="assertive">{harvestError}</div>}
      <div className="methods-harvest-row">
        {lastHarvest && (
          <p className="methods-last-harvest">Last harvested: {formatDateTime(lastHarvest)}</p>
        )}
        <button
          type="button"
          className="secondary-btn methods-harvest-btn"
          onClick={handleHarvest}
          disabled={harvestRunning}
        >
          Harvest from wiki
        </button>
      </div>

      <div className="methods-toolbar">
        <input
          type="text"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search methods..."
          className="toolbar-search"
          aria-label="Search methods"
        />
        <select
          value={origin}
          onChange={(e) => resetPage(setOrigin)(e.target.value)}
          aria-label="Filter by source"
        >
          {ORIGIN_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          value={skill}
          onChange={(e) => resetPage(setSkill)(e.target.value)}
          aria-label="Filter by skill"
        >
          <option value="all">All skills</option>
          {SKILL_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
          <option value={GATHERING_VALUE}>Gathering (category)</option>
        </select>
        <select
          value={members}
          onChange={(e) => resetPage(setMembers)(e.target.value)}
          aria-label="Filter by membership"
        >
          <option value="all">All (F2P + Members)</option>
          <option value="f2p">Free-to-play</option>
          <option value="members">Members</option>
        </select>
        <select
          value={sort}
          onChange={(e) => resetPage(setSort)(e.target.value)}
          aria-label="Sort by"
        >
          {SORT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <button
          className="direction-btn"
          onClick={() => resetPage(setDirection)(direction === 'desc' ? 'asc' : 'desc')}
          title={direction === 'desc' ? 'Descending' : 'Ascending'}
        >
          {direction === 'desc' ? '↓ Desc' : '↑ Asc'}
        </button>
      </div>

      {actionMessage && (
        <div className={actionMessage.type === 'success' ? 'success-message' : 'error-message'} role={actionMessage.type === 'success' ? 'status' : 'alert'} aria-live={actionMessage.type === 'success' ? 'polite' : 'assertive'}>
          {actionMessage.text}
        </div>
      )}
      {error && <div className="error-message" role="alert" aria-live="assertive">{error}</div>}
      {deepLinkError && <div className="error-message" role="alert" aria-live="assertive">{deepLinkError}</div>}

      {loading ? (
        <SkeletonList rows={6} label="Loading methods" />
      ) : methods.length === 0 && !error ? (
        <EmptyState
          icon={CoinsIcon}
          title="No methods match these filters"
          hint="Try clearing the search or picking a different skill."
        />
      ) : (
        <div className="methods-layout">
          <section className="methods-list-pane" aria-label="Methods list">
            <ul className="methods-list">
              {methods.map((method) => {
                const kind = sourceKind(method);
                const isOpen = openTabIds.has(method.id);
                const isActive = activeTabId === method.id;
                return (
                  <li key={method.id}>
                    <button
                      type="button"
                      className={`method-row${isActive ? ' active' : ''}${isOpen ? ' open' : ''}`}
                      onClick={() => openMethod(method)}
                      aria-current={isActive ? 'true' : undefined}
                      title={method.name}
                    >
                      <span
                        className={`source-dot source-dot-${kind}`}
                        aria-hidden="true"
                        title={SOURCE_DOT_LABELS[kind]}
                      ></span>
                      <span className="method-row-main">
                        <span className="method-row-name">{method.name}</span>
                        <span className="method-row-values">
                          IN {formatGp(listTotal(method.inputs), { compact: true })} → OUT{' '}
                          {formatGp(listTotal(method.outputs), { compact: true })}
                        </span>
                      </span>
                      <span className={`method-row-profit ${profitClass(method.profitPerHour)}`}>
                        {method.profitPerHour === null || method.profitPerHour === undefined
                          ? '—'
                          : `${formatGp(method.profitPerHour, { compact: true })}/hr`}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="methods-pagination">
              <button
                className="secondary-btn"
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                disabled={offset === 0}
              >
                ← Prev
              </button>
              <span className="pagination-info">
                Showing {pageStart}–{pageEnd} of {total}
              </span>
              <button
                className="secondary-btn"
                onClick={() => setOffset(offset + PAGE_SIZE)}
                disabled={offset + PAGE_SIZE >= total}
              >
                Next →
              </button>
            </div>
          </section>

          <section
            className="detail-pane"
            ref={detailPaneRef}
            onMouseEnter={() => { mouseInsideDetailRef.current = true; }}
            onMouseLeave={() => { mouseInsideDetailRef.current = false; }}
            aria-label="Method detail"
          >
            {openTabs.length === 0 ? (
              <div className="detail-empty">
                <EmptyState
                  icon={CoinsIcon}
                  title="Nothing open yet"
                  hint="Click a method to open it here — open several to compare side by side."
                />
              </div>
            ) : (
              <>
                <div
                  className="detail-tabs"
                  role="tablist"
                  aria-label="Open methods"
                  ref={tablistRef}
                  onKeyDown={handleTablistKeyDown}
                >
                  {openTabs.map((tab) => (
                    <div
                      key={tab.id}
                      role="tab"
                      data-tab-id={tab.id}
                      id={`method-tab-${tab.id}`}
                      aria-selected={tab.id === activeTabId}
                      aria-controls="method-detail-panel"
                      tabIndex={tab.id === activeTabId ? 0 : -1}
                      className={`detail-tab${tab.id === activeTabId ? ' active' : ''}`}
                      onClick={() => activateTab(tab.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          activateTab(tab.id);
                        }
                      }}
                      title={tab.method.name}
                    >
                      <span className="detail-tab-name">{tab.method.name}</span>
                      <button
                        type="button"
                        className="detail-tab-close"
                        aria-label={`Close ${tab.method.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(tab.id);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                <div
                  className="detail-body"
                  role="tabpanel"
                  id="method-detail-panel"
                  aria-labelledby={activeTab ? `method-tab-${activeTab.id}` : undefined}
                  tabIndex={-1}
                >
                  {activeTab && renderDetail(activeTab.method)}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export default Methods;
