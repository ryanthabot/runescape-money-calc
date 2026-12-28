import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getTrades,
  createTrade,
  updateTrade,
  deleteTrade,
  exportTrades,
  getApiErrorMessage
} from '../api';
import { useLayout } from '../context/LayoutContext';
import Badge from '../components/Badge';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, Select, TextArea, TextInput } from '../components/FormControls';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import ItemPicker from '../components/ItemPicker';
import Modal from '../components/Modal';
import Money from '../components/Money';
import MoneyInput from '../components/MoneyInput';
import Note from '../components/Note';
import OfferReader from '../components/OfferReader';
import PageHeader from '../components/PageHeader';
import Section from '../components/Section';
import SkeletonStats from '../components/SkeletonStats';
import Stat from '../components/Stat';
import UnknownFigure from '../components/UnknownFigure';
import {
  AlertIcon,
  DownloadIcon,
  PlusIcon,
  ScanIcon,
  SearchIcon,
  SearchXIcon,
  SwapIcon,
  TrashIcon
} from '../components/icons';
import { downloadBlob } from '../download';
import { formatDateLong, formatTimestamp } from '../dateTime';
import { formatNumber } from '../money';
import { buildTradedAt, localDate, localTime, splitTradedAt } from '../tradeDates';
import useChunkedList, { CHUNK_FAILED_MESSAGE } from '../useChunkedList';
import '../styles/Trades.css';

// Trades: the trade log, the player's own record of what they bought and
// sold on the Grand Exchange (docs/design/direction.md, section 6.17). Every
// figure is the one the player entered: nothing here is priced live, and the
// page says so. It is composed from the shared parts: the page header with
// the count and the two actions, a strip of what the loaded trades moved, the
// filters as the shared toolbar, the shared DataTable in the log's own order
// (newest first), and the add and edit dialog on the shared form controls
// with the shared item picker.

// The backend caps `limit` at 200: the list loads in full chunks of that many
// and appends them as the table's sentinel comes into view.
const CHUNK_SIZE = 200;

// The server's cap for quantity and price_each (middleware/validate.js).
const MAX_INT = 1000000000;
// The server's cap for a note.
const NOTES_MAX = 5000;
// The name the export is saved under: the server's own filename.
const EXPORT_FILE = 'trades.csv';

const DIRECTION_OPTIONS = [
  { value: 'buy', label: 'Buy' },
  { value: 'sell', label: 'Sell' }
];

// The filters: the item (as the picker chose it), and an inclusive From/To
// range of days.
const EMPTY_FILTERS = Object.freeze({ item: null, from: '', to: '' });

const filtersKey = (filters) =>
  JSON.stringify([filters.item ? String(filters.item.id) : null, filters.from, filters.to]);

const hasAnyFilter = (filters) => filters.item !== null || filters.from !== '' || filters.to !== '';

// A range reads from its From to its To: an end before its start is not one.
const filtersValid = (filters) => !(filters.from && filters.to && filters.from > filters.to);

// The filters as the list and the export are asked for them.
const filterParams = (filters) => ({
  ...(filters.item ? { api_item_id: filters.item.id } : {}),
  ...(filters.from ? { from: filters.from } : {}),
  ...(filters.to ? { to: filters.to } : {})
});

const sideOf = (trade) => (trade.direction === 'sell' ? 'sell' : 'buy');
const sideLabel = (trade) => (sideOf(trade) === 'sell' ? 'Sell' : 'Buy');
const totalOf = (trade) => trade.quantity * trade.price_each;

// A Grand Exchange price is never really zero: a stored 0 is an unknown and
// is shown as one.
const priced = (value) => (typeof value === 'number' && value > 0 ? value : null);

// A flagged trade's exact total, as the digits the server derived with BigInt
// (`quantity_times_price`, served beside `unsafe_product`): the float product
// rounds the digits past Number.MAX_SAFE_INTEGER away, so the page shows the
// stored truth through the shared Money figure, which groups the text.
const exactTotalDigits = (trade) =>
  trade.unsafe_product === true &&
  typeof trade.quantity_times_price === 'string' &&
  /^\d+$/.test(trade.quantity_times_price)
    ? trade.quantity_times_price
    : null;

// A trade's total, or null when it is unknown: no price, or a product past
// what a whole number holds exactly (`unsafe_product`, the server's rule) whose
// exact digits were not served. The float product of a flagged trade rounds
// its digits away, so it is never shown as a figure.
const knownTotalOf = (trade) =>
  priced(trade.price_each) === null || trade.unsafe_product === true ? null : totalOf(trade);

// A trade's total as the page renders it: the exact digits when the server
// served them, else the float total (or null, the shared unknown figure).
const totalFigureOf = (trade) => exactTotalDigits(trade) ?? knownTotalOf(trade);

