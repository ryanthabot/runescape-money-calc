import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  getGuides, getGuide, syncGuides, getGuidesSyncStatus,
  updateGuide, refreshGuide, duplicateGuide, resetGuide, deleteGuide,
  getApiErrorMessage
} from '../api';
import { formatNumber } from '../money';
import { useAppLayout } from '../context/LayoutContext';
import { BASIS_ASSUMPTION, BASIS_LABEL, describePriceBasis, methodBasisWords } from '../priceKind';
import Badge from '../components/Badge';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import DataStatus, { PageDataStatus } from '../components/DataStatus';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, Fieldset, Select, TextArea, TextInput } from '../components/FormControls';
import Modal from '../components/Modal';
import Money from '../components/Money';
import MoneyInput from '../components/MoneyInput';
import Note from '../components/Note';
import PageHeader from '../components/PageHeader';
import Panel from '../components/Panel';
import RequirementChips from '../components/Requirements';
import Section from '../components/Section';
import SkeletonList from '../components/SkeletonList';
import SkeletonStats from '../components/SkeletonStats';
import Stat from '../components/Stat';
import UnknownFigure from '../components/UnknownFigure';
import WikiLink from '../components/WikiLink';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BookIcon,
  EditIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SearchXIcon,
  TrashIcon
} from '../components/icons';
import '../styles/Guides.css';

// Guides: the RuneScape Wiki's money-making guides, each with the profit it
// states an hour. The page is composed from the shared parts
// (docs/design/direction.md, section 6.16): the page header with the sync's
// stamp as a chip and the price basis as a badge and a note, the filters as
// the shared toolbar, the list as the shared DataTable, the open guide in a
// reading pane beside it, and the editor as the shared dialog. The stated
// profit is the wiki's claim, labelled as theirs; a guide that states none
// shows the em dash, never 0. Beside it stands the live cross-check (issue
// #1513): the figure the page's harvested method makes an hour on the
// real-time basis — inputs at instant-buy, outputs at instant-sell, the guide
// price as the shown fallback — labelled live-computed, or nothing where the
// page has no method to price.

const PAGE_SIZE = 20;

// Poll sync-status this often while a sync runs; on completion the list is
// read again from its first page so the guides appear.
const SYNC_POLL_MS = 2000;

// One failed status check is not fatal, but a status route that keeps failing
// (the backend restarted, the network dropped) must not leave the page
// following a sync forever: after this many consecutive failures the status is
// unknown, not absent, and the action is offered again.
const SYNC_POLL_MAX_FAILURES = 3;

const SYNC_FAILED_MESSAGE = 'Guide sync failed — try again in a moment.';

const MEMBERS_OPTIONS = [
  { value: '', label: 'Unknown' },
  { value: 'true', label: 'Members' },
  { value: 'false', label: 'Free' }
];

// The route names two orders and takes no direction (backend/src/routes/
// guides.js: name A to Z, the stated profit high to low), so the order is
// one select of those two in the toolbar and the table itself carries no
// sort controls: a header that offered "descending, then ascending" would
// promise a reversal the route cannot make. A reversible sort waits for it.
const SORT_OPTIONS = [
  { value: 'profit_hr_stated', label: 'Profit (high to low)' },
  { value: 'name', label: 'Name (A to Z)' }
];
const DEFAULT_SORT = 'profit_hr_stated';

// A list answer belongs to one query and one attempt: an answer to anything
// older is kept but never shown, so a new query, a retry, or the reload after
// a sync reads as loading until its own answer lands. `priceBasis` is the
// response's `price_basis`: what its cross-checked figures are priced on.
const NO_LIST = Object.freeze({
  key: null,
  attempt: null,
  status: 'idle',
  guides: [],
  total: 0,
  priceBasis: null,
  message: null
});

// The sync: whether one runs, its progress, the error of the last attempt,
// when the last one finished (the age of the guides on screen), and whether
// its status could not be read (unknown, not absent).
const NO_SYNC = Object.freeze({
  running: false,
  progress: { synced: 0, total: 0 },
  error: null,
  lastSync: null,
  statusUnavailable: false
});

// The open guide's answer, keyed by the id the address names and an attempt.
const NO_DETAIL = Object.freeze({ key: null, attempt: null, status: 'idle', guide: null, message: null });

const membersLabel = (members) => (members === null || members === undefined ? null : members ? 'Members' : 'Free');

// The editor's form, from the guide being edited. `profit` is the parsed gp
// of the stated profit (null when the field is empty), as MoneyInput reports
// it; `members` keeps the select's three states, unknown included.
function guideToForm(guide) {
  return {
    name: guide.name || '',
    category: guide.category || '',
    members: guide.members === null || guide.members === undefined ? '' : String(Boolean(guide.members)),
    profit: guide.profit_per_hour_stated ?? null,
    description: guide.description || '',
    requirements: (guide.requirements || []).map((requirement) => ({
      type: requirement.type || '',
      label: requirement.label || ''
    }))
  };
}

