import { useState, useEffect, useCallback } from 'react';
import {
  getMethods, createMethod, updateMethod, deleteMethod,
  searchItems, getApiErrorMessage
} from '../api';
// The shared codec is a UMD module (CJS + browser global). Vite only converts
// CJS inside node_modules, so this import is for the side effect of evaluating
// it — in the browser it registers itself on `self` as MethodCodec.
import '../../../shared/methodCodec.js';
import '../../../shared/wikiUrl.js';

const MethodCodec = typeof self !== 'undefined' ? self.MethodCodec : undefined;
const _WikiUrl = typeof self !== 'undefined' ? self.WikiUrl : undefined;
const isWikiPageUrl = (value) => (_WikiUrl ? _WikiUrl.isWikiPageUrl(value) : false);
import { formatGp, formatNumber } from '../money';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import ItemIcon from '../components/ItemIcon';
import WikiLink from '../components/WikiLink';
import { EditIcon } from '../components/icons';
import '../styles/MyMethods.css';

const CATEGORY_OPTIONS = ['processing', 'production', 'gathering', 'combat', 'other'];
const REQUIREMENT_TYPES = ['skill', 'quest', 'item', 'other'];
// Mirrors the Intensity column on the wiki's money-making guide tables.
const INTENSITY_OPTIONS = ['Low', 'Medium', 'High'];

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
  inputs: [],   // {id, name, quantity, price} — price stored at pick time for display
  outputs: [],
  requirements: [] // {type, label}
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
      price: i.price ?? 0
    })),
    outputs: (method.outputs || []).map((o) => ({
      id: o.id,
      name: o.name,
      quantity: o.quantity,
      price: o.price ?? 0
    })),
    requirements: (method.requirements || []).map((r) => ({ type: r.type, label: r.label }))
  };
}