// The one explanation of a flagged row whose total cannot be shown exactly
// (no exact product was served, because a stored field is not a whole number),
// in the player's own terms: the figure every such row writes as the em dash
// points at it with aria-describedby, so it reaches a screen reader without a
// pointer, and it is rendered as text, so a keyboard user reads it too.
const UNSAFE_TOTAL_NOTE_ID = 'trades-unsafe-total';
const unsafeTotalText = (count) =>
  count === 1
    ? 'One trade’s total cannot be shown exactly: its stored quantity or price is not a whole number. Your portfolio uses the rounded total instead.'
    : `${formatNumber(count)} trades’ totals cannot be shown exactly: a stored quantity or price is not a whole number. Your portfolio uses the rounded totals instead.`;

const plural = (count, singular, pluralForm) => `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`;

// When a trade happened, as its row and its messages say it: the day alone
// when only the day was recorded, the day and the time otherwise. A row whose
// stored date the app cannot read says what is stored, never a guess.
function whenText(trade) {
  if (!trade.traded_at) return 'no date';
  if (trade.traded_at_iso === false) return trade.traded_at;
  const { time } = splitTradedAt(trade.traded_at);
  return time ? formatTimestamp(trade.traded_at) : formatDateLong(trade.traded_at);
}

// "the buy of 4 × Iron arrow on Jan 15, 2026, 9:30 AM": a trade in a sentence,
// for the status line and the names of a row's buttons.
function describeTrade(trade) {
  return `the ${sideOf(trade)} of ${formatNumber(trade.quantity)} × ${trade.item_name} on ${whenText(trade)}`;
}

// The Traded cell: the day and time in the app's one format; a row whose
// stored spelling the server cannot place carries that spelling and says so.
function renderTraded(trade) {
  if (trade.traded_at_iso === false) {
    return (
      <>
        <span>{trade.traded_at || <UnknownFigure />}</span>
        <Badge variant="warning">Unreadable date</Badge>
      </>
    );
  }
  const { time } = splitTradedAt(trade.traded_at);
  return time ? formatTimestamp(trade.traded_at) : formatDateLong(trade.traded_at);
}

// A trade's total as an exact whole number, or null when no exact one is
// known: a flagged product without its served digits, an unknown price (the
// row's dash, from `priced`'s rule), or a field a whole number does not hold.
const exactTotalOf = (trade) => {
  if (trade.unsafe_product === true) {
    const digits = exactTotalDigits(trade);
    return digits === null ? null : BigInt(digits);
  }
  if (priced(trade.price_each) === null) return null;
  const total = totalOf(trade);
  return Number.isSafeInteger(total) ? BigInt(total) : null;
};

// A sum as the strip's figures take it: a number while a whole number holds it
// exactly, else its exact digits as text (Money groups them, never rounds).
const sumFigure = (sum) =>
  sum <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(sum) : sum.toString();

// What the loaded trades moved: the coins buys took out and sells brought in,
// and how many of each. The sum is exact - a flagged row's served product
// included - so it is known past what a float holds; a side with even one
// unknown total stays unknown, never a partial sum.
function summarise(rows) {
  let bought = 0n;
  let sold = 0n;
  let buys = 0;
  let sells = 0;
  let boughtUnknown = false;
  let soldUnknown = false;
  for (const trade of rows) {
    const total = exactTotalOf(trade);
    if (sideOf(trade) === 'buy') {
      buys += 1;
      if (total === null) boughtUnknown = true;
      else bought += total;
    } else {
      sells += 1;
      if (total === null) soldUnknown = true;
      else sold += total;
    }
  }
  return {
    bought: boughtUnknown ? null : sumFigure(bought),
    sold: soldUnknown ? null : sumFigure(sold),
    buys,
    sells
  };
}

// A new trade starts at now, on the player's clock, buying one.
function newForm() {
  const now = new Date();
  return {
    item: null,
    direction: 'buy',
    quantity: '1',
    priceEach: null,
    priceStatus: 'empty',
    date: localDate(now),
    time: localTime(now),
    storedDate: null,
    note: ''
  };
}

// A stored trade as the form shows it: its day and time on the player's clock.
// A stored date the server flags as not ISO (traded_at_iso: false) is never
// guessed at: `new Date` reads an ambiguous spelling like '01/02/2026'
// differently by locale (Jan 2 on en-US, Feb 1 on en-GB), and a guess saved back
// would silently rewrite the player's record. So its day and time open empty -
// the day required - and the stored spelling is kept for the field's hint and
// its refusal, until the player chooses the day.
function tradeToForm(trade) {
  const storedDate =
    trade.traded_at_iso === false && typeof trade.traded_at === 'string' && trade.traded_at.trim() !== ''
      ? trade.traded_at
      : null;
  const { date, time } = storedDate ? { date: '', time: '' } : splitTradedAt(trade.traded_at);
  return {
    item: { id: trade.api_item_id, name: trade.item_name, wiki_url: trade.wiki_url ?? null, icon: null },
    direction: sideOf(trade),
    quantity: trade.quantity == null ? '' : String(trade.quantity),
    priceEach: trade.price_each ?? null,
    priceStatus: 'valid',
    date,
    time,
    storedDate,
    note: trade.note || ''
  };
}

