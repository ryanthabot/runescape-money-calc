import { useCallback, useEffect, useRef, useState } from 'react';
import { getMethods, createMethod, updateMethod, deleteMethod, getApiErrorMessage } from '../api';
import useChunkedList, { CHUNK_FAILED_MESSAGE } from '../useChunkedList';
import MethodCodec from '../methodCodec';
import MethodForm, { CATEGORY_OPTIONS, INTENSITY_OPTIONS } from '../components/MethodForm';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import Badge from '../components/Badge';
import Modal from '../components/Modal';
import PageHeader from '../components/PageHeader';
import WikiLink from '../components/WikiLink';
import { ShareLinkDialog } from '../components/MethodShare';
import { Field, TextArea } from '../components/FormControls';
import { EditIcon, LinkIcon, PlusIcon, TrashIcon } from '../components/icons';
import GpFigure from '../gpFigure';
import { MISSING, formatNumber } from '../money';
import { trendClass } from '../trendClass';
import { isWikiPageUrl } from '../isWikiPage';
import { buildShareLink, checkDecodedMethod, checkShareCodeLength } from '../shareCodeLimits';
import { sortRows } from '../sortRows';
import { useLayout } from '../context/LayoutContext';
import '../styles/MyMethods.css';

// The list opens on the best method; one with no profit to show stays last
// (sortRows keeps a missing figure last whichever way a column sorts).
const DEFAULT_SORT = [{ name: 'profitPerHour', direction: 'desc' }];

const EMPTY_FORM = {
  name: '',
  skill: '',
  category: 'processing',
  members: true,
  intensity: '',
  description: '',
  base_xp: '',
  iterations_per_hour: '',
  wiki_url: '',
  inputs: [],   // {id, name, quantity, price, wiki_url, icon} — price as at picking, for display
  outputs: [],
  requirements: [] // {type, label}
};

// The list's one query: the page has no filters, so the key never changes.
// A save re-reads it through the hook's refresh.
const LIST_KEY = 'my-methods';

// The server's page cap (middleware/queryParams.js); a larger ask is a 422.
const PAGE_SIZE = 200;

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

// Decoded share methods use compact item keys ({id, n, q}); map them back to
// the friendly field names the create endpoint expects.
function decodedToPayload(decoded) {
  return {
    name: decoded.name,
    skill: decoded.skill || '',
    category: 'other',
    members: decoded.members,
    intensity: decoded.intensity || '',
    description: decoded.description || '',
    requirements: (decoded.requirements || []).map((r) => ({ type: r.type, label: r.label })),
    inputs: (decoded.inputs || []).map((i) => ({ id: i.id, name: i.n, quantity: i.q })),
    outputs: (decoded.outputs || []).map((o) => ({ id: o.id, name: o.n, quantity: o.q })),
    base_xp: decoded.base_xp || 0,
    iterations_per_hour: decoded.iterations_per_hour || 0,
    wiki_url: isWikiPageUrl(decoded.wiki_url) ? decoded.wiki_url : ''
  };
}

function methodToForm(method) {
  return {
    name: method.name || '',
    skill: method.skill || '',
    category: CATEGORY_OPTIONS.includes(method.category) ? method.category : 'other',
    members: !!method.members,
    intensity: INTENSITY_OPTIONS.includes(method.intensity) ? method.intensity : '',
    description: method.description || '',
    base_xp: method.base_xp ?? '',
    iterations_per_hour: method.iterations_per_hour ?? '',
    wiki_url: method.wiki_url || '',
    inputs: (method.inputs || []).map((i) => ({
      id: i.id,
      name: i.name,
      quantity: i.quantity,
      price: i.price ?? null,
      wiki_url: i.wiki_url ?? null
    })),
    outputs: (method.outputs || []).map((o) => ({
      id: o.id,
      name: o.name,
      quantity: o.quantity,
      price: o.price ?? null,
      wiki_url: o.wiki_url ?? null
    })),
    requirements: (method.requirements || []).map((r) => ({ type: r.type, label: r.label }))
  };
}