function MyMethods() {
  const [methods, setMethods] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionMessage, setActionMessage] = useState(null);

  // Import-from-code box
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);

  // Editor: null = closed, 'new' = creating, number = editing that method id
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  // Mini item picker (shared by the inputs/outputs editors)
  const [pickerFor, setPickerFor] = useState(null); // 'inputs' | 'outputs' | null
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerResults, setPickerResults] = useState([]);
  const [pickerSearching, setPickerSearching] = useState(false);

  // Per-row UI state
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [shareCode, setShareCode] = useState(null);
  const [copied, setCopied] = useState(false);

  const fetchMethods = useCallback(async () => {
    try {
      setLoading(true);
      // limit 200 is the server's page cap (middleware/queryParams.js); the
      // list answers with everything up to it — a larger ask is a 422 now.
      const response = await getMethods({ limit: 200 });
      setMethods((response.data.methods || []).filter((m) => m.source === 'custom'));
      setError(null);
    } catch (err) {
      console.error('Fetch error:', err);
      setError(getApiErrorMessage(err, 'Failed to load methods'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMethods();
  }, [fetchMethods]);

  // ---- Import from pasted share link/code ----

  const handleImport = async () => {
    const raw = importText.trim();
    if (!raw || importing) return;
    try {
      setImporting(true);
      setError(null);
      const decoded = MethodCodec.decodeMethod(raw);
      await createMethod(decodedToPayload(decoded));
      setImportText('');
      const wikiNote = decoded.wiki_url && !isWikiPageUrl(decoded.wiki_url)
        ? ' The wiki address in this link is not a runescape.wiki page, so it was not imported'
        : '';
      setActionMessage({
        type: 'success',
        text: `Imported "${decoded.name}" into My Methods.${wikiNote}`
      });
      await fetchMethods();
    } catch (err) {
      console.error('Import error:', err);
      // Covers both codec errors (plain Error) and API errors (axios)
      setError(getApiErrorMessage(err, 'Import failed. Check the share code and try again.'));
    } finally {
      setImporting(false);
    }
  };

  // ---- Editor ----

  const startCreate = () => {
    setEditingId('new');
    setForm(EMPTY_FORM);
    setPickerFor(null);
    setError(null);
    setActionMessage(null);
  };

  const startEdit = (method) => {
    setEditingId(method.id);
    setForm(methodToForm(method));
    setPickerFor(null);
    setError(null);
    setActionMessage(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setPickerFor(null);
    setError(null);
  };

  const setField = (field, value) => setForm((f) => ({ ...f, [field]: value }));

  const handleSave = async (e) => {
    e.preventDefault();
    if (saving) return;

    const name = form.name.trim();
    if (!name) {
      setError('Method name is required');
      return;
    }

    const payload = {
      name,
      skill: form.skill.trim(),
      category: form.category,
      members: form.members,
      intensity: form.intensity,
      description: form.description.trim(),
      requirements: form.requirements
        .filter((r) => r.label.trim())
        .map((r) => ({ type: r.type, label: r.label.trim() })),
      inputs: form.inputs.map((i) => ({
        id: i.id,
        name: i.name,
        quantity: Math.max(1, Math.floor(Number(i.quantity) || 1))
      })),
      outputs: form.outputs.map((o) => ({
        id: o.id,
        name: o.name,
        quantity: Math.max(1, Math.floor(Number(o.quantity) || 1))
      })),
      base_xp: Math.max(0, Number(form.base_xp) || 0),
      iterations_per_hour: Math.max(0, Math.floor(Number(form.iterations_per_hour) || 0)),
      wiki_url: form.wiki_url.trim()
    };

    try {
      setSaving(true);
      setError(null);
      if (editingId === 'new') {
        await createMethod(payload);
        setActionMessage({ type: 'success', text: `Created "${name}".` });
      } else {
        await updateMethod(editingId, payload);
        setActionMessage({ type: 'success', text: `Saved changes to "${name}".` });
      }
      cancelEdit();
      await fetchMethods();
    } catch (err) {
      console.error('Save error:', err);
      setError(getApiErrorMessage(err, 'Failed to save method'));
    } finally {
      setSaving(false);
    }
  };

  // ---- Item picker ----

  const openPicker = (listName) => {
    setPickerFor(listName);
    setPickerQuery('');
    setPickerResults([]);
  };

  const closePicker = () => {
    setPickerFor(null);
    setPickerQuery('');
    setPickerResults([]);
  };

  const handlePickerSearch = async (e) => {
    e.preventDefault();
    if (!pickerQuery.trim()) return;
    try {
      setPickerSearching(true);
      const response = await searchItems(pickerQuery.trim());
      setPickerResults(response.data.items || []);
    } catch (err) {
      console.error('Item search error:', err);
      setError(getApiErrorMessage(err, 'Item search failed'));
    } finally {
      setPickerSearching(false);
    }
  };

  const pickItem = (item) => {
    setForm((f) => {
      const list = f[pickerFor];
      // Picking an item that is already in the list bumps its quantity
      // instead of adding a duplicate row.
      const existing = list.findIndex((it) => it.id === item.id);
      return {
        ...f,
        [pickerFor]:
          existing === -1
            ? [
                ...list,
                {
                  id: item.id,
                  name: item.name,
                  quantity: 1,
                  price: item.current?.price ?? 0
                }
              ]
            : list.map((it, i) =>
                i === existing ? { ...it, quantity: it.quantity + 1 } : it
              )
      };
    });
    closePicker();
  };

  // ---- List item actions ----

  const handleDelete = async (method) => {
    try {
      setError(null);
      await deleteMethod(method.id);
      setDeleteConfirm(null);
      setActionMessage({ type: 'success', text: `Deleted "${method.name}".` });
      if (editingId === method.id) cancelEdit();
      await fetchMethods();
    } catch (err) {
      console.error('Delete error:', err);
      setError(getApiErrorMessage(err, 'Failed to delete method'));
    }
  };

  const handleShare = (method) => {
    setCopied(false);
    try {
      const url = MethodCodec.buildShareUrl(toSharePayload(method), window.location.origin);
      setShareCode({ id: method.id, url });
    } catch (err) {
      console.error('Share encode error:', err);
      setActionMessage({ type: 'error', text: err.message || 'Failed to build the share link' });
    }
  };

  const handleCopyShare = async () => {
    if (!shareCode) return;
    const ok = await copyToClipboard(shareCode.url);
    setCopied(ok);
    if (!ok) {
      setError('Could not access the clipboard — select the link and copy it manually.');
    }
  };

  // ---- Editors rendering ----

  const renderPicker = () => (
    <div className="picker-panel">
      {/* Not a <form>: this markup sits inside the method editor's <form>, and
          a nested form submits natively (issue #40) — the page navigates and
          the edit is lost. The Search button is type="button" and the field
          handles Enter itself, with preventDefault so Enter cannot implicitly
          submit the method form the field now belongs to. */}
      <div className="picker-search-form">
        <input
          type="text"
          value={pickerQuery}
          onChange={(e) => setPickerQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handlePickerSearch(e);
            }
          }}
          placeholder="Search for an item..."
          autoFocus
        />
        <button type="button" className="secondary-btn" onClick={handlePickerSearch} disabled={pickerSearching}>
          {pickerSearching ? 'Searching...' : 'Search'}
        </button>
        <button type="button" className="cancel-btn" onClick={closePicker}>
          Cancel
        </button>
      </div>
      {pickerResults.length > 0 && (
        <ul className="picker-results">
          {pickerResults.map((item) => (
            <li
              key={item.id}
              className="picker-result"
              title={
                item.current?.price !== undefined
                  ? `${formatGp(item.current.price, { compact: true })} each`
                  : undefined
              }
            >
              <button
                type="button"
                className="picker-result-button"
                onClick={() => pickItem(item)}
              >
                {item.icon && <ItemIcon src={item.icon} name={item.name} className="item-icon" />}
                <span className="picker-result-name">{item.name}</span>
                {item.current?.price !== undefined && (
                  <span className="picker-result-price">
                    {formatGp(item.current.price, { compact: true })}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {pickerResults.length === 0 && !pickerSearching && pickerQuery && (
        <p className="picker-empty">No items found — try another search.</p>
      )}
    </div>
  );

  const renderIoEditor = (listName, label) => {
    const items = form[listName];
    const listSum = items.reduce((sum, i) => sum + (i.price || 0) * i.quantity, 0);

    return (
      <div className="io-editor">
        <div className="io-editor-header">
          <h4>{label} ({items.length})</h4>
          {pickerFor !== listName && (
            <button type="button" className="secondary-btn small-btn" onClick={() => openPicker(listName)}>
              + Add item
            </button>
          )}
        </div>

        {pickerFor === listName && renderPicker()}

        {items.length === 0 ? (
          <p className="io-empty">No {label.toLowerCase()} yet.</p>
        ) : (
          <ul className="io-rows">
            {items.map((item, index) => (
              <li key={`${listName}-${item.id}`} className="io-row">
                <span className="io-row-name">{item.name}</span>
                <label className="io-row-qty">
                  Qty
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={item.quantity}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        [listName]: f[listName].map((it, i) =>
                          i === index
                            ? { ...it, quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) }
                            : it
                        )
                      }))
                    }
                  />
                </label>
                <span className="io-row-unit" title="Unit price when picked">
                  {item.price ? `${formatGp(item.price)} ea` : '—'}
                </span>
                <span className="io-row-total">
                  {formatGp((item.price || 0) * item.quantity)}
                </span>
                <button
                  type="button"
                  className="delete-btn"
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      [listName]: f[listName].filter((_, i) => i !== index)
                    }))
                  }
                  aria-label={`Remove ${item.name}`}
                >
                  Remove
                </button>
              </li>
            ))}
            <li className="io-row io-sum-row">
              <span>{label} total (pick-time prices)</span>
              <span>{formatGp(listSum)}</span>
            </li>
          </ul>
        )}
      </div>
    );
  };

  const inputsSum = form.inputs.reduce((sum, i) => sum + (i.price || 0) * i.quantity, 0);
  const outputsSum = form.outputs.reduce((sum, o) => sum + (o.price || 0) * o.quantity, 0);
  const liveProfit = outputsSum - inputsSum;

  return (
    <div className="my-methods-page">
      <div className="page-header">
        <h2 className="page-title">My Methods</h2>
        {editingId === null && (
          <button className="primary-btn" onClick={startCreate}>
            New Method
          </button>
        )}
      </div>

      <div className="import-box">
        <h3>Import from share link / code</h3>
        <p className="import-hint">
          Paste a method share link (or just the RS3M1 code) to add someone else&apos;s
          method to your list.
        </p>
        <div className="import-row">
          <textarea
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder="http://.../share#RS3M1... or RS3M1..."
            rows={2}
          />
          <button className="secondary-btn" onClick={handleImport} disabled={importing || !importText.trim()}>
            {importing ? 'Importing...' : 'Import'}
          </button>
        </div>
      </div>

      {actionMessage && (
        <div className={actionMessage.type === 'success' ? 'success-message' : 'error-message'} role={actionMessage.type === 'success' ? 'status' : 'alert'} aria-live={actionMessage.type === 'success' ? 'polite' : 'assertive'}>
          {actionMessage.text}
        </div>
      )}
      {error && <div className="error-message" role="alert" aria-live="assertive">{error}</div>}

      {editingId !== null && (
        <form onSubmit={handleSave} className="method-form">
          <h3>{editingId === 'new' ? 'New Method' : `Edit: ${form.name}`}</h3>

          <div className="form-grid">
            <label className="field">
              <span>Name *</span>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setField('name', e.target.value)}
                required
                maxLength={200}
              />
            </label>
            <label className="field">
              <span>Skill</span>
              <input
                type="text"
                value={form.skill}
                onChange={(e) => setField('skill', e.target.value)}
                placeholder="e.g. Herblore"
                maxLength={100}
              />
            </label>
            <label className="field">
              <span>Category</span>
              <select value={form.category} onChange={(e) => setField('category', e.target.value)}>
                {CATEGORY_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="field checkbox-field">
              <input
                type="checkbox"
                checked={form.members}
                onChange={(e) => setField('members', e.target.checked)}
              />
              <span>Members method</span>
            </label>
            <label className="field">
              <span>Intensity</span>
              <select
                value={form.intensity}
                onChange={(e) => setField('intensity', e.target.value)}
                aria-label="Method intensity"
              >
                <option value="">None</option>
                {INTENSITY_OPTIONS.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Base XP / iteration</span>
              <input
                type="number"
                min="0"
                step="0.1"
                value={form.base_xp}
                onChange={(e) => setField('base_xp', e.target.value)}
                placeholder="0"
              />
            </label>
            <label className="field">
              <span>Iterations / hour</span>
              <input
                type="number"
                min="0"
                step="1"
                value={form.iterations_per_hour}
                onChange={(e) => setField('iterations_per_hour', e.target.value)}
                placeholder="0"
              />
            </label>
          </div>

          <label className="field">
            <span>Description</span>
            <textarea
              value={form.description}
              onChange={(e) => setField('description', e.target.value)}
              rows={3}
              maxLength={5000}
              placeholder="How does this method work? Assumptions, banking, boosts..."
            />
          </label>

          <label className="field">
            <span>Wiki URL</span>
            <input
              type="text"
              value={form.wiki_url}
              onChange={(e) => setField('wiki_url', e.target.value)}
              placeholder="https://runescape.wiki/w/..."
              maxLength={500}
            />
            <span className="field-hint">
              Optional link to the runescape.wiki money-making guide for this method (copied from
              the browser address bar).
            </span>
          </label>

          {form.wiki_url.trim() && (
            isWikiPageUrl(form.wiki_url.trim())
              ? <WikiLink href={form.wiki_url.trim()} className="field-wiki-link" />
              : <span className="field-hint">Enter a runescape.wiki page address, like https://runescape.wiki/w/…</span>
          )}

          <div className="form-sections">
            {renderIoEditor('inputs', 'Inputs')}
            {renderIoEditor('outputs', 'Outputs')}
          </div>

          <div className="requirements-editor">
            <div className="io-editor-header">
              <h4>Requirements ({form.requirements.length})</h4>
              <button
                type="button"
                className="secondary-btn small-btn"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    requirements: [...f.requirements, { type: 'skill', label: '' }]
                  }))
                }
              >
                + Add requirement
              </button>
            </div>
            {form.requirements.length === 0 ? (
              <p className="io-empty">No requirements listed.</p>
            ) : (
              <ul className="req-rows">
                {form.requirements.map((req, index) => (
                  <li key={index} className="req-row">
                    <select
                      value={req.type}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          requirements: f.requirements.map((r, i) =>
                            i === index ? { ...r, type: e.target.value } : r
                          )
                        }))
                      }
                      aria-label={`Requirement ${index + 1} type`}
                    >
                      {REQUIREMENT_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={req.label}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          requirements: f.requirements.map((r, i) =>
                            i === index ? { ...r, label: e.target.value } : r
                          )
                        }))
                      }
                      placeholder="e.g. Herblore 45"
                      maxLength={300}
                      aria-label={`Requirement ${index + 1} label`}
                    />
                    <button
                      type="button"
                      className="delete-btn"
                      onClick={() =>
                        setForm((f) => ({
                          ...f,
                          requirements: f.requirements.filter((_, i) => i !== index)
                        }))
                      }
                      aria-label="Remove requirement"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="form-summary">
            <span>
              Est. profit per iteration:{' '}
              <strong className={profitClass(liveProfit)}>
                {formatGp(liveProfit)}
              </strong>
            </span>
            <span className="form-summary-note">
              (based on pick-time prices — the server recalculates with live prices on save)
            </span>
          </div>

          <div className="form-actions">
            <button type="submit" className="primary-btn" disabled={saving}>
              {saving ? 'Saving...' : editingId === 'new' ? 'Create Method' : 'Save Changes'}
            </button>
            <button type="button" className="cancel-btn" onClick={cancelEdit}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <SkeletonList rows={4} label="Loading your methods" />
      ) : methods.length === 0 ? (
        <EmptyState
          icon={EditIcon}
          title="No custom methods yet"
          hint="Build your own money-making method with inputs and outputs, or import a shared one above."
          actionLabel="New Method"
          onAction={startCreate}
        />
      ) : (
        <ul className="my-method-list">
          {methods.map((method) => (
            <li key={method.id} className="my-method-card">
              <div className="my-method-row">
                <div className="method-main">
                  <div className="method-title-line">
                    <span className="method-name">{method.name}</span>
                    {method.skill && <span className="skill-badge">{method.skill}</span>}
                    {method.intensity && (
                      <span className="intensity-badge">Intensity: {method.intensity}</span>
                    )}
                    <span className={`access-tag ${method.members ? 'members' : 'f2p'}`}>
                      {method.members ? 'Members' : 'F2P'}
                    </span>
                  </div>
                  <div className="metric-sub">
                    <span className={profitClass(method.profitPerIteration)}>
                      {formatGp(method.profitPerIteration, { compact: true })}/iter
                    </span>
                    {method.profitPerHour !== null && method.profitPerHour !== undefined && (
                      <span className={profitClass(method.profitPerHour)}>
                        {formatGp(method.profitPerHour, { compact: true })}/hr
                      </span>
                    )}
                    {method.iterations_per_hour ? (
                      <span className="trend-neutral">
                        {formatNumber(method.iterations_per_hour, { compact: true })} iter/hr
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="my-method-actions">
                  <button className="secondary-btn" onClick={() => startEdit(method)}>
                    Edit
                  </button>
                  <button className="secondary-btn" onClick={() => handleShare(method)}>
                    Share
                  </button>
                  <button
                    className="delete-btn"
                    onClick={() => setDeleteConfirm(method.id)}
                    aria-label={`Delete method ${method.name}`}
                  >
                    Delete
                  </button>
                </div>
              </div>

              {shareCode && shareCode.id === method.id && (
                <div className="share-box">
                  <input
                    type="text"
                    readOnly
                    value={shareCode.url}
                    onFocus={(e) => e.target.select()}
                  />
                  <button className="secondary-btn" onClick={handleCopyShare}>
                    Copy
                  </button>
                  {copied && <span className="copied-flag" role="status" aria-live="polite">Copied!</span>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {deleteConfirm !== null && (
        <ConfirmModal
          title="Delete this method?"
          message={`"${methods.find((m) => m.id === deleteConfirm)?.name}" will be permanently deleted.`}
          confirmLabel="Delete method"
          onConfirm={() => handleDelete(methods.find((m) => m.id === deleteConfirm))}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default MyMethods;