// The form's errors by field; none when it can be saved. The messages say
// what to do, where the server's would only say what it refused.
function validateForm(form) {
  const errors = {};
  const quantityText = form.quantity.trim();
  const quantity = /^\d+$/.test(quantityText) ? Number(quantityText) : null;
  if (!form.item || !/^\d+$/.test(String(form.item.id))) {
    errors.item = 'Choose an item from the catalogue.';
  }
  if (quantityText === '') errors.quantity = 'Enter how many were traded.';
  else if (quantity === null) errors.quantity = 'Quantity must be a whole number.';
  else if (quantity < 1) errors.quantity = 'Quantity must be 1 or more.';
  else if (quantity > MAX_INT) errors.quantity = `Quantity must be at most ${formatNumber(MAX_INT)}.`;
  if (form.priceStatus === 'empty') errors.priceEach = 'Enter the price paid for each one.';
  else if (form.priceStatus === 'valid') {
    if (form.priceEach <= 0) errors.priceEach = 'The price must be more than 0 gp.';
    else if (form.priceEach > MAX_INT) errors.priceEach = `The price must be at most ${formatNumber(MAX_INT)} gp.`;
    else if (quantity !== null && !Number.isSafeInteger(quantity * form.priceEach)) {
      errors.priceEach = 'Quantity × price is too large a total.';
    }
  }
  if (!form.date) {
    errors.date = form.storedDate
      ? `The stored date “${form.storedDate}” cannot be read. Choose the day the trade happened.`
      : 'Choose the day the trade happened.';
  }
  if (form.note.length > NOTES_MAX) errors.note = `A note is at most ${formatNumber(NOTES_MAX)} characters.`;
  return errors;
}

// The field ids in tab order, each with the form field it shows, for the
// focus after a refused save.
const FIELD_IDS = [
  ['trade-item', 'item'],
  ['trade-quantity', 'quantity'],
  ['trade-price', 'priceEach'],
  ['trade-date', 'date'],
  ['trade-note', 'note']
];

// A required field's label: the asterisk is for the eye only.
const requiredLabel = (text) => (
  <>
    {text} <span aria-hidden="true">*</span>
  </>
);

const PICKER_FIELD = '.modal-dialog .item-picker .ds-input';

// The filter's item, chosen through the shared picker in a dialog. The
// picker's search field takes the focus when the dialog opens (the dialog
// itself would otherwise hold it until the first Tab).
function ItemFilterDialog({ selectedId, onPick, onClose }) {
  useEffect(() => {
    document.querySelector(PICKER_FIELD)?.focus();
  }, []);
  return (
    <Modal title="Show one item’s trades" icon={<SearchIcon size={20} />} onClose={onClose}>
      <ItemPicker onPick={onPick} onClose={onClose} selectedId={selectedId} />
    </Modal>
  );
}

