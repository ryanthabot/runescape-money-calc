import { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  getMethods, getMethod, duplicateMethod, getMethodsHarvestStatus, getApiErrorMessage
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

const lineTotal = (item) => item.total ?? (item.price || 0) * (item.quantity || 0);

const listTotal = (items) => (items || []).reduce((sum, item) => sum + lineTotal(item), 0);

function Methods() {
  const [searchParams] = useSearchParams();
  const [methods, setMethods] = useState([]);
  const [total, setTotal] = useState(0);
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
  // Bumped to repeat the current query in place (harvest finished, Refresh).
  const [refreshToken, setRefreshToken] = useState(0);

  // A new query starts a new generation during render, so the list's loading
  // state is there on its first render and a late answer for the previous
  // query is never shown.
  const queryKey = JSON.stringify([search, skill, members, origin, sort, direction]);
  const [query, setQuery] = useState({ key: queryKey, generation: 0 });
  if (query.key !== queryKey) {
    setQuery({ key: queryKey, generation: query.generation + 1 });
    setOffset(0);
  }
  const requestKey = `${query.generation}#${refreshToken}#${offset}`;
  const [loadedKey, setLoadedKey] = useState(null);
  const pending = loadedKey !== requestKey;
  const loading = pending;
  const shownError = pending ? null : error;

  // Detail tabs: one per OPEN method, in open order. lastActivated drives the
  // eviction cap without shuffling tabs around when the user re-activates one.
  const [openTabs, setOpenTabs] = useState([]);
  const [activeTabId, setActiveTabId] = useState(null);

  const [shareCode, setShareCode] = useState(null);
  const [copied, setCopied] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState(null);
  const [actionMessage, setActionMessage] = useState(null);

  // Wiki harvest: the backend auto-starts it when wiki methods are missing —
  // the UI only tracks progress and refreshes the list when it lands.
  const [harvestRunning, setHarvestRunning] = useState(false);
  const [harvestProgress, setHarvestProgress] = useState(null);
  const [harvestError, setHarvestError] = useState(null);
  const [lastHarvest, setLastHarvest] = useState(null);

  const detailPaneRef = useRef(null);
  const tablistRef = useRef(null);
  const mouseInsideDetailRef = useRef(false);
  const fetchRef = useRef(0);

  // Debounce the search box by 300ms before it hits the API.
  // A new search always lands back on the first page.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const requestId = ++fetchRef.current;
    const params = { sort, direction, limit: PAGE_SIZE, offset };
    if (search) params.search = search;
    if (skill === GATHERING_VALUE) params.category = 'gathering';
    else if (skill !== 'all') params.skill = skill;
    if (members !== 'all') params.members = members;
    if (origin !== 'all') params.origin = origin;
    getMethods(params)
      .then((response) => {
        if (requestId !== fetchRef.current) return;
        const rows = response.data.methods || [];
        setMethods(rows);
        setTotal(response.data.total || 0);
        setError(null);
        // List refreshes/re-sorts must not close tabs: refresh their data in
        // place and keep the last-known copy for methods no longer on the
        // current page.
        setOpenTabs((prev) => prev.map((tab) => {
          const fresh = rows.find((m) => m.id === tab.id);
          return fresh ? { ...tab, method: fresh } : tab;
        }));
      })
      .catch((err) => {
        if (requestId !== fetchRef.current) return;
        console.error('Fetch error:', err);
        setError(getApiErrorMessage(err, 'Failed to load methods'));
      })
      .finally(() => {
        if (requestId !== fetchRef.current) return;
        setLoadedKey(requestKey);
      });
  }, [requestKey, offset, search, skill, members, origin, sort, direction]);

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
        setOffset(0);
        setRefreshToken((token) => token + 1);
      } catch {
        // Keep polling; a single failed status check isn't fatal.
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [harvestRunning]);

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
  // when it is not on the current list page. The parameter is handled during
  // render (the error for a malformed one included), and the request below
  // only runs for a valid id, so closing the tab does not reopen it.
  const methodParam = searchParams.get('method');
  const parsedMethodId = Number(methodParam);
  const methodParamId =
    methodParam && Number.isInteger(parsedMethodId) && parsedMethodId > 0 ? parsedMethodId : null;
  const [handledMethodParam, setHandledMethodParam] = useState(undefined);
  if (handledMethodParam !== methodParam) {
    setHandledMethodParam(methodParam);
    setDeepLinkError(methodParam && methodParamId === null ? 'Method not found.' : null);
  }
  useEffect(() => {
    if (methodParamId === null) return undefined;
    let cancelled = false;
    getMethod(methodParamId)
      .then((response) => {
        if (cancelled) return;
        setDeepLinkError(null);
        openMethod(response.data.method);
      })
      .catch((err) => {
        if (!cancelled) setDeepLinkError(getApiErrorMessage(err, 'Method not found.'));
      });
    return () => { cancelled = true; };
  }, [methodParamId, openMethod]);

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
                <td>{item.name}</td>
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
    const perIteration = outputsTotal - inputsTotal;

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
              <span>× {method.iterations_per_hour.toLocaleString()} iterations/hr:</span>
              <span className={profitClass(method.profitPerHour ?? perIteration * method.iterations_per_hour)}>
                {formatGp(method.profitPerHour ?? perIteration * method.iterations_per_hour)}/hr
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
                  <span className="requirement-type">{req.type}</span> {req.label}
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
            {copied && <span className="copied-flag">Copied!</span>}
          </div>
        )}
      </div>
    );
  };

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE_SIZE, total);

  const subtitle =
    origin === 'wiki'
      ? `${total.toLocaleString()} wiki methods — recipes and money-making guides from runescape.wiki`
      : origin === 'seed'
        ? `${total.toLocaleString()} built-in methods`
        : origin === 'custom'
          ? `${total.toLocaleString()} of your methods`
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
            {importedTotal.toLocaleString()} imported)
          </span>
          <button type="button" className="secondary-btn harvest-refresh" onClick={() => setRefreshToken((token) => token + 1)}>
            Refresh list
          </button>
        </div>
      )}
      {harvestError && <div className="error-message">{harvestError}</div>}
      {!harvestRunning && lastHarvest && (
        <p className="methods-last-harvest">Last harvested: {formatDateTime(lastHarvest)}</p>
      )}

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
        <div className={actionMessage.type === 'success' ? 'success-message' : 'error-message'}>
          {actionMessage.text}
        </div>
      )}
      {shownError && <div className="error-message">{shownError}</div>}
      {deepLinkError && <div className="error-message">{deepLinkError}</div>}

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