// The live cross-check's figure for a list row: what the page's first
// harvested setup makes an hour after tax (the detail names every variant),
// or nothing where the page has no method to price.
const liveAfterTax = (guide) => guide.cross_check?.variants?.[0]?.profit_per_hour_after_tax ?? null;

// The list's columns. The stated profit is the wiki's claim: the plain ink,
// its kind in the header, and the em dash where the wiki states none. The
// live figure beside it is computed from the real-time prices.
const COLUMNS = [
  {
    key: 'name',
    label: 'Guide',
    card: 'title',
    // A guide that has a wiki page links there by its name, as an item row
    // does; the link is the target, not the row. The name and its badges sit
    // in one wrapping row, so a long name keeps its line in a card and the
    // badges drop under it.
    render: (guide) => (
      <span className="guides-name">
        {guide.wiki_url ? (
          <WikiLink
            href={guide.wiki_url}
            label={guide.name}
            showIcon={false}
            onClick={(event) => event.stopPropagation()}
          />
        ) : (
          <span>{guide.name}</span>
        )}
        {/* The spaces are for the row button's description ("Name Category"):
            the flex row does not render a whitespace-only item, so nothing
            moves. */}
        {guide.category && (
          <>
            {' '}
            <Badge>{guide.category}</Badge>
          </>
        )}
        {/* Edited says it differs from the wiki now; a copy is the player's own. */}
        {guide.is_modified && (
          <>
            {' '}
            <Badge variant="warning">modified</Badge>
          </>
        )}
        {guide.origin === 'copy' && (
          <>
            {' '}
            <Badge variant="gold">copy</Badge>
          </>
        )}
      </span>
    )
  },
  {
    key: 'members',
    label: 'Access',
    card: 'line',
    render: (guide) => {
      const label = membersLabel(guide.members);
      return label === null ? <UnknownFigure /> : label;
    }
  },
  {
    key: 'live',
    label: 'Live / hour after tax (gp)',
    numeric: true,
    card: 'line',
    render: (guide) => <Money value={liveAfterTax(guide)} signed compact showUnit={false} />
  },
  {
    key: 'profit_hr_stated',
    label: 'Wiki stated / hour (gp)',
    numeric: true,
    card: 'emphasis',
    render: (guide) => <Money value={guide.profit_per_hour_stated} compact showUnit={false} />
  }
];

// The open guide: its header (the name, what it is, when its page was
// fetched, the wiki link), the figure it states with its kind, its
// requirements, its description and what the player can do with it.
function GuideDetail({ guide, busyAction, lastCopy, message, onEdit, onRefresh, onReset, onDuplicate, onDelete, onOpenCopy }) {
  return (
    <div className="guide-detail">
      <header className="guide-header">
        <div className="guide-header-main">
          <h3 className="detail-name">{guide.name}</h3>
          <div className="guide-badges">
            {guide.category && <Badge>{guide.category}</Badge>}
            {membersLabel(guide.members) !== null && <Badge>{membersLabel(guide.members)}</Badge>}
            {guide.is_modified && <Badge variant="warning">modified</Badge>}
            {guide.origin === 'copy' && <Badge variant="gold">copy</Badge>}
          </div>
          {/* The age of this guide's own figures: when its wiki page was last
              fetched. */}
          {guide.wiki_fetched_at && (
            <DataStatus updatedAt={guide.wiki_fetched_at} label="Wiki page" />
          )}
        </div>
        {/* The detail's header carries the wiki link: an outline button. */}
        {guide.wiki_url && <WikiLink href={guide.wiki_url} className="ds-btn" />}
      </header>

      <ul className="stat-strip" aria-label="The figures of the guide">
        {/* The live cross-check first: what the page's harvested setups make
            an hour after tax on the real-time basis, each variant its own
            tile (the page may hold several), each with a way into Methods. */}
        {(guide.cross_check?.variants || []).map((variant, index, variants) => (
          <li key={variant.method_id}>
            <Stat
              label={
                variants.length > 1
                  ? `Live profit / hour after tax · ${variant.version || variant.name}`
                  : 'Live profit / hour after tax'
              }
              value={<Money value={variant.profit_per_hour_after_tax} signed />}
              hint={
                <>
                  <Badge>live-computed</Badge>
                  <span>
                    {methodBasisWords(variant.price_basis) || 'guide prices'}, GE tax taken off ·{' '}
                    <Link to={`/methods?method=${variant.method_id}`}>Open in Methods</Link>
                  </span>
                </>
              }
            />
          </li>
        ))}
        <li>
          <Stat
            label="Wiki stated profit / hour"
            value={<Money value={guide.profit_per_hour_stated} />}
            hint={
              <>
                <Badge>wiki-stated</Badge>
                <span>the wiki&apos;s own prices, as the page states them</span>
              </>
            }
          />
        </li>
      </ul>

      {message && (
        <div
          className={message.type === 'success' ? 'success-message' : 'error-message'}
          role={message.type === 'success' ? 'status' : 'alert'}
          aria-live={message.type === 'success' ? 'polite' : 'assertive'}
        >
          {message.text}
        </div>
      )}

      {lastCopy && (
        <div className="success-message" role="status" aria-live="polite">
          Duplicated as “{lastCopy.name}”.{' '}
          <button type="button" className="ds-btn ds-btn--sm" onClick={() => onOpenCopy(lastCopy.id)}>
            Open copy
          </button>
        </div>
      )}

      <div className="guide-block">
        <h4 className="guide-section-title">Requirements</h4>
        {(guide.requirements || []).length > 0 ? (
          <RequirementChips requirements={guide.requirements} />
        ) : (
          <p className="guide-muted">No requirements listed.</p>
        )}
      </div>

      <div className="guide-block">
        <h4 className="guide-section-title">Description</h4>
        <p className="guide-description">{guide.description || 'No description available.'}</p>
      </div>

      <div className="guide-actions">
        <button type="button" className="ds-btn" onClick={onEdit}>
          <EditIcon size={16} />
          Edit
        </button>
        <button
          type="button"
          className="ds-btn"
          onClick={onRefresh}
          disabled={busyAction === 'refresh'}
        >
          {busyAction === 'refresh' ? 'Refreshing…' : 'Refresh from wiki'}
        </button>
        {guide.origin === 'wiki' && guide.is_modified && (
          <button type="button" className="ds-btn" onClick={onReset}>
            Reset to original
          </button>
        )}
        <button
          type="button"
          className="ds-btn"
          onClick={onDuplicate}
          disabled={busyAction === 'duplicate'}
        >
          {busyAction === 'duplicate' ? 'Duplicating…' : 'Duplicate'}
        </button>
        {/* Delete stays quiet here; the red is the confirm dialog's. */}
        {guide.origin === 'copy' && (
          <button type="button" className="ds-btn" onClick={onDelete}>
            Delete
          </button>
        )}
      </div>
    </div>
  );
}