// The add and edit dialog: the trade's fields on the shared controls, the
// item chosen through the shared picker (shown alone while it is open, so the
// dialog never holds both), and one primary action in the footer that reaches
// the form by its id. Errors sit where they happened: a field's under the
// field, a failed save inside the dialog with its Retry, the edit kept.
function TradeDialog({ trade, onClose, onSaved }) {
  const isNew = trade === null;
  const [form, setForm] = useState(() => (trade ? tradeToForm(trade) : newForm()));
  const [errors, setErrors] = useState({});
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const saveButtonRef = useRef(null);
  // The field that takes the focus back when the picker closes.
  const focusAfterPick = useRef(null);

  const set = (field, value) => {
    setForm((previous) => ({ ...previous, [field]: value }));
    setErrors((previous) => (previous[field] ? { ...previous, [field]: null } : previous));
  };

  // The picker's search field takes the focus when the picker opens, and the
  // item field takes it back when the picker closes.
  useEffect(() => {
    if (picking) {
      document.querySelector(PICKER_FIELD)?.focus();
      return;
    }
    const id = focusAfterPick.current;
    if (!id) return;
    focusAfterPick.current = null;
    document.getElementById(id)?.focus();
  }, [picking]);

  const openPick = () => setPicking(true);
  // Closing the picker hands the focus on: to the quantity after a pick (the
  // next field to fill), back to the item field after a cancel.
  const cancelPick = () => {
    focusAfterPick.current = 'trade-item';
    setPicking(false);
  };
  const pickItem = (item) => {
    set('item', { id: item.id, name: item.name, wiki_url: item.wiki_url ?? null, icon: item.icon ?? null });
    focusAfterPick.current = 'trade-quantity';
    setPicking(false);
  };

  const onPriceChange = (value, status) => {
    setForm((previous) => ({ ...previous, priceEach: value, priceStatus: status }));
    setErrors((previous) => (previous.priceEach ? { ...previous, priceEach: null } : previous));
  };

  const handleSave = async (event) => {
    event?.preventDefault();
    if (saving || picking) return;
    const found = validateForm(form);
    setErrors(found);
    const firstInvalid = FIELD_IDS.find(([, field]) => found[field])?.[0];
    if (firstInvalid) {
      // The first field to fix takes the focus once its error is on screen.
      setTimeout(() => document.getElementById(firstInvalid)?.focus(), 0);
      return;
    }
    const payload = {
      item_name: form.item.name,
      api_item_id: Number(form.item.id),
      direction: form.direction,
      quantity: Number(form.quantity.trim()),
      price_each: form.priceEach,
      traded_at: buildTradedAt(form.date, form.time),
      note: form.note.trim()
    };
    try {
      setSaving(true);
      const response = isNew ? await createTrade(payload) : await updateTrade(trade.id, payload);
      onSaved(response.data.trade, isNew ? 'created' : 'updated');
    } catch (err) {
      console.error('Save trade error:', err);
      setSaveError(getApiErrorMessage(err, isNew ? 'Unable to record the trade.' : 'Unable to save the trade.'));
    } finally {
      setSaving(false);
    }
  };

  const quantityText = form.quantity.trim();
  const quantity = /^\d+$/.test(quantityText) ? Number(quantityText) : null;
  const total =
    quantity !== null && quantity > 0 && form.priceStatus === 'valid' && form.priceEach > 0 && Number.isSafeInteger(quantity * form.priceEach)
      ? quantity * form.priceEach
      : null;
  // The price field's own message (the control's parse error, or the page's)
  // stands in place of the hint while it shows.
  const priceMessage = errors.priceEach || form.priceStatus === 'invalid';
  const sprite = form.item ? (
    <ItemIcon src={form.item.icon || itemIconUrl(form.item.name)} name={form.item.name} />
  ) : undefined;

  return (
    <Modal
      size="lg"
      title={isNew ? 'Add trade' : 'Edit trade'}
      icon={<SwapIcon size={20} />}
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
            form="trade-form"
            className="ds-btn ds-btn--primary"
            disabled={saving || picking}
          >
            {saving && <span className="ds-btn-spinner" aria-hidden="true" />}
            {saving ? 'Saving…' : isNew ? 'Add trade' : 'Save changes'}
          </button>
        </>
      }
    >
      {saveError && <ErrorState message={saveError} onRetry={handleSave} />}
      {picking ? (
        <ItemPicker
          onPick={pickItem}
          onClose={cancelPick}
          selectedId={form.item && /^\d+$/.test(String(form.item.id)) ? Number(form.item.id) : undefined}
        />
      ) : (
        <form
          id="trade-form"
          className="trades-form"
          noValidate
          onSubmit={handleSave}
          onKeyDown={(event) => {
            // Enter in a single-line field saves, through the dialog's one
            // primary action. A field that handles Enter itself (the item
            // field, which opens the picker) has already prevented the event.
            if (event.key !== 'Enter' || event.defaultPrevented) return;
            const field = event.target;
            if (field.tagName !== 'INPUT' || !['text', 'number'].includes(field.type)) return;
            event.preventDefault();
            if (!saveButtonRef.current?.disabled) saveButtonRef.current?.click();
          }}
        >
          <Field
            id="trade-item"
            label={requiredLabel('Item')}
            error={errors.item}
            hint={form.item ? undefined : 'Pick the item from the Grand Exchange catalogue.'}
            action={
              <button type="button" className="ds-btn" onClick={openPick}>
                {form.item ? 'Change' : 'Choose…'}
              </button>
            }
          >
            <TextInput
              readOnly
              icon={sprite}
              value={form.item ? form.item.name : ''}
              placeholder="No item chosen"
              onClick={openPick}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                openPick();
              }}
            />
          </Field>
          <div className="trades-form-grid">
            <Field id="trade-side" label="Side">
              <Select
                options={DIRECTION_OPTIONS}
                value={form.direction}
                onChange={(event) => set('direction', event.target.value)}
              />
            </Field>
            <Field id="trade-quantity" label={requiredLabel('Quantity')} error={errors.quantity}>
              <TextInput
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                value={form.quantity}
                onChange={(event) => set('quantity', event.target.value)}
                required
              />
            </Field>
            <Field
              id="trade-price"
              label={requiredLabel('Price each (gp)')}
              hint={priceMessage ? undefined : 'Short forms work: 500k, 2.5m, 1b.'}
            >
              <MoneyInput
                className="ds-input"
                defaultValue={trade && trade.price_each != null ? formatNumber(trade.price_each) : ''}
                placeholder="e.g. 1480k"
                errorText={errors.priceEach ?? null}
                onValueChange={onPriceChange}
              />
            </Field>
          </div>
          <div className="trades-form-when">
            <Field
              id="trade-date"
              label={requiredLabel('Traded on')}
              error={errors.date}
              hint={
                form.storedDate
                  ? `Stored as “${form.storedDate}”, which the app cannot read.`
                  : 'Leave the time empty to record the day only.'
              }
            >
              <TextInput
                type="date"
                value={form.date}
                onChange={(event) => set('date', event.target.value)}
                required
              />
            </Field>
            <Field id="trade-time" label="Time">
              <TextInput type="time" value={form.time} onChange={(event) => set('time', event.target.value)} />
            </Field>
          </div>
          <Field id="trade-note" label="Note" error={errors.note} hint="Anything worth remembering about this trade.">
            <TextArea
              rows={2}
              maxLength={NOTES_MAX}
              value={form.note}
              onChange={(event) => set('note', event.target.value)}
              placeholder="Where it traded, why, for whom…"
            />
          </Field>
          <Stat
            className="trades-form-total"
            label="Total"
            value={<Money value={total} />}
            hint={<Badge variant="gold">user-entered</Badge>}
          />
        </form>
      )}
    </Modal>
  );
}

