import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  getGuides, getGuide, syncGuides, getGuidesSyncStatus,
  updateGuide, refreshGuide, duplicateGuide, resetGuide, deleteGuide,
  getApiErrorMessage
} from '../api';
import { formatGp } from '../money';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import { BookIcon, SearchXIcon } from '../components/icons';
import '../styles/Guides.css';

const PAGE_SIZE = 20;

function formatDateTime(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  return isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function membersLabel(members) {
  if (members === null || members === undefined) return 'Unknown';
  return members ? 'Members' : 'Free';
}

function GuideTags({ guide }) {
  return (
    <span className="guide-tags">
      {guide.category && <span className="badge badge-category">{guide.category}</span>}
      {guide.members !== null && guide.members !== undefined && (
        <span className={`badge ${guide.members ? 'badge-members' : 'badge-free'}`}>
          {membersLabel(guide.members)}
        </span>
      )}
      {guide.is_modified && <span className="badge badge-modified">modified</span>}
      {guide.origin === 'copy' && <span className="badge badge-copy">copy</span>}
    </span>
  );
}

function Guides() {
  const [searchParams] = useSearchParams();

  // List state
  const [guides, setGuides] = useState([]);
  const [total, setTotal] = useState(0);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState(null);

  // Toolbar state
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [category, setCategory] = useState('');
  const [categories, setCategories] = useState([]);
  const [sort, setSort] = useState('profit_hr_stated');
  const [offset, setOffset] = useState(0);
  // Bumped to repeat the current query in place (sync finished, Duplicate).
  const [refreshToken, setRefreshToken] = useState(0);

  // A new query starts a new generation during render, so the list's loading
  // state is there on its first render and a late answer for the previous
  // query is never shown.
  const queryKey = JSON.stringify([debouncedSearch, category, sort]);
  const [query, setQuery] = useState({ key: queryKey, generation: 0 });
  if (query.key !== queryKey) {
    setQuery({ key: queryKey, generation: query.generation + 1 });
    setOffset(0);
  }
  const requestKey = `${query.generation}#${refreshToken}#${offset}`;
  const [loadedKey, setLoadedKey] = useState(null);
  const fetchRef = useRef(0);
  const pending = loadedKey !== requestKey;
  const loading = pending;
  const shownError = pending ? null : error;

  // Sync state
  const [syncActive, setSyncActive] = useState(false);
  const [syncProgress, setSyncProgress] = useState({ synced: 0, total: 0 });
  const [lastSync, setLastSync] = useState(null);
  const [syncError, setSyncError] = useState(null);

  // Detail state
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [actionSuccess, setActionSuccess] = useState(null);
  const [lastCopy, setLastCopy] = useState(null);
  const [busyAction, setBusyAction] = useState(null);

  // Edit form state
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', category: '', members: '', profit: '', description: '' });
  const [formRequirements, setFormRequirements] = useState([]);
  const [saving, setSaving] = useState(false);

  // Inline confirmations
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const requestId = ++fetchRef.current;
    const params = { sort, limit: PAGE_SIZE, offset };
    if (debouncedSearch.trim()) params.search = debouncedSearch.trim();
    if (category) params.category = category;
    getGuides(params)
      .then((response) => {
        if (requestId !== fetchRef.current) return;
        const data = response.data || {};
        const rows = data.guides || [];
        setGuides(rows);
        setTotal(data.total || 0);
        if (data.syncing) setSyncActive(true);
        // Accumulate categories seen across fetches; a set that only grows
        // keeps the selected option in the list after filtering narrows the
        // results.
        setCategories((prev) => {
          const merged = new Set(prev);
          rows.forEach((g) => { if (g.category) merged.add(g.category); });
          return [...merged].sort();
        });
        setError(null);
      })
      .catch((err) => {
        if (requestId !== fetchRef.current) return;
        console.error('Fetch error:', err);
        setError(getApiErrorMessage(err, 'Failed to load guides'));
      })
      .finally(() => {
        if (requestId !== fetchRef.current) return;
        setLoadedKey(requestKey);
        setLoadedOnce(true);
      });
  }, [requestKey, offset, debouncedSearch, category, sort]);

  // Debounced search: new text resets to the first page in the same batch so
  // only one list fetch fires.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // On mount, pick up an already-running sync (and the last-sync stamp).
  useEffect(() => {
    let cancelled = false;
    getGuidesSyncStatus()
      .then(response => {
        if (cancelled) return;
        const status = response.data || {};
        if (status.last_sync) setLastSync(status.last_sync);
        if (status.status === 'syncing') {
          setSyncActive(true);
          setSyncProgress({ synced: status.synced || 0, total: status.total || 0 });
        }
      })
      .catch(() => { /* status is cosmetic; ignore transient failures */ });
    return () => { cancelled = true; };
  }, []);

  // Poll sync-status every 2s while a sync runs; on completion, reload page 1.
  useEffect(() => {
    if (!syncActive) return;
    const interval = setInterval(async () => {
      try {
        const response = await getGuidesSyncStatus();
        const status = response.data || {};
        setSyncProgress({ synced: status.synced || 0, total: status.total || 0 });
        if (status.status !== 'syncing') {
          setSyncActive(false);
          setSyncError(status.status === 'error' ? 'Guide sync failed — try again in a moment.' : null);
          if (status.last_sync) setLastSync(status.last_sync);
          setOffset(0);
          setRefreshToken((token) => token + 1);
        }
      } catch {
        // Keep polling; a single failed status check isn't fatal.
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [syncActive]);

  const handleSync = async () => {
    setSyncError(null);
    try {
      await syncGuides();
      setSyncProgress({ synced: 0, total: 0 });
      setSyncActive(true);
    } catch (err) {
      if (err.response?.status === 409) {
        // A sync is already running — watch it instead of erroring.
        setSyncActive(true);
      } else {
        setSyncError(getApiErrorMessage(err, 'Failed to start guide sync.'));
      }
    }
  };

  const clearDetailFeedback = () => {
    setActionError(null);
    setActionSuccess(null);
    setLastCopy(null);
    setConfirmReset(false);
    setConfirmDelete(false);
    setEditing(false);
  };

  const openGuide = useCallback(async (id) => {
    setSelectedId(id);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    clearDetailFeedback();
    try {
      const response = await getGuide(id);
      setDetail(response.data);
    } catch (err) {
      console.error('Guide fetch error:', err);
      setDetailError(getApiErrorMessage(err, 'Failed to load guide.'));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  // Deep link: /guides?guide=<id> opens that guide on load (and on refresh).
  // The parameter is handled during render (the error for a malformed one
  // included), and the request below only runs for a valid id, so closing the
  // detail does not reopen it.
  const guideParam = searchParams.get('guide');
  const parsedGuideId = Number(guideParam);
  const guideParamId =
    guideParam && Number.isInteger(parsedGuideId) && parsedGuideId > 0 ? parsedGuideId : null;
  const [handledGuideParam, setHandledGuideParam] = useState(undefined);
  if (handledGuideParam !== guideParam) {
    setHandledGuideParam(guideParam);
    if (guideParamId !== null) setSelectedId(guideParamId);
    setDetail(null);
    setDetailError(guideParam && guideParamId === null ? 'Guide not found.' : null);
    setDetailLoading(Boolean(guideParamId));
    setActionError(null);
    setActionSuccess(null);
    setLastCopy(null);
    setConfirmReset(false);
    setConfirmDelete(false);
    setEditing(false);
  }
  useEffect(() => {
    if (guideParamId === null) return undefined;
    let cancelled = false;
    getGuide(guideParamId)
      .then((response) => {
        if (cancelled) return;
        setDetail(response.data);
        setDetailError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setDetailError(getApiErrorMessage(err, 'Failed to load guide.'));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => { cancelled = true; };
  }, [guideParamId]);

  // Keep the list card in sync with mutations made from the detail panel.
  const replaceInList = (guide) => {
    setGuides(prev => prev.map(g => (g.id === guide.id ? guide : g)));
  };

  const startEditing = () => {
    setActionError(null);
    setActionSuccess(null);
    setLastCopy(null);
    setForm({
      name: detail.name || '',
      category: detail.category || '',
      members: detail.members === null || detail.members === undefined ? '' : String(Boolean(detail.members)),
      profit: detail.profit_per_hour_stated ?? '',
      description: detail.description || ''
    });
    setFormRequirements(
      (detail.requirements || []).map(r => ({ type: r.type || '', label: r.label || '' }))
    );
    setEditing(true);
  };

  const updateRequirement = (index, field, value) => {
    setFormRequirements(prev => prev.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
  };

  const handleSaveEdit = async () => {
    if (saving) return;
    if (!form.name.trim()) {
      setActionError('Name is required');
      return;
    }
    const profit = form.profit === '' ? null : Number(form.profit);
    if (profit !== null && !Number.isFinite(profit)) {
      setActionError('Profit per hour must be a number');
      return;
    }
    const requirements = formRequirements
      .map(r => ({ type: r.type.trim(), label: r.label.trim() }))
      .filter(r => r.type && r.label);

    try {
      setSaving(true);
      setActionError(null);
      const response = await updateGuide(detail.id, {
        name: form.name.trim(),
        category: form.category.trim() || null,
        members: form.members === '' ? null : form.members === 'true',
        profit_per_hour_stated: profit,
        description: form.description.trim() || null,
        requirements
      });
      setDetail(response.data.guide);
      replaceInList(response.data.guide);
      setEditing(false);
      setActionSuccess('Guide updated.');
    } catch (err) {
      console.error('Update error:', err);
      setActionError(getApiErrorMessage(err, 'Failed to update guide.'));
    } finally {
      setSaving(false);
    }
  };

  const handleRefresh = async () => {
    if (busyAction) return;
    try {
      setBusyAction('refresh');
      clearDetailFeedback();
      const wasModified = detail.is_modified;
      const response = await refreshGuide(detail.id);
      setDetail(response.data.guide);
      replaceInList(response.data.guide);
      setActionSuccess(
        wasModified
          ? 'Wiki updated — your edits were kept.'
          : response.data.message || 'Guide refreshed from the wiki.'
      );
    } catch (err) {
      console.error('Refresh error:', err);
      setActionError(getApiErrorMessage(err, 'Failed to refresh guide.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleReset = async () => {
    if (busyAction) return;
    try {
      setBusyAction('reset');
      setActionError(null);
      const response = await resetGuide(detail.id);
      setDetail(response.data.guide);
      replaceInList(response.data.guide);
      setConfirmReset(false);
      setActionSuccess('Guide reset to its original wiki values.');
    } catch (err) {
      console.error('Reset error:', err);
      setActionError(getApiErrorMessage(err, 'Failed to reset guide.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDuplicate = async () => {
    if (busyAction) return;
    try {
      setBusyAction('duplicate');
      clearDetailFeedback();
      const response = await duplicateGuide(detail.id);
      const copy = response.data.guide;
      setLastCopy(copy);
      setRefreshToken((token) => token + 1);
    } catch (err) {
      console.error('Duplicate error:', err);
      setActionError(getApiErrorMessage(err, 'Failed to duplicate guide.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async () => {
    if (busyAction) return;
    try {
      setBusyAction('delete');
      setActionError(null);
      await deleteGuide(detail.id);
      const deletedId = detail.id;
      setDetail(null);
      setSelectedId(null);
      setConfirmDelete(false);
      setGuides(prev => prev.filter(g => g.id !== deletedId));
      setTotal(prev => Math.max(0, prev - 1));
      // Deleting the last row of a page beyond the first steps back one page.
      if (guides.length === 1 && offset > 0) {
        setOffset(Math.max(0, offset - PAGE_SIZE));
      }
      setActionSuccess(null);
    } catch (err) {
      console.error('Delete error:', err);
      setActionError(getApiErrorMessage(err, 'Failed to delete guide.'));
    } finally {
      setBusyAction(null);
    }
  };

  const hasActiveFilters = Boolean(debouncedSearch.trim() || category);

  if (loading && !loadedOnce) {
    return (
      <div className="guides-page">
        <h2 className="page-title">Guides</h2>
        <SkeletonList rows={6} label="Loading guides" />
      </div>
    );
  }

  return (
    <div className="guides-page">
      <div className="page-header">
        <h2 className="page-title">Guides</h2>
        <button className="sync-button" onClick={handleSync} disabled={syncActive}>
          {syncActive ? 'Syncing...' : 'Sync from wiki'}
        </button>
      </div>
      <WikiAttribution />

      {syncActive && (
        <div className="sync-progress">
          <div className="loading-spinner sync-spinner"></div>
          <span>
            Syncing guides from runescape.wiki… {syncProgress.synced}/{syncProgress.total}
          </span>
        </div>
      )}
      {syncError && <div className="error-message">{syncError}</div>}
      {!syncActive && lastSync && (
        <p className="sync-meta">Last synced: {formatDateTime(lastSync)}</p>
      )}

      {shownError && <div className="error-message">{shownError}</div>}

      <div className="guides-toolbar">
        <input
          type="text"
          className="toolbar-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search guides by name..."
          aria-label="Search guides"
        />
        <select
          value={category}
          onChange={(e) => { setCategory(e.target.value); setOffset(0); }}
          aria-label="Filter by category"
        >
          <option value="">All categories</option>
          {categories.map(c => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select
          value={sort}
          onChange={(e) => { setSort(e.target.value); setOffset(0); }}
          aria-label="Sort guides"
        >
          <option value="profit_hr_stated">Profit (high to low)</option>
          <option value="name">Name (A to Z)</option>
        </select>
      </div>

      <div className="guides-content">
        <div className="guides-list-col">
          {loading ? (
            <SkeletonList rows={6} label="Loading guides" />
          ) : guides.length === 0 ? (
            syncActive ? (
              <EmptyState
                icon={BookIcon}
                title="Syncing guides…"
                hint="Guides will appear once the wiki sync finishes."
              />
            ) : hasActiveFilters ? (
              <EmptyState
                icon={SearchXIcon}
                title="No guides match your search or filters"
                hint="Try a different name or switch the category filter back to All categories."
              />
            ) : (
              <EmptyState
                icon={BookIcon}
                title="No guides yet"
                hint="Money-making guides are imported from the RuneScape Wiki."
                actionLabel="Sync from wiki"
                onAction={handleSync}
              />
            )
          ) : (
            <ul className="guides-list">
              {guides.map(guide => (
                <li
                  key={guide.id}
                  className={`guide-card ${selectedId === guide.id ? 'selected' : ''}`}
                  onClick={() => openGuide(guide.id)}
                >
                  <div className="guide-card-main">
                    <span className="guide-name">{guide.name}</span>
                    <GuideTags guide={guide} />
                  </div>
                  <div className="guide-card-side">
                    <span className="guide-profit">{formatGp(guide.profit_per_hour_stated, { compact: true })}</span>
                    <span className="guide-profit-label">wiki estimate per hour</span>
                    {guide.wiki_url && (
                      <WikiLink
                        href={guide.wiki_url}
                        label="wiki ↗"
                        className="guide-wiki-link"
                        showIcon={false}
                        onClick={(e) => e.stopPropagation()}
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {!loading && total > PAGE_SIZE && (
            <div className="guides-pagination">
              <button
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                disabled={offset === 0}
              >
                ← Previous
              </button>
              <span className="pagination-info">
                Page {Math.floor(offset / PAGE_SIZE) + 1} of {Math.max(1, Math.ceil(total / PAGE_SIZE))}
                {' · '}{total} guide{total !== 1 ? 's' : ''}
              </span>
              <button
                onClick={() => setOffset(offset + PAGE_SIZE)}
                disabled={offset + PAGE_SIZE >= total}
              >
                Next →
              </button>
            </div>
          )}
        </div>

        <div className="guides-detail-col">
          {detailLoading ? (
            <div className="loading">
              <div className="loading-spinner"></div>
              <span>Loading guide...</span>
            </div>
          ) : detailError ? (
            <div className="error-message">{detailError}</div>
          ) : !detail ? (
            <div className="guide-detail-placeholder">
              <BookIcon size={28} />
              <p className="placeholder-title">No guide selected</p>
              <p className="placeholder-hint">
                Pick a guide from the list to read its requirements and method here.
              </p>
            </div>
          ) : editing ? (
            <div className="guide-detail">
              <h3 className="detail-name">Edit guide</h3>

              {detail.origin === 'wiki' && (
                <p className="edit-note">
                  Editing snapshots the original — Reset or Refresh restores it.
                </p>
              )}

              {actionError && <div className="error-message">{actionError}</div>}

              <div className="edit-form">
                <label className="edit-field">
                  Name
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    maxLength={200}
                  />
                </label>
                <label className="edit-field">
                  Category
                  <input
                    type="text"
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    placeholder="e.g. Processing"
                    maxLength={200}
                  />
                </label>
                <div className="edit-row">
                  <label className="edit-field">
                    Members
                    <select
                      value={form.members}
                      onChange={(e) => setForm({ ...form, members: e.target.value })}
                    >
                      <option value="">Unknown</option>
                      <option value="true">Members</option>
                      <option value="false">Free</option>
                    </select>
                  </label>
                  <label className="edit-field">
                    Profit per hour (gp)
                    <input
                      type="number"
                      value={form.profit}
                      onChange={(e) => setForm({ ...form, profit: e.target.value })}
                      placeholder="Not stated"
                      min="0"
                    />
                  </label>
                </div>
                <label className="edit-field">
                  Description
                  <textarea
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    rows={6}
                    maxLength={10000}
                  />
                </label>

                <div className="edit-requirements">
                  <span className="edit-requirements-label">Requirements</span>
                  {formRequirements.map((req, index) => (
                    <div className="req-row" key={index}>
                      <input
                        type="text"
                        value={req.type}
                        onChange={(e) => updateRequirement(index, 'type', e.target.value)}
                        placeholder="Type (e.g. skill)"
                        maxLength={50}
                        aria-label={`Requirement ${index + 1} type`}
                      />
                      <input
                        type="text"
                        value={req.label}
                        onChange={(e) => updateRequirement(index, 'label', e.target.value)}
                        placeholder="Label (e.g. Level 40 Mining)"
                        maxLength={200}
                        aria-label={`Requirement ${index + 1} label`}
                      />
                      <button
                        type="button"
                        className="req-remove"
                        onClick={() => setFormRequirements(prev => prev.filter((_, i) => i !== index))}
                        aria-label={`Remove requirement ${index + 1}`}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="req-add"
                    onClick={() => setFormRequirements(prev => [...prev, { type: '', label: '' }])}
                  >
                    + Add requirement
                  </button>
                </div>

                <div className="form-actions">
                  <button className="submit-btn" onClick={handleSaveEdit} disabled={saving}>
                    {saving ? 'Saving...' : 'Save changes'}
                  </button>
                  <button className="cancel-btn" onClick={() => setEditing(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="guide-detail">
              <div className="detail-header">
                <div>
                  <h3 className="detail-name">{detail.name}</h3>
                  <GuideTags guide={detail} />
                </div>
                <div className="detail-profit">
                  <span className="guide-profit">{formatGp(detail.profit_per_hour_stated)}</span>
                  <span className="guide-profit-label">wiki estimate per hour</span>
                </div>
              </div>

              {lastCopy && (
                <div className="success-message">
                  Duplicated as “{lastCopy.name}”.{' '}
                  <button className="link-button" onClick={() => openGuide(lastCopy.id)}>
                    Open copy
                  </button>
                </div>
              )}
              {!lastCopy && actionSuccess && <div className="success-message">{actionSuccess}</div>}
              {actionError && <div className="error-message">{actionError}</div>}

              <div className="detail-facts">
                <div className="fact-row">
                  <span className="fact-label">Category</span>
                  <span className="fact-value">{detail.category || '—'}</span>
                </div>
                <div className="fact-row">
                  <span className="fact-label">Members</span>
                  <span className="fact-value">{membersLabel(detail.members)}</span>
                </div>
                <div className="fact-row">
                  <span className="fact-label">Fetched from wiki</span>
                  <span className="fact-value">{formatDateTime(detail.wiki_fetched_at) || '—'}</span>
                </div>
                {detail.wiki_url && (
                  <div className="fact-row">
                    <span className="fact-label">Wiki page</span>
                    <span className="fact-value">
                      <WikiLink href={detail.wiki_url} />
                    </span>
                  </div>
                )}
              </div>

              <section className="detail-section">
                <h4>Requirements</h4>
                {detail.requirements && detail.requirements.length > 0 ? (
                  <ul className="requirements-list">
                    {detail.requirements.map((req, index) => (
                      <li key={index}>
                        <span className="req-type">{req.type}</span>
                        <span>{req.label}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="detail-muted">No requirements listed.</p>
                )}
              </section>

              <section className="detail-section">
                <h4>Description</h4>
                <p className="guide-description">
                  {detail.description || 'No description available.'}
                </p>
              </section>

              <div className="detail-actions">
                <button className="action-button" onClick={startEditing}>Edit</button>
                <button
                  className="action-button"
                  onClick={handleRefresh}
                  disabled={busyAction === 'refresh'}
                >
                  {busyAction === 'refresh' ? 'Refreshing...' : 'Refresh from wiki'}
                </button>
                {detail.origin === 'wiki' && detail.is_modified && (
                  <button className="action-button" onClick={() => setConfirmReset(true)}>
                    Reset to original
                  </button>
                )}
                <button
                  className="action-button"
                  onClick={handleDuplicate}
                  disabled={busyAction === 'duplicate'}
                >
                  {busyAction === 'duplicate' ? 'Duplicating...' : 'Duplicate'}
                </button>
                {detail.origin === 'copy' && (
                  <button className="delete-btn" onClick={() => setConfirmDelete(true)}>
                    Delete
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {confirmDelete && (
        <ConfirmModal
          title="Delete this guide copy?"
          message={`"${detail?.name}" will be permanently removed. The original wiki guide stays available.`}
          confirmLabel="Delete guide"
          busy={busyAction === 'delete'}
          busyLabel="Deleting…"
          onConfirm={handleDelete}
          onCancel={() => setConfirmDelete(false)}
        />
      )}

      {confirmReset && (
        <ConfirmModal
          title="Reset to original?"
          message="Your edits to this guide are discarded and the original wiki values are restored."
          confirmLabel="Reset guide"
          busy={busyAction === 'reset'}
          busyLabel="Resetting…"
          onConfirm={handleReset}
          onCancel={() => setConfirmReset(false)}
        />
      )}
    </div>
  );
}

export default Guides;