// The editor: the shared wide dialog, its fields on FormControls, its one
// primary action in the footer. A failed save is the red plate inside the
// dialog, with Retry; the edit is kept.
function GuideEditor({ form, error, saving, onChange, onAddRequirement, onRemoveRequirement, onSave, onClose }) {
  const saveButtonRef = useRef(null);

  const setField = (field, value) => onChange({ ...form, [field]: value });

  return (
    <Modal
      size="lg"
      title="Edit guide"
      icon={<EditIcon size={20} />}
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <button type="button" className="ds-btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          {/* The dialog's action row is outside the scrolling body, so the
              save button reaches the form by its id. */}
          <button
            ref={saveButtonRef}
            type="submit"
            form="guide-form"
            className="ds-btn ds-btn--primary"
            disabled={saving}
          >
            {saving && <span className="ds-btn-spinner" aria-hidden="true" />}
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </>
      }
    >
      {error && <ErrorState message={error} onRetry={onSave} />}
      <form
        id="guide-form"
        noValidate
        onSubmit={onSave}
        onKeyDown={(event) => {
          // Enter in a single-line field saves, through the dialog's one
          // primary action.
          if (event.key !== 'Enter' || event.defaultPrevented) return;
          const field = event.target;
          if (field.tagName !== 'INPUT' || !['text', 'number'].includes(field.type)) return;
          event.preventDefault();
          if (!saveButtonRef.current?.disabled) saveButtonRef.current?.click();
        }}
      >
        <div className="guide-edit-grid">
          <Field label="Name" error={form.error?.name}>
            <TextInput
              value={form.name}
              onChange={(event) => onChange({ ...form, name: event.target.value, error: null })}
              maxLength={200}
              required
            />
          </Field>
          <Field label="Category" hint="e.g. Processing">
            <TextInput
              value={form.category}
              onChange={(event) => setField('category', event.target.value)}
              maxLength={200}
            />
          </Field>
          <Field label="Members">
            <Select
              value={form.members}
              onChange={(event) => setField('members', event.target.value)}
              options={MEMBERS_OPTIONS}
            />
          </Field>
          <Field
            label="Profit per hour (gp)"
            meta={<Badge>wiki-stated</Badge>}
            hint="The figure the wiki states an hour; leave it empty when it states none. Short forms like 500k are accepted."
          >
            <MoneyInput
              defaultValue={form.profit === null ? '' : formatNumber(form.profit)}
              onValueChange={(gp) => setField('profit', gp)}
            />
          </Field>
          <Field label="Description" className="guide-edit-description">
            <TextArea
              rows={6}
              value={form.description}
              onChange={(event) => setField('description', event.target.value)}
              maxLength={10000}
            />
          </Field>
          <Fieldset
            label="Requirements"
            className="guide-edit-description"
            action={
              <button type="button" className="ds-btn ds-btn--sm" onClick={onAddRequirement}>
                <PlusIcon size={14} />
                Add requirement
              </button>
            }
          >
            {form.requirements.length === 0 && <p className="ds-fieldset-hint">None yet.</p>}
            {form.requirements.map((requirement, index) => (
              <div className="guide-requirement-row" key={index}>
                <TextInput
                  size="sm"
                  value={requirement.type}
                  onChange={(event) => {
                    const requirements = form.requirements.map((entry, i) =>
                      i === index ? { ...entry, type: event.target.value } : entry
                    );
                    setField('requirements', requirements);
                  }}
                  placeholder="Type (e.g. skill)"
                  maxLength={50}
                  aria-label={`Requirement ${index + 1} type`}
                />
                <TextInput
                  size="sm"
                  value={requirement.label}
                  onChange={(event) => {
                    const requirements = form.requirements.map((entry, i) =>
                      i === index ? { ...entry, label: event.target.value } : entry
                    );
                    setField('requirements', requirements);
                  }}
                  placeholder="Label (e.g. Level 40 Mining)"
                  maxLength={200}
                  aria-label={`Requirement ${index + 1} label`}
                />
                <button
                  type="button"
                  className="ds-btn ds-btn--sm"
                  onClick={() => onRemoveRequirement(index)}
                  aria-label={`Remove requirement ${index + 1}`}
                >
                  <TrashIcon size={14} />
                </button>
              </div>
            ))}
          </Fieldset>
        </div>
      </form>
    </Modal>
  );
}