function Trades() {
  // The layout sets the arrangement the list opens on (Cards: a card grid;
  // Ledger and Panels: the table); the view switch overrides it for this
  // visit.
  const { layout } = useLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  // The filters as the fields show them (the draft) and as the list was last
  // asked for them (applied): a range that reads backwards stays in its
  // field, with its error, and is never sent.
  const [draft, setDraft] = useState(EMPTY_FILTERS);
  const [applied, setApplied] = useState(EMPTY_FILTERS);
  const [pickingFilter, setPickingFilter] = useState(false);

  const [notice, setNotice] = useState(null); // { type: 'success' | 'error', text }
  const [exporting, setExporting] = useState(false);
  // null = closed, otherwise { mode: 'new' } or { mode: 'edit', trade }.
  const [editor, setEditor] = useState(null);
  const [readerOpen, setReaderOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const listKey = filtersKey(applied);
  const itemId = applied.item ? applied.item.id : null;
  const from = applied.from || null;
  const to = applied.to || null;
  const hasActiveFilters = hasAnyFilter(applied);
  const hasDateFilter = from !== null || to !== null;

  // One chunk of the list: the page builds the request as the server spells
  // it and returns the answer's data, with the route's own names for the rows
  // and the count mapped to the machine's (`trades`/`count` →
  // `items`/`total`); the hook owns the offset, the attempt and the revision,
  // and a new query (any filter change) starts from the first chunk.
  const fetchChunk = useCallback(
    (offset) => {
      const params = { limit: CHUNK_SIZE, offset };
      if (itemId !== null) params.api_item_id = itemId;
      if (from !== null) params.from = from;
      if (to !== null) params.to = to;
      return getTrades(params).then((response) => {
        const data = response.data || {};
        return {
          ...data,
          items: Array.isArray(data.trades) ? data.trades : [],
          total: data.count || 0
        };
      });
    },
    [itemId, from, to]
  );

  const messageFromError = useCallback(
    (err) => getApiErrorMessage(err, 'Unable to load trades.'),
    []
  );

  const reportChunkError = useCallback((err) => {
    console.error('Trades error:', err);
  }, []);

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
    key: listKey,
    fetchChunk,
    getErrorMessage: messageFromError,
    onChunkError: reportChunkError
  });

  const listError = current.status === 'error';
  const items = current.items;
  const total = current.total;
  // How many trades a date filter leaves out because their stored date cannot
  // be read: it arrives beside the rows, so it lives as long as their answer.
  const nonIso = current.data?.non_iso_count || 0;

  const changeFilters = (next) => {
    setDraft(next);
    if (filtersValid(next)) {
      setApplied(next);
    }
  };
  const clearFilters = () => {
    setNotice(null);
    changeFilters(EMPTY_FILTERS);
  };

  const startCreate = () => {
    setNotice(null);
    setEditor({ mode: 'new' });
  };
  const startEdit = (trade) => {
    setNotice(null);
    setEditor({ mode: 'edit', trade });
  };
  // The offer reader (issue #1355): one press to one logged trade. The dialog
  // closes itself on either answer; the page words the outcome — recorded
  // once, or the dedupe's `duplicate: true` saying it was already logged and
  // nothing was added — and reads the list again so the trade is there.
  const startRead = () => {
    setNotice(null);
    setReaderOpen(true);
  };
  const handleLogged = ({ trade, duplicate }) => {
    setReaderOpen(false);
    setNotice({
      type: 'success',
      text: duplicate
        ? 'That offer was already logged — nothing added.'
        : `Recorded ${describeTrade(trade)} from your screen.`
    });
    refresh();
  };
  const handleSaved = (trade, mode) => {
    setEditor(null);
    setNotice({
      type: 'success',
      text: mode === 'created' ? `Recorded ${describeTrade(trade)}.` : `Saved changes to ${describeTrade(trade)}.`
    });
    refresh();
  };

  const handleDelete = async () => {
    const trade = deleteConfirm;
    try {
      setDeleting(true);
      await deleteTrade(trade.id);
      setDeleteConfirm(null);
      setNotice({ type: 'success', text: `Deleted ${describeTrade(trade)}.` });
      refresh();
    } catch (err) {
      console.error('Delete trade error:', err);
      setDeleteConfirm(null);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Unable to delete the trade.') });
    } finally {
      setDeleting(false);
    }
  };

  // The export is the server's CSV of what the list was asked for, handed to
  // the browser as a file. Its header says how many rows a date filter left
  // out because their stored date cannot be placed; the status line says so
  // rather than a quietly shorter file.
  const handleExport = async () => {
    if (exporting) return;
    setNotice(null);
    setExporting(true);
    try {
      const response = await exportTrades(filterParams(applied));
      downloadBlob(response.data, EXPORT_FILE);
      const excluded = Number(response.headers?.['x-trades-excluded-non-iso']) || 0;
      const what = hasActiveFilters ? 'the matching trades' : 'your trades';
      setNotice({
        type: 'success',
        text:
          excluded > 0
            ? `Exported ${what} to ${EXPORT_FILE}; ${plural(excluded, 'trade has', 'trades have')} a date the app cannot read and ${excluded === 1 ? 'is' : 'are'} not in it.`
            : `Exported ${what} to ${EXPORT_FILE}.`
      });
    } catch (err) {
      console.error('Export error:', err);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'The CSV did not export. Try again.') });
    } finally {
      setExporting(false);
    }
  };

  // The count says how many trades the filters match — worded only when the
  // list's answer landed: a still-loading or failed read shows no summary,
  // because an error is not "0 trades".
  const countText = loading
    ? 'Loading trades…'
    : listError
      ? null
      : hasActiveFilters
        ? `${plural(total, 'trade matches', 'trades match')} the current filters`
        : plural(total, 'trade', 'trades');
  // With no trade and no filter the empty state carries the page's one
  // primary action and its export has nothing to take: the header offers
  // neither twice.
  const nothingYet = !loading && !listError && !hasActiveFilters && total === 0;

  const totals = summarise(items);
  // The strip sums the rows on screen. When that is the whole filtered set it
  // says how many of each; when more remains it says which trades it summed.
  const partial = current.status === 'ready' && items.length < total;
  const scopeHint = partial ? ` in the ${formatNumber(items.length)} newest trades` : '';
  // How many loaded rows write a flagged total as the unknown figure (the
  // exact product was not served): their one explanation is rendered whenever
  // one is, so no figure ever points at nothing.
  const unsafeCount = items.filter(
    (trade) => trade.unsafe_product === true && totalFigureOf(trade) === null
  ).length;

  let strip = null;
  if (loading) {
    strip = <SkeletonStats count={2} label="Loading trade totals" />;
  } else if (listError) {
    strip = (
      <ul className="stat-strip trades-totals" aria-label="Trade totals">
        <li>
          <Stat label="Bought" value={<Money value={null} />} hint="Not loaded" />
        </li>
        <li>
          <Stat label="Sold" value={<Money value={null} />} hint="Not loaded" />
        </li>
      </ul>
    );
  } else if (current.status === 'ready' && total > 0) {
    strip = (
      <ul className="stat-strip trades-totals" aria-label="Trade totals" aria-busy={refreshing || undefined}>
        <li>
          <Stat
            label="Bought"
            value={<Money value={totals.bought} />}
            hint={`${plural(totals.buys, 'buy', 'buys')}${scopeHint}`}
          />
        </li>
        <li>
          <Stat
            label="Sold"
            value={<Money value={totals.sold} />}
            hint={`${plural(totals.sells, 'sell', 'sells')}${scopeHint}`}
          />
        </li>
      </ul>
    );
  }

  // The unknown totals' one explanation, rendered with the rows that point at
  // it (never a description of nothing).
  const unsafeNote =
    unsafeCount > 0 ? (
      <Note id={UNSAFE_TOTAL_NOTE_ID} icon={<AlertIcon size={16} />}>
        {unsafeTotalText(unsafeCount)}
      </Note>
    ) : null;

  // Rows written before the strict date grammar can hold a spelling no date
  // filter can place. Without a date filter they sit at the end of the list;
  // with one they are left out, and the count says how many.
  const nonIsoNote =
    current.status === 'ready' && nonIso > 0 ? (
      <Note className="trades-non-iso" icon={<AlertIcon size={16} />}>
        {hasDateFilter
          ? `${plural(nonIso, 'trade has', 'trades have')} a date the app cannot read, so ${nonIso === 1 ? 'it is' : 'they are'} left out of this list and of the CSV.`
          : `${plural(nonIso, 'trade sits', 'trades sit')} at the end of this list with a date the app cannot read, so no date filter can find ${nonIso === 1 ? 'it' : 'them'}. Open ${nonIso === 1 ? 'it' : 'one'} and choose the day it happened to fix the date.`}
      </Note>
    ) : null;

  const rangeError = filtersValid(draft) ? null : 'To must be on or after From.';

  const emptyNode = hasActiveFilters ? (
    <EmptyState
      icon={SearchXIcon}
      title="No trades match these filters"
      hint="Widen the dates, choose another item, or clear the filters."
      actionLabel="Clear filters"
      onAction={clearFilters}
    />
  ) : (
    <EmptyState
      icon={SwapIcon}
      title="No trades yet"
      hint="Record a buy or a sell to start your log. Every figure on this page is the one you enter."
      actionLabel="Add trade"
      onAction={startCreate}
    />
  );

  const columns = [
    {
      key: 'item',
      label: 'Item',
      card: 'title',
      render: (trade) => (
        <>
          <ItemIcon src={itemIconUrl(trade.item_name)} name={trade.item_name} />
          <ItemName name={trade.item_name || <UnknownFigure />} wikiUrl={trade.wiki_url} />
        </>
      )
    },
    {
      key: 'direction',
      label: 'Side',
      card: 'line',
      render: (trade) => <Badge>{sideLabel(trade)}</Badge>
    },
    {
      key: 'quantity',
      label: 'Quantity',
      numeric: true,
      card: 'line',
      render: (trade) => formatNumber(trade.quantity)
    },
    {
      key: 'price_each',
      label: 'Price each (gp)',
      numeric: true,
      card: 'line',
      render: (trade) => <Money value={priced(trade.price_each)} compact showUnit={false} />
    },
    {
      key: 'total',
      label: 'Total (gp)',
      numeric: true,
      card: 'emphasis',
      // A flagged trade's exact product is the server's digits, rendered by
      // the shared figure; an unknown one is its em dash, never the float's
      // rounded digits presented as the trade's cost. When no exact product
      // was served, a short flag says why, and both it and the figure point
      // at the note's one sentence (text, not a pointer-only title).
      render: (trade) => {
        const total = totalFigureOf(trade);
        if (total !== null) return <Money value={total} compact showUnit={false} />;
        if (trade.unsafe_product !== true) return <Money value={null} compact showUnit={false} />;
        return (
          <span className="trades-unsafe-total">
            <Money value={null} compact showUnit={false} aria-describedby={UNSAFE_TOTAL_NOTE_ID} />
            <Badge variant="warning" aria-describedby={UNSAFE_TOTAL_NOTE_ID}>
              Too large to show
            </Badge>
          </span>
        );
      }
    },
    { key: 'traded_at', label: 'Traded', card: 'line', render: renderTraded },
    {
      key: 'note',
      label: 'Note',
      card: 'line',
      className: () => 'trades-note-cell',
      // One line in the table, the whole note under the pointer; a card
      // wraps it.
      render: (trade) => (trade.note ? <span title={trade.note}>{trade.note}</span> : <UnknownFigure />)
    },
    {
      key: 'actions',
      label: 'Actions',
      card: 'line',
      className: () => 'trades-actions',
      render: (trade) => (
        <>
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            onClick={() => startEdit(trade)}
            aria-label={`Edit ${describeTrade(trade)}`}
          >
            Edit
          </button>
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            onClick={() => {
              setNotice(null);
              setDeleteConfirm(trade);
            }}
            aria-label={`Delete ${describeTrade(trade)}`}
            title="Delete"
          >
            <TrashIcon size={16} />
          </button>
        </>
      )
    }
  ];

  const tradeToDelete = deleteConfirm;

  return (
    <div className="trades-page">
      <PageHeader
        title="Trades"
        subtitle="Every Grand Exchange buy and sell you record, at the prices you entered."
        meta={countText === null ? undefined : (
          <span className="trades-count" aria-live="polite">
            {countText}
          </span>
        )}
        actions={
          nothingYet ? (
            // The empty log: the empty state carries the page's one primary
            // (Add trade), the header only the reader's entry — the offer
            // flow is reachable from the first trade on.
            <button type="button" className="ds-btn" onClick={startRead}>
              <ScanIcon size={16} />
              Read an offer
            </button>
          ) : (
            <>
              <button type="button" className="ds-btn" onClick={handleExport} disabled={exporting}>
                {exporting ? (
                  <span className="ds-btn-spinner" aria-hidden="true" />
                ) : (
                  <DownloadIcon size={16} />
                )}
                {exporting ? 'Exporting…' : 'Export CSV'}
              </button>
              <button type="button" className="ds-btn" onClick={startRead}>
                <ScanIcon size={16} />
                Read an offer
              </button>
              <button type="button" className="ds-btn ds-btn--primary" onClick={startCreate}>
                <PlusIcon size={16} />
                Add trade
              </button>
            </>
          )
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

      {strip}

      <Section title="Filters" className="trades-filters">
        <div className="ds-toolbar">
          <Field
            id="trades-filter-item"
            label="Item"
            className="ds-toolbar-grow"
            action={
              <button type="button" className="ds-btn ds-btn--sm" onClick={() => setPickingFilter(true)}>
                {draft.item ? 'Change' : 'Choose…'}
              </button>
            }
          >
            <TextInput
              size="sm"
              readOnly
              icon={draft.item ? <ItemIcon src={itemIconUrl(draft.item.name)} name={draft.item.name} /> : <SearchIcon size={14} />}
              value={draft.item ? draft.item.name : ''}
              placeholder="Any item"
              onClick={() => setPickingFilter(true)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                setPickingFilter(true);
              }}
            />
          </Field>
          <Field id="trades-filter-from" label="From" className="trades-filter-date">
            <TextInput
              size="sm"
              type="date"
              value={draft.from}
              onChange={(event) => changeFilters({ ...draft, from: event.target.value })}
            />
          </Field>
          <Field id="trades-filter-to" label="To" className="trades-filter-date" error={rangeError}>
            <TextInput
              size="sm"
              type="date"
              value={draft.to}
              onChange={(event) => changeFilters({ ...draft, to: event.target.value })}
            />
          </Field>
          {/* With nothing to show, the empty state carries this action itself
              (after an error there is only the Retry, so it stays here). */}
          {hasAnyFilter(draft) && (items.length > 0 || listError) && (
            <button type="button" className="ds-btn ds-btn--sm" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
      </Section>

      {unsafeNote}

      {nonIsoNote}

      <div className="trades-list" aria-busy={refreshing || undefined}>
        <DataTable
          className="trades-table"
          columns={columns}
          rows={items}
          caption="Trades"
          sortable={false}
          arrangement={arrangement}
          onArrangementChange={setView}
          loading={loading}
          loadingLabel="Loading trades"
          error={listError ? <ErrorState message={current.message} onRetry={retryList} /> : null}
          // A failed later chunk is the list's own failure, under the rows.
          loadMoreError={
            chunkFailed ? (
              <ErrorState message={CHUNK_FAILED_MESSAGE} onRetry={retryChunk}>
                <p className="error-state-detail">{current.message}</p>
              </ErrorState>
            ) : null
          }
          empty={emptyNode}
          onEndReached={loadMore}
          loadingMore={loadingMore}
          summary={<span>Newest first</span>}
        />

        {/* How far the list has loaded: worth saying only while more remains. */}
        {!loading && current.status === 'ready' && items.length > 0 && items.length < total && (
          <p className="trades-caption" aria-live="polite">
            Showing {formatNumber(items.length)} of {formatNumber(total)} trades
          </p>
        )}
      </div>

      {pickingFilter && (
        <ItemFilterDialog
          selectedId={draft.item && /^\d+$/.test(String(draft.item.id)) ? Number(draft.item.id) : undefined}
          onPick={(item) => {
            changeFilters({ ...draft, item: { id: item.id, name: item.name } });
            setPickingFilter(false);
          }}
          onClose={() => setPickingFilter(false)}
        />
      )}

      {editor && (
        <TradeDialog
          key={editor.mode === 'edit' ? editor.trade.id : 'new'}
          trade={editor.mode === 'edit' ? editor.trade : null}
          onClose={() => setEditor(null)}
          onSaved={handleSaved}
        />
      )}

      {readerOpen && <OfferReader onClose={() => setReaderOpen(false)} onLogged={handleLogged} />}

      {tradeToDelete && (
        <ConfirmModal
          title="Delete this trade?"
          message={
            <>
              {sideLabel(tradeToDelete)} {formatNumber(tradeToDelete.quantity)} × {tradeToDelete.item_name} for{' '}
              <Money value={totalFigureOf(tradeToDelete)} /> on {whenText(tradeToDelete)}. This cannot be undone.
            </>
          }
          confirmLabel="Delete trade"
          busyLabel="Deleting…"
          busy={deleting}
          onConfirm={handleDelete}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default Trades;