function MyMethods() {
  // The layout sets the arrangement the list opens on (Cards: a card grid;
  // Ledger and Panels: the dense table); the view switch overrides it for
  // this visit.
  const { layout } = useLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  // The list, one page at a time through the shared chunked-list machine:
  // the server ranks by profit and caps a page at 200 rows, so a longer list
  // answers its total and the page loads the rest as the table's sentinel
  // reaches the end — a player's own methods are never silently capped
  // (#1173). origin=custom scopes the answer to the player's own methods, so
  // the page never depends on how many seed/wiki methods outrank them; the
  // client-side filter stays as a belt. The hook never reorders rows; the
  // table's sort stack over the loaded rows below is the order on screen.
  const loadChunk = useCallback(
    (offset) =>
      getMethods({ origin: 'custom', limit: PAGE_SIZE, offset }).then((response) => {
        const data = response.data || {};
        return {
          items: (data.methods || []).filter((m) => m.source === 'custom'),
          total: data.total ?? (data.methods || []).length
        };
      }),
    []
  );
  const messageFromError = useCallback(
    (err) => getApiErrorMessage(err, 'Failed to load methods'),
    []
  );
  const reportChunkError = useCallback((err) => {
    console.error('Fetch error:', err);
  }, []);

  // The player's lists are short ones that scroll with the page (direction.md
  // 6.11), so the page keeps its own scrolling — until the first answer says
  // the list is longer than one server page, and then the shared frame takes
  // over: the sentinel must only report the end when the player reaches it,
  // not on a list whose whole height is the page's (issue 1173). Set once and
  // left on for the visit — a frame that vanishes when the last page lands
  // would move the page under the player.
  const [paged, setPaged] = useState(false);
  const reportChunk = useCallback(
    (data) => {
      if (data && data.total > PAGE_SIZE) setPaged(true);
    },
    []
  );

  const {
    list: current,
    loading,
    loadingMore,
    chunkFailed,
    refreshing,
    retry: retryList,
    retryChunk,
    refresh,
    loadMore
  } = useChunkedList({
    key: LIST_KEY,
    fetchChunk: loadChunk,
    getErrorMessage: messageFromError,
    onChunkLoad: reportChunk,
    onChunkError: reportChunkError
  });

  // A save that creates or moves a method can rank it beyond the pages
  // already loaded (the server orders by profit; the create answer carries
  // the row, not where it landed). Chase the pages until the saved method is
  // on the list or the list is complete — then hand the row to the table as
  // one request to bring it into view (#1245): membership in the loaded list
  // never meant "on screen", for the frame's scroll container holds hundreds
  // of rows below the fold. The pending id clears during render once there is
  // nothing left to wait for — after the save's own re-read has landed, not
  // during it; the pages themselves come from the hook's own loadMore, one at
  // a time. Each save makes a new request, so saving the same method again
  // scrolls to it again.
  const [pendingId, setPendingId] = useState(null);
  const [scrollTarget, setScrollTarget] = useState(null); // { key } — one request
  const pendingOnScreen =
    pendingId !== null &&
    current.status === 'ready' &&
    current.items.some((method) => method.id === pendingId);
  const listComplete = current.status === 'ready' && current.items.length >= current.total;
  const pendingChasing =
    pendingId !== null && current.status === 'ready' && !refreshing && !pendingOnScreen && !listComplete;
  if (pendingId !== null && current.status === 'ready' && !refreshing && !pendingChasing) {
    setPendingId(null);
    // The row is on the list (or the list is complete without it — there is
    // nothing to bring into view then, and the chase just ends).
    if (pendingOnScreen) setScrollTarget({ key: pendingId });
  }
  useEffect(() => {
    if (!pendingChasing) return;
    loadMore();
  }, [pendingChasing, loadMore]);

  const [sortKeys, setSortKeys] = useState(DEFAULT_SORT);
  const [notice, setNotice] = useState(null); // { type: 'success' | 'error', text }

  // Editor: null = closed, otherwise { id ('new' when creating), form, error, saveError }.
  const [editor, setEditor] = useState(null);
  const [saving, setSaving] = useState(false);

  // Import from a pasted share link or code: null = closed.
  const [importer, setImporter] = useState(null);
  const [importing, setImporting] = useState(false);

  // Share: null = closed, otherwise the method and its link.
  const [sharing, setSharing] = useState(null);

  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleting, setDeleting] = useState(false);
  // The dialog's save button, which sits in its footer outside the form.
  const saveButtonRef = useRef(null);

  const methods = sortRows(current.items, sortKeys);

  // ---- Editor ----

  const startCreate = () => {
    setEditor({ id: 'new', form: EMPTY_FORM, error: null, saveError: null });
    setNotice(null);
  };

  const startEdit = (method) => {
    setEditor({ id: method.id, form: methodToForm(method), error: null, saveError: null });
    setNotice(null);
  };

  const setField = useCallback((field, value) => {
    setEditor((prev) =>
      prev
        ? {
            ...prev,
            error: field === 'name' ? null : prev.error,
            form: { ...prev.form, [field]: value }
          }
        : prev
    );
  }, []);

  const handleSave = async (event) => {
    event?.preventDefault();
    if (!editor || saving) return;

    const name = editor.form.name.trim();
    if (!name) {
      setEditor((prev) => (prev ? { ...prev, error: 'Method name is required' } : prev));
      return;
    }

    const payload = {
      name,
      skill: editor.form.skill.trim(),
      category: editor.form.category,
      members: editor.form.members,
      intensity: editor.form.intensity,
      description: editor.form.description.trim(),
      requirements: editor.form.requirements
        .filter((r) => r.label.trim())
        .map((r) => ({ type: r.type, label: r.label.trim() })),
      inputs: editor.form.inputs.map((i) => ({
        id: i.id,
        name: i.name,
        quantity: Math.max(1, Math.floor(Number(i.quantity) || 1))
      })),
      outputs: editor.form.outputs.map((o) => ({
        id: o.id,
        name: o.name,
        quantity: Math.max(1, Math.floor(Number(o.quantity) || 1))
      })),
      base_xp: Math.max(0, Number(editor.form.base_xp) || 0),
      iterations_per_hour: Math.max(0, Math.floor(Number(editor.form.iterations_per_hour) || 0)),
      wiki_url: editor.form.wiki_url.trim()
    };

    try {
      setSaving(true);
      if (editor.id === 'new') {
        const created = await createMethod(payload);
        // The created method may rank beyond the loaded pages: chase it.
        setPendingId(created?.data?.method?.id ?? null);
        setNotice({ type: 'success', text: `Created "${name}".` });
      } else {
        await updateMethod(editor.id, payload);
        // The save can move the method's rank: chase it to its new place.
        setPendingId(editor.id);
        setNotice({ type: 'success', text: `Saved changes to "${name}".` });
      }
      setEditor(null);
      refresh();
    } catch (err) {
      console.error('Save error:', err);
      setEditor((prev) =>
        prev ? { ...prev, saveError: getApiErrorMessage(err, 'Failed to save method') } : prev
      );
    } finally {
      setSaving(false);
    }
  };

  // ---- Import from a pasted share link or code ----

  const handleImport = async () => {
    const raw = importer?.text.trim();
    if (!raw || importing) return;
    try {
      setImporting(true);
      checkShareCodeLength(raw);
      const decoded = checkDecodedMethod(MethodCodec.decodeMethod(raw));
      const created = await createMethod(decodedToPayload(decoded));
      // An imported method can rank beyond the loaded pages: chase it.
      setPendingId(created?.data?.method?.id ?? null);
      const wikiNote =
        decoded.wiki_url && !isWikiPageUrl(decoded.wiki_url)
          ? ' The wiki address in this link is not a runescape.wiki page, so it was not imported'
          : '';
      setNotice({ type: 'success', text: `Imported "${decoded.name}" into My Methods.${wikiNote}` });
      setImporter(null);
      refresh();
    } catch (err) {
      console.error('Import error:', err);
      // Covers both codec errors (plain Error) and API errors (axios).
      setImporter((prev) =>
        prev
          ? { ...prev, error: getApiErrorMessage(err, 'Import failed. Check the share code and try again.') }
          : prev
      );
    } finally {
      setImporting(false);
    }
  };

  // ---- Share and delete ----

  const openShare = (method) => {
    try {
      setSharing({
        name: method.name,
        url: buildShareLink(toSharePayload(method), window.location.origin)
      });
    } catch (err) {
      console.error('Share encode error:', err);
      setNotice({ type: 'error', text: err.message || 'Failed to build the share link' });
    }
  };

  const handleDelete = async (method) => {
    try {
      setDeleting(true);
      await deleteMethod(method.id);
      setDeleteConfirm(null);
      setNotice({ type: 'success', text: `Deleted "${method.name}".` });
      refresh();
    } catch (err) {
      console.error('Delete error:', err);
      setDeleteConfirm(null);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to delete method') });
    } finally {
      setDeleting(false);
    }
  };

  const columns = [
    {
      key: 'name',
      label: 'Method',
      sortable: true,
      card: 'title',
      // A method that cites a wiki page links there by its name, as an item
      // row does; the row's own actions are the buttons in the last column.
      render: (method) => (
        <>
          {isWikiPageUrl(method.wiki_url) ? (
            <WikiLink href={method.wiki_url} label={method.name} showIcon={false} />
          ) : (
            <span>{method.name}</span>
          )}
          {method.skill && <Badge variant="gold">{method.skill}</Badge>}
        </>
      )
    },
    {
      key: 'profitPerHour',
      label: 'Profit / hour',
      numeric: true,
      sortable: true,
      card: 'emphasis',
      render: (method) => <GpFigure signed compact value={method.profitPerHour} />,
      className: (method) => trendClass(method.profitPerHour)
    },
    {
      key: 'profitPerIteration',
      label: 'Profit / iteration',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (method) => <GpFigure signed compact value={method.profitPerIteration} />,
      className: (method) => trendClass(method.profitPerIteration)
    },
    {
      key: 'iterations_per_hour',
      label: 'Iterations / hour',
      numeric: true,
      sortable: true,
      card: 'line',
      render: (method) =>
        method.iterations_per_hour == null
          ? MISSING
          : formatNumber(method.iterations_per_hour, { compact: true })
    },
    {
      key: 'intensity',
      label: 'Intensity',
      sortable: true,
      card: 'line',
      render: (method) => method.intensity || MISSING
    },
    {
      key: 'members',
      label: 'Access',
      sortable: true,
      card: 'line',
      render: (method) => (method.members ? 'Members' : 'F2P')
    },
    {
      key: 'actions',
      label: 'Actions',
      card: 'line',
      className: () => 'my-methods-actions',
      render: (method) => (
        <>
          <button type="button" className="ds-btn ds-btn--sm" onClick={() => startEdit(method)}>
            Edit
          </button>
          <button type="button" className="ds-btn ds-btn--sm" onClick={() => openShare(method)}>
            Share
          </button>
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            onClick={() => setDeleteConfirm(method)}
            aria-label={`Delete method ${method.name}`}
            title="Delete"
          >
            <TrashIcon size={16} />
          </button>
        </>
      )
    }
  ];

  const unknownPrices = methods.some((method) => method.prices_known === false);

  return (
    <div className={paged ? 'my-methods-page my-methods-page--paged' : 'my-methods-page'}>
      <PageHeader
        title="My Methods"
        subtitle="What each of your own methods makes an hour, at live Grand Exchange prices."
        attribution
        actions={
          <>
            <button
              type="button"
              className="ds-btn"
              onClick={() => setImporter({ text: '', error: null })}
            >
              <LinkIcon size={16} />
              Import from link
            </button>
            <button type="button" className="ds-btn ds-btn--primary" onClick={startCreate}>
              <PlusIcon size={16} />
              New Method
            </button>
          </>
        }
      />

      {notice && (
        <div
          className={notice.type === 'success' ? 'success-message' : 'error-message'}
          role={notice.type === 'success' ? 'status' : 'alert'}
          aria-live={notice.type === 'success' ? 'polite' : 'assertive'}
        >
          {notice.text}
        </div>
      )}

      <div className="my-methods-list">
        <DataTable
          className="my-methods-table"
          columns={columns}
          rows={methods}
          caption="Your methods"
          defaultSort={DEFAULT_SORT}
          onSortChange={setSortKeys}
          arrangement={arrangement}
          onArrangementChange={setView}
          loading={loading}
          loadingLabel="Loading your methods"
          error={
            current.status === 'error' ? (
              <ErrorState message={current.message} onRetry={retryList} />
            ) : null
          }
          loadMoreError={
            chunkFailed ? (
              <ErrorState message={CHUNK_FAILED_MESSAGE} onRetry={retryChunk}>
                <p className="error-state-detail">{current.message}</p>
              </ErrorState>
            ) : null
          }
          onEndReached={paged ? loadMore : undefined}
          loadingMore={loadingMore}
          scrollToRow={scrollTarget}
          empty={
            <EmptyState
              icon={EditIcon}
              title="No custom methods yet"
              hint="Build your own money-making method with inputs and outputs, or import one from a share link."
              actionLabel="New Method"
              onAction={startCreate}
            />
          }
        />
        {/* How far a long list has loaded: worth saying only while more
            remains, and the sentinel pulls the rest in as it is reached. */}
        {!loading &&
          current.status === 'ready' &&
          current.items.length > 0 &&
          current.items.length < current.total && (
            <p className="my-methods-caption" aria-live="polite">
              Showing {formatNumber(current.items.length)} of {formatNumber(current.total)} methods
            </p>
          )}
        {unknownPrices && (
          <p className="my-methods-note">
            — an item in the method has no Grand Exchange price, so its profit is unknown.
          </p>
        )}
      </div>

      {editor && (
        <Modal
          size="lg"
          title={editor.id === 'new' ? 'New Method' : `Edit: ${editor.form.name}`}
          icon={<EditIcon size={20} />}
          onClose={() => setEditor(null)}
          busy={saving}
          footer={
            <>
              <button
                type="button"
                className="ds-btn"
                onClick={() => setEditor(null)}
                disabled={saving}
              >
                Cancel
              </button>
              {/* The dialog's action row is outside the scrolling body, so
                  the save button reaches the form by its id. */}
              <button
                ref={saveButtonRef}
                type="submit"
                form="method-form"
                className="ds-btn ds-btn--primary"
                disabled={saving}
              >
                {saving && <span className="ds-btn-spinner" aria-hidden="true" />}
                {saving ? 'Saving…' : editor.id === 'new' ? 'Create Method' : 'Save Changes'}
              </button>
            </>
          }
        >
          {editor.saveError && <ErrorState message={editor.saveError} onRetry={handleSave} />}
          <form
            id="method-form"
            noValidate
            onSubmit={handleSave}
            onKeyDown={(event) => {
              // Enter in a single-line field saves, through the dialog's one
              // primary action. The field that handles Enter itself (the
              // item picker's search) has already prevented the event.
              if (event.key !== 'Enter' || event.defaultPrevented) return;
              const field = event.target;
              if (field.tagName !== 'INPUT' || !['text', 'number'].includes(field.type)) return;
              event.preventDefault();
              if (!saveButtonRef.current?.disabled) saveButtonRef.current?.click();
            }}
          >
            <MethodForm form={editor.form} onChange={setField} errors={{ name: editor.error }} />
          </form>
        </Modal>
      )}

      {importer && (
        <Modal
          title="Import from share link"
          icon={<LinkIcon size={20} />}
          onClose={() => setImporter(null)}
          busy={importing}
          footer={
            <>
              <button
                type="button"
                className="ds-btn"
                onClick={() => setImporter(null)}
                disabled={importing}
              >
                Cancel
              </button>
              <button
                type="button"
                className="ds-btn ds-btn--primary"
                onClick={handleImport}
                disabled={importing || !importer.text.trim()}
              >
                {importing && <span className="ds-btn-spinner" aria-hidden="true" />}
                {importing ? 'Importing…' : 'Import'}
              </button>
            </>
          }
        >
          {importer.error && <ErrorState message={importer.error} onRetry={handleImport} />}
          <Field
            label="Share link or code"
            hint="Paste a method’s share link or its RS3M1 code to add it to your list."
          >
            <TextArea
              rows={2}
              value={importer.text}
              onChange={(event) =>
                setImporter((prev) => (prev ? { ...prev, text: event.target.value, error: null } : prev))
              }
              placeholder="http://.../share#RS3M1... or RS3M1..."
              spellCheck={false}
            />
          </Field>
        </Modal>
      )}

      {sharing && (
        <ShareLinkDialog
          name={sharing.name}
          url={sharing.url}
          onClose={() => setSharing(null)}
        />
      )}

      {deleteConfirm !== null && (
        <ConfirmModal
          title="Delete this method?"
          message={`"${deleteConfirm.name}" will be permanently deleted.`}
          confirmLabel="Delete method"
          busy={deleting}
          onConfirm={() => handleDelete(deleteConfirm)}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default MyMethods;