function Guides() {
  // The layout sets the arrangement the list opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this visit.
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  // The address names the open guide (/guides?guide=<id>): picking a guide
  // writes it, closing clears it, and a refresh keeps it.
  const [searchParams, setSearchParams] = useSearchParams();
  const guideParam = searchParams.get('guide');
  const requestedId =
    guideParam == null
      ? null
      : /^\d+$/.test(guideParam) && Number(guideParam) > 0
        ? Number(guideParam)
        : 'invalid';

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [categories, setCategories] = useState([]);
  // The order is the route's own (one of its two), mirrored from the select.
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [offset, setOffset] = useState(0);
  // Bumped by Retry, and once when a sync ends or a guide is duplicated or
  // deleted: the same query asked again.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  const fetchRef = useRef(0);

  const [sync, setSync] = useState(NO_SYNC);
  // Consecutive failed sync-status polls: reset by a success (or a new sync),
  // and the bound after which the page gives up following.
  const syncPollFailures = useRef(0);

  const [detail, setDetail] = useState(NO_DETAIL);
  const [detailAttempt, setDetailAttempt] = useState(0);

  // The editor: null = closed, otherwise { form, error, saving }.
  const [editor, setEditor] = useState(null);
  const [message, setMessage] = useState(null); // { type: 'success' | 'error', text }
  const [lastCopy, setLastCopy] = useState(null);
  const [busyAction, setBusyAction] = useState(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Debounce the search box by 300ms into the fetch-effective `search` value.
  // Only text that changes the query starts a timer: the one that fires on
  // mount must never reset a list that has already moved on. New text lands
  // back on the first page in the same batch, so only one list read fires.
  const searchTerm = searchInput.trim();
  useEffect(() => {
    if (searchTerm === search) return undefined;
    const timer = setTimeout(() => {
      setSearch(searchTerm);
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchTerm, search]);

  // The filters as the request sends them. Computed in render, so the effect
  // below and the key its answer carries read the same values.
  const searchFilter = search || null;
  const categoryFilter = category || null;
  const listKey = JSON.stringify([sort, searchFilter, categoryFilter, offset]);
  const hasActiveFilters = Boolean(searchFilter) || categoryFilter !== null;

  useEffect(() => {
    const requestId = fetchRef.current + 1;
    fetchRef.current = requestId;

    const params = { sort, limit: PAGE_SIZE, offset };
    if (searchFilter) params.search = searchFilter;
    if (categoryFilter) params.category = categoryFilter;

    getGuides(params).then(
      (response) => {
        if (requestId !== fetchRef.current) return; // a newer request owns the list
        const data = response.data || {};
        const guides = data.guides || [];
        setList({
          key: listKey,
          attempt,
          status: 'ready',
          guides,
          total: data.total || 0,
          priceBasis: data.price_basis || null,
          message: null
        });
        // Accumulate the categories seen across reads; a set that only grows
        // keeps the selected option in the list after a filter narrows it.
        setCategories((previous) => {
          const merged = new Set(previous);
          guides.forEach((guide) => {
            if (guide.category) merged.add(guide.category);
          });
          return [...merged].sort();
        });
      },
      (err) => {
        if (requestId !== fetchRef.current) return;
        console.error('Guides error:', err);
        setList({
          ...NO_LIST,
          key: listKey,
          attempt,
          status: 'error',
          message: getApiErrorMessage(err, 'Failed to load guides')
        });
      }
    );
    return () => {
      // A request still out when its effect is left belongs to no one.
      fetchRef.current += 1;
    };
  }, [listKey, offset, attempt, sort, searchFilter, categoryFilter]);

  // The answer shown is the one to the latest request: no answer yet is
  // loading, and anything else follows from that.
  const current = list.key === listKey && list.attempt === attempt ? list : NO_LIST;
  const loading = current.status === 'idle';
  const guides = current.status === 'ready' ? current.guides : [];
  const total = current.total;
  // What the cross-checked figures are priced on: the response's basis, and
  // the one sentence that says it (the header's badge and note). Nothing when
  // no guide on the page had a method to price.
  const priceBasis = current.status === 'ready' ? current.priceBasis : null;
  const basisNote = describePriceBasis(priceBasis);
  const basisLabel = priceBasis && BASIS_LABEL[priceBasis.basis] ? BASIS_LABEL[priceBasis.basis] : null;

  // On mount, read the last run's outcome: a sync already running is
  // followed, its failure is shown, and its stamp ages the guides on screen.
  // The list itself is read above; a read never starts a sync.
  useEffect(() => {
    let cancelled = false;
    getGuidesSyncStatus()
      .then((response) => {
        if (cancelled) return;
        const status = response.data || {};
        setSync((previous) => ({
          running: status.status === 'syncing',
          progress: { synced: status.synced || 0, total: status.total || 0 },
          error: status.status === 'error' ? SYNC_FAILED_MESSAGE : null,
          lastSync: status.last_sync || previous.lastSync,
          statusUnavailable: false
        }));
      })
      .catch(() => {
        /* status is cosmetic; ignore transient failures */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll sync-status while a sync runs. When it ends, the list is asked again
  // from its first page — once, not on a loop — whether it ended well or
  // badly. A poll that fails is not fatal on its own, but the bound of
  // consecutive failures stops the loop with the status unknown: the note
  // goes, the action is offered again, and nothing runs forever on a status
  // route that cannot answer.
  useEffect(() => {
    if (!sync.running) return undefined;
    syncPollFailures.current = 0;
    const interval = setInterval(() => {
      getGuidesSyncStatus()
        .then((response) => {
          syncPollFailures.current = 0;
          const status = response.data || {};
          if (status.status === 'syncing') {
            setSync((previous) => ({
              ...previous,
              progress: { synced: status.synced || 0, total: status.total || 0 },
              lastSync: status.last_sync || previous.lastSync,
              statusUnavailable: false
            }));
            return;
          }
          setSync((previous) => ({
            running: false,
            progress: { synced: status.synced || 0, total: status.total || 0 },
            error: status.status === 'error' ? SYNC_FAILED_MESSAGE : null,
            lastSync: status.last_sync || previous.lastSync,
            statusUnavailable: false
          }));
          setOffset(0);
          setAttempt((n) => n + 1);
        })
        .catch(() => {
          // Keep polling through a single failure; at the bound, stop with the
          // status marked unavailable, as the mount read does.
          syncPollFailures.current += 1;
          if (syncPollFailures.current >= SYNC_POLL_MAX_FAILURES) {
            setSync((previous) => ({ ...previous, running: false, statusUnavailable: true }));
          }
        });
    }, SYNC_POLL_MS);
    return () => clearInterval(interval);
  }, [sync.running]);

  // The guide the address names is read once per id and attempt. An id that
  // is not a whole positive number is not found, without a request.
  useEffect(() => {
    if (typeof requestedId !== 'number') return undefined;
    let cancelled = false;
    getGuide(requestedId).then(
      (response) => {
        if (cancelled) return;
        setDetail({ key: requestedId, attempt: detailAttempt, status: 'ready', guide: response.data, message: null });
      },
      (err) => {
        if (cancelled) return;
        console.error('Guide fetch error:', err);
        setDetail({
          key: requestedId,
          attempt: detailAttempt,
          status: 'error',
          guide: null,
          message: getApiErrorMessage(err, 'Failed to load guide.')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [requestedId, detailAttempt]);

  const detailState =
    requestedId === 'invalid'
      ? { status: 'error', guide: null, message: 'Guide not found.' }
      : requestedId === null
        ? null
        : detail.key === requestedId && detail.attempt === detailAttempt
          ? detail
          : { status: 'idle', guide: null, message: null };
  const openGuide = detailState?.status === 'ready' ? detailState.guide : null;
  // The reading pane waits for the list to have something to pick: an empty
  // or failed list teaches once, in its own state.
  const paneShown = requestedId !== null || guides.length > 0;

  const retryList = () => {
    setAttempt((n) => n + 1);
    setOffset(0);
  };

  const changeCategory = (event) => {
    setCategory(event.target.value);
    setOffset(0);
  };
  const changeSort = (event) => {
    setSort(event.target.value);
    setOffset(0);
  };
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setCategory('');
    setOffset(0);
  };

  // The address names the open guide: picking one or closing it is a change
  // of the address, which the read above follows.
  const showGuide = (id) => {
    setMessage(null);
    setLastCopy(null);
    setSearchParams(id === null ? {} : { guide: String(id) }, { replace: true });
  };

  // The guide on screen, replaced by an answer to an action on it; the list
  // card follows.
  const adoptGuide = (guide) => {
    setDetail((previous) => ({ ...previous, status: 'ready', guide, message: null }));
    setList((previous) =>
      previous.key === listKey && previous.status === 'ready'
        ? { ...previous, guides: previous.guides.map((entry) => (entry.id === guide.id ? guide : entry)) }
        : previous
    );
  };

  // On-demand sync. Reads never start one (the backend serves what is on
  // disk), so the header's button is the page's only trigger besides the
  // startup refresh. A 409 means a sync is already running elsewhere — watch
  // it instead of erroring.
  const handleSync = () => {
    setSync((previous) => ({ ...previous, error: null }));
    syncGuides()
      .then(
        () => {
          setSync((previous) => ({ ...previous, running: true, progress: { synced: 0, total: 0 } }));
        },
        (err) => {
          if (err?.response?.status === 409) {
            setSync((previous) => ({ ...previous, running: true }));
          } else {
            setSync((previous) => ({
              ...previous,
              error: getApiErrorMessage(err, 'Failed to start guide sync.')
            }));
          }
        }
      )
      .then(() => getGuidesSyncStatus())
      .then((response) => {
        const status = response.data || {};
        setSync((previous) => ({
          ...previous,
          progress: { synced: status.synced || 0, total: status.total || 0 },
          lastSync: status.last_sync || previous.lastSync,
          statusUnavailable: false
        }));
      })
      .catch(() => {
        // status is cosmetic; ignore transient failures
      });
  };

  // ---- The editor ----

  const startEditing = () => {
    setMessage(null);
    setLastCopy(null);
    setEditor({ form: { ...guideToForm(openGuide), error: null }, error: null, saving: false });
  };

  const handleSave = async (event) => {
    event?.preventDefault();
    if (!editor || editor.saving) return;
    const form = editor.form;
    if (!form.name.trim()) {
      setEditor((previous) => ({ ...previous, form: { ...previous.form, error: { name: 'Name is required' } } }));
      return;
    }
    const requirements = form.requirements
      .map((requirement) => ({ type: requirement.type.trim(), label: requirement.label.trim() }))
      .filter((requirement) => requirement.type && requirement.label);

    try {
      setEditor((previous) => ({ ...previous, saving: true, error: null }));
      const response = await updateGuide(openGuide.id, {
        name: form.name.trim(),
        category: form.category.trim() || null,
        members: form.members === '' ? null : form.members === 'true',
        profit_per_hour_stated: form.profit,
        description: form.description.trim() || null,
        requirements
      });
      adoptGuide(response.data.guide);
      setEditor(null);
      setMessage({ type: 'success', text: 'Guide updated.' });
    } catch (err) {
      console.error('Update error:', err);
      setEditor((previous) =>
        previous
          ? { ...previous, saving: false, error: getApiErrorMessage(err, 'Failed to update guide.') }
          : previous
      );
    }
  };

  // ---- The other actions on the open guide ----

  const handleRefresh = async () => {
    if (busyAction) return;
    try {
      setBusyAction('refresh');
      setMessage(null);
      setLastCopy(null);
      const wasModified = openGuide.is_modified;
      const response = await refreshGuide(openGuide.id);
      adoptGuide(response.data.guide);
      setMessage({
        type: 'success',
        text: wasModified
          ? 'Wiki updated — your edits were kept.'
          : response.data.message || 'Guide refreshed from the wiki.'
      });
    } catch (err) {
      console.error('Refresh error:', err);
      setMessage({ type: 'error', text: getApiErrorMessage(err, 'Failed to refresh guide.') });
    } finally {
      setBusyAction(null);
    }
  };

  const handleReset = async () => {
    if (busyAction) return;
    try {
      setBusyAction('reset');
      setMessage(null);
      const response = await resetGuide(openGuide.id);
      adoptGuide(response.data.guide);
      setConfirmReset(false);
      setMessage({ type: 'success', text: 'Guide reset to its original wiki values.' });
    } catch (err) {
      console.error('Reset error:', err);
      setMessage({ type: 'error', text: getApiErrorMessage(err, 'Failed to reset guide.') });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDuplicate = async () => {
    if (busyAction) return;
    try {
      setBusyAction('duplicate');
      setMessage(null);
      const response = await duplicateGuide(openGuide.id);
      setLastCopy(response.data.guide);
      // The copy joins the list: read it again from its first page.
      setOffset(0);
      setAttempt((n) => n + 1);
    } catch (err) {
      console.error('Duplicate error:', err);
      setMessage({ type: 'error', text: getApiErrorMessage(err, 'Failed to duplicate guide.') });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async () => {
    if (busyAction) return;
    try {
      setBusyAction('delete');
      setMessage(null);
      const deletedId = openGuide.id;
      await deleteGuide(deletedId);
      setConfirmDelete(false);
      // The copy is gone: the address stops naming it.
      setSearchParams({}, { replace: true });
      setList((previous) =>
        previous.key === listKey && previous.status === 'ready'
          ? {
              ...previous,
              guides: previous.guides.filter((guide) => guide.id !== deletedId),
              total: Math.max(0, previous.total - 1)
            }
          : previous
      );
      // Deleting the last row of a page beyond the first steps back one page.
      if (guides.length === 1 && offset > 0) {
        setOffset(Math.max(0, offset - PAGE_SIZE));
      }
      setMessage(null);
    } catch (err) {
      console.error('Delete error:', err);
      setMessage({ type: 'error', text: getApiErrorMessage(err, 'Failed to delete guide.') });
    } finally {
      setBusyAction(null);
    }
  };

  // The sync action is offered once on a screen: here while there are guides
  // to read, in the empty state when there is nothing yet, and as the Retry
  // when the last attempt failed.
  const showSyncAction = sync.error === null && guides.length > 0;
  const offerSync = sync.error === null;

  let emptyNode;
  if (hasActiveFilters) {
    emptyNode = (
      <EmptyState
        icon={SearchXIcon}
        title="No guides match your search or filters"
        hint="Try a different name or switch the category filter back to All categories."
        actionLabel="Clear filters"
        onAction={clearFilters}
      />
    );
  } else {
    emptyNode = (
      <EmptyState
        icon={BookIcon}
        title="No guides yet"
        hint="Money-making guides are imported from the RuneScape Wiki."
        actionLabel={offerSync ? 'Sync from wiki' : undefined}
        onAction={offerSync ? handleSync : undefined}
        actionDisabled={sync.running}
      />
    );
  }

  const countText = loading
    ? 'Loading guides…'
    : hasActiveFilters
      ? `${formatNumber(total)} ${total === 1 ? 'guide matches' : 'guides match'} the current filters`
      : `${formatNumber(total)} money-making ${total === 1 ? 'guide' : 'guides'}`;

  return (
    <div className="guides-page">
      <PageHeader
        title="Guides"
        subtitle="The RuneScape Wiki's money-making guides, with the profit each states an hour."
        attribution
        meta={
          <>
            {/* The age of the guides on screen, and the sync's own failure
                when its last attempt failed; beside them, what the live
                cross-check's figures are priced on. */}
            <DataStatus
              updatedAt={sync.lastSync}
              failed={sync.error !== null}
              unavailable={sync.statusUnavailable && sync.error === null}
              label="Wiki guides"
            />
            {/* The cross-checked figures age by the instant that struck them:
                the live snapshot on the real-time basis, the guide prices'
                own fetch on the guide basis. */}
            {priceBasis && (
              <PageDataStatus
                updatedAt={priceBasis.basis === 'realtime' ? priceBasis.fetched_at : priceBasis.guide_fetched_at}
                label={basisLabel}
              />
            )}
            {basisLabel && guides.length > 0 && (
              <Badge title={priceBasis.assumptions || BASIS_ASSUMPTION} data-basis={priceBasis.basis}>
                {basisLabel}
              </Badge>
            )}
            <span className="guides-count" aria-live="polite">
              {countText}
            </span>
          </>
        }
        actions={
          showSyncAction ? (
            <button type="button" className="ds-btn" onClick={handleSync} disabled={sync.running}>
              <RefreshIcon size={16} />
              Sync from wiki
            </button>
          ) : null
        }
      />

      {/* The basis of the live cross-check in one breath: inputs at
          instant-buy, outputs at instant-sell, the guide price where no fresh
          trade stood — or the guide price for everything when the feed could
          not price. */}
      {basisNote && guides.length > 0 && !loading && <Note>{basisNote}</Note>}

      {sync.running && (
        <Note
          className="guides-sync"
          role="status"
          icon={<span className="loading-spinner" aria-hidden="true" />}
        >
          Syncing guides from runescape.wiki… {formatNumber(sync.progress.synced)} of{' '}
          {formatNumber(sync.progress.total)}
        </Note>
      )}

      {sync.error !== null && <ErrorState message={sync.error} onRetry={handleSync} />}

      <Panel label="Filters" className="guides-filters">
        <div className="ds-toolbar">
          <Field label="Search guides" className="ds-toolbar-grow">
            <TextInput
              size="sm"
              icon={<SearchIcon size={14} />}
              placeholder="e.g. Cleaning herbs"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
          </Field>
          <Field label="Category">
            <Select
              size="sm"
              value={category}
              onChange={changeCategory}
              options={[{ value: '', label: 'All categories' }, ...categories.map((name) => ({ value: name, label: name }))]}
            />
          </Field>
          <Field label="Order">
            <Select size="sm" value={sort} onChange={changeSort} options={SORT_OPTIONS} />
          </Field>
          {/* With nothing to show, the empty state carries this action itself
              (after an error there is only the Retry, so it stays here). */}
          {hasActiveFilters && (guides.length > 0 || current.status === 'error') && (
            <button type="button" className="ds-btn ds-btn--sm" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
      </Panel>

      <div className={`guides-content${paneShown ? '' : ' is-list-only'}`}>
        <div className="guides-list-col">
          <DataTable
            className="guides-table"
            columns={COLUMNS}
            rows={guides}
            caption="Money-making guides"
            // The order is the route's own, chosen in the toolbar (above).
            sortable={false}
            onRowClick={(guide) => showGuide(guide.id)}
            selectedKey={typeof requestedId === 'number' ? requestedId : null}
            rowActionLabel="Open this guide"
            rowActionHeader="Open"
            arrangement={arrangement}
            onArrangementChange={setView}
            loading={loading}
            loadingLabel="Loading guides"
            error={
              current.status === 'error' ? (
                <ErrorState message={current.message} onRetry={retryList} />
              ) : null
            }
            empty={emptyNode}
          />

          {!loading && total > PAGE_SIZE && (
            <nav className="guides-pagination" aria-label="Guides pages">
              <button
                type="button"
                className="ds-btn ds-btn--sm"
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                disabled={offset === 0}
              >
                <ArrowLeftIcon size={14} />
                Previous
              </button>
              <span className="guides-caption">
                Page {Math.floor(offset / PAGE_SIZE) + 1} of {Math.max(1, Math.ceil(total / PAGE_SIZE))} ·{' '}
                {formatNumber(total)} {total === 1 ? 'guide' : 'guides'}
              </span>
              <button
                type="button"
                className="ds-btn ds-btn--sm"
                onClick={() => setOffset(offset + PAGE_SIZE)}
                disabled={offset + PAGE_SIZE >= total}
              >
                Next
                <ArrowRightIcon size={14} />
              </button>
            </nav>
          )}
        </div>

        {/* The reading pane: the open guide beside the list, staying in view
            while the list scrolls past it (Guides.css). It waits for the list
            to have something to pick: an empty or failed list teaches once,
            in its own state. */}
        {paneShown && (
          <div className="guides-detail-col">
            <Section fill scroll className="guides-detail">
              {detailState === null ? (
                <EmptyState
                  icon={BookIcon}
                  title="No guide selected"
                  hint="Pick a guide from the list to read its requirements and method here."
                />
              ) : detailState.status === 'idle' ? (
                <>
                  <SkeletonStats count={1} label="Loading the guide's figure" />
                  <SkeletonList rows={4} label="Loading the guide" />
                </>
              ) : detailState.status === 'error' ? (
                <ErrorState
                  message={detailState.message}
                  onRetry={() => setDetailAttempt((n) => n + 1)}
                />
              ) : (
                <GuideDetail
                  guide={openGuide}
                  busyAction={busyAction}
                  lastCopy={lastCopy}
                  message={message}
                  onEdit={startEditing}
                  onRefresh={handleRefresh}
                  onReset={() => setConfirmReset(true)}
                  onDuplicate={handleDuplicate}
                  onDelete={() => setConfirmDelete(true)}
                  onOpenCopy={showGuide}
                />
              )}
            </Section>
          </div>
        )}
      </div>

      {editor && (
        <GuideEditor
          form={editor.form}
          error={editor.error}
          saving={editor.saving}
          onChange={(form) => setEditor((previous) => ({ ...previous, form }))}
          onAddRequirement={() =>
            setEditor((previous) => ({
              ...previous,
              form: { ...previous.form, requirements: [...previous.form.requirements, { type: '', label: '' }] }
            }))
          }
          onRemoveRequirement={(index) =>
            setEditor((previous) => ({
              ...previous,
              form: {
                ...previous.form,
                requirements: previous.form.requirements.filter((_, i) => i !== index)
              }
            }))
          }
          onSave={handleSave}
          onClose={() => setEditor(null)}
        />
      )}

      {confirmDelete && openGuide && (
        <ConfirmModal
          title="Delete this guide copy?"
          message={`"${openGuide.name}" will be permanently removed. The original wiki guide stays available.`}
          confirmLabel="Delete guide"
          busy={busyAction === 'delete'}
          busyLabel="Deleting…"
          onConfirm={handleDelete}
          onCancel={() => setConfirmDelete(false)}
        />
      )}

      {confirmReset && openGuide && (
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
