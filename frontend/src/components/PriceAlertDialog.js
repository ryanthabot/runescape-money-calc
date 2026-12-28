import { useState } from 'react';
import { createPriceAlert, getApiErrorMessage } from '../api';
import ErrorState from './ErrorState';
import EmptyState from './EmptyState';
import { Field, Select, TextInput } from './FormControls';
import ItemIcon from './ItemIcon';
import ItemPicker from './ItemPicker';
import MoneyInput from './MoneyInput';
import Modal from './Modal';
import { BellIcon, SearchIcon } from './icons';
import '../styles/PriceAlertDialog.css';

// The one dialog that arms a price alert, shared by the Alerts page (no item
// yet: the shared ItemPicker) and the item page (the item prefilled, so the
// picker has nothing to search). The kind is the route's own five
// (routes/priceAlerts.js), and the fields a kind needs are the route's too:
// a gp threshold for above/below, a percent and a direction for percent_move,
// a percent for stops_falling, a day for on_date — nothing else is asked.
// The form mirrors the route's 422s inline before the round trip (a cleared
// or out-of-bound field is said where it is), and a 422 that arrives anyway
// lands on the field its message names; any other failure is the red plate
// with Retry, and the dialog keeps what was typed.

// The five kinds, in the select's words. The row's own words for an armed
// alert live on the Alerts page (the rule column).
const KIND_OPTIONS = [
  { value: 'above', label: 'Price above a target (gp)' },
  { value: 'below', label: 'Price below a target (gp)' },
  { value: 'percent_move', label: 'Moves a percent' },
  { value: 'stops_falling', label: 'Stops falling (percent down, then up)' },
  { value: 'on_date', label: 'On a date' }
];

// The Grand Exchange's highest price is a signed 32-bit int — the route's cap
// for a gp threshold. The percent kinds cap at 1,000,000.
const GP_CAP = 2147483647;
const PERCENT_CAP = 1000000;

function PriceAlertDialog({ item = null, onClose, onSaved }) {
  // The alert's item: the one the dialog was opened with (the item page), or
  // the pick from the picker below.
  const [picked, setPicked] = useState(null);
  const chosen = item || picked;

  const [kind, setKind] = useState('above');
  // The gp threshold, as MoneyInput reports it: the parsed gp and whether the
  // text is 'empty', 'valid' or 'invalid' (its own message covers 'invalid').
  const [threshold, setThreshold] = useState({ gp: null, status: 'empty' });
  // The percent kinds' input, kept as typed, and percent_move's direction.
  const [percent, setPercent] = useState('');
  const [direction, setDirection] = useState('up');
  const [targetDate, setTargetDate] = useState('');

  // Field errors: the client's mirrors of the route's rules, and (when the
  // server refuses anyway) its message landing on the field it names.
  const [errors, setErrors] = useState({});
  // A failure that is not one field's: the red plate inside the dialog holds
  // the message only. Its Retry is the current render's save — never a
  // closure of the failed attempt — so it sends what the form says now, the
  // way Trades's and MyMethods's dialogs do.
  const [saveError, setSaveError] = useState(null);
  const [saving, setSaving] = useState(false);

  const clearError = (name) =>
    setErrors((prev) => {
      if (!(name in prev)) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    });

  const changeKind = (event) => {
    setKind(event.target.value);
    setErrors({});
  };

  const save = async () => {
    if (saving || !chosen) return;

    const wantsGp = kind === 'above' || kind === 'below';
    const wantsPercent = kind === 'percent_move' || kind === 'stops_falling';

    // The client's mirrors of the route's 422s (routes/priceAlerts.js): only
    // the fields the kind needs are asked, and each says its own problem.
    const found = {};
    if (wantsGp) {
      if (threshold.status === 'empty' || threshold.gp === null) {
        found.threshold = 'Enter a price to alert on.';
      } else if (threshold.gp <= 0 || threshold.gp > GP_CAP) {
        found.threshold = 'The Grand Exchange prices run from 1 gp to 2,147,483,647 gp.';
      }
    }
    if (wantsPercent) {
      const value = Number(percent);
      if (percent.trim() === '' || !Number.isFinite(value) || value <= 0) {
        found.percent = 'Enter a percent above 0.';
      } else if (value > PERCENT_CAP) {
        found.percent = 'Keep the percent at 1,000,000 or below.';
      }
    }
    if (kind === 'on_date') {
      if (!targetDate) found.target_date = 'Pick a day to alert on.';
      else if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) found.target_date = 'Pick a day (YYYY-MM-DD).';
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    const body = { item_id: chosen.id, kind };
    if (wantsGp) body.threshold = threshold.gp;
    if (wantsPercent) body.threshold = Number(percent);
    if (kind === 'percent_move') body.direction = direction;
    if (kind === 'on_date') body.target_date = targetDate;

    setSaving(true);
    setSaveError(null);
    try {
      const response = await createPriceAlert(body);
      onSaved(response.data && response.data.alert ? response.data.alert : null);
    } catch (err) {
      console.error('Create alert error:', err);
      if (err?.response?.status === 422) {
        const message = getApiErrorMessage(err, 'The alert was refused.');
        // The route's own words land on the field they name; a message the
        // form cannot place is the red plate, with Retry.
        const field = /target_date/.test(message)
          ? 'target_date'
          : /direction/.test(message)
            ? 'direction'
            : /threshold/.test(message)
              ? (wantsPercent ? 'percent' : 'threshold')
              : /kind/.test(message)
                ? 'kind'
                : /item_id/.test(message)
                  ? 'item'
                  : null;
        if (field) setErrors({ [field]: message });
        else setSaveError(message);
      } else {
        setSaveError(getApiErrorMessage(err, 'Could not set the alert'));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      // The wide frame is for a form with tables in it: the picker's answers.
      // A prefilled dialog carries no table, so the plain form frame holds it.
      size={item ? 'md' : 'lg'}
      title="Set an alert"
      icon={<BellIcon size={20} />}
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <button type="button" className="ds-btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className="ds-btn ds-btn--primary"
            onClick={save}
            disabled={saving || !chosen}
          >
            {saving && <span className="ds-btn-spinner" aria-hidden="true" />}
            {saving ? 'Setting…' : 'Set alert'}
          </button>
        </>
      }
    >
      {saveError && <ErrorState message={saveError} onRetry={save} />}

      {/* The item, picked here when the dialog opened without one: the picker
          stays, its row marked, so another pick changes the alert's item. */}
      {!item && (
        <ItemPicker
          onPick={setPicked}
          selectedId={picked?.id}
          pickLabel="Alert on this item"
          intro={
            <EmptyState
              icon={SearchIcon}
              title="Search for an item to alert on"
              hint="Type part of an item's name, then press Enter or Search, and pick it from the answers."
            />
          }
        />
      )}

      {chosen && (
        <div className="alert-dialog-form">
          {/* The prefilled item is a read-only line: the player is already on
              its page, so the picker has nothing to search. */}
          {item && (
            <div className="ds-field">
              <div className="ds-field-head">
                <span className="ds-field-label-text">Item</span>
              </div>
              <div className="alert-dialog-item">
                <ItemIcon src={chosen.icon} name={chosen.name} className="item-icon" />
                <span className="alert-dialog-item-name">{chosen.name}</span>
              </div>
            </div>
          )}

          <Field label="Kind of alert" error={errors.kind}>
            <Select value={kind} onChange={changeKind} options={KIND_OPTIONS} />
          </Field>

          {(kind === 'above' || kind === 'below') && (
            <Field
              label={kind === 'above' ? 'Alert me above (gp)' : 'Alert me below (gp)'}
              hint="Short forms work: 500k, 2.5m, 1b."
              error={errors.threshold}
            >
              <MoneyInput
                placeholder="e.g. 1500000"
                onValueChange={(gp, status) => {
                  setThreshold({ gp, status });
                  clearError('threshold');
                }}
              />
            </Field>
          )}

          {kind === 'percent_move' && (
            <div className="alert-dialog-pair">
              <Field
                label="Move (%)"
                hint="From the guide price when the alert was armed."
                error={errors.percent}
                className="alert-dialog-percent"
              >
                <TextInput
                  type="number"
                  min="0"
                  step="any"
                  placeholder="e.g. 5"
                  value={percent}
                  onChange={(event) => {
                    setPercent(event.target.value);
                    clearError('percent');
                  }}
                />
              </Field>
              <Field label="Direction" error={errors.direction} className="alert-dialog-direction">
                <Select
                  value={direction}
                  onChange={(event) => {
                    setDirection(event.target.value);
                    clearError('direction');
                  }}
                  options={[
                    { value: 'up', label: 'Rises' },
                    { value: 'down', label: 'Falls' }
                  ]}
                />
              </Field>
            </div>
          )}

          {kind === 'stops_falling' && (
            <Field
              label="Fall (%)"
              hint="Fires once the price has fallen this far below the armed price and then ticks back up."
              error={errors.percent}
            >
              <TextInput
                type="number"
                min="0"
                step="any"
                placeholder="e.g. 10"
                value={percent}
                onChange={(event) => {
                  setPercent(event.target.value);
                  clearError('percent');
                }}
              />
            </Field>
          )}

          {kind === 'on_date' && (
            <Field label="Date" hint="Fires on and after this day, whatever the price." error={errors.target_date}>
              <TextInput
                type="date"
                value={targetDate}
                onChange={(event) => {
                  setTargetDate(event.target.value);
                  clearError('target_date');
                }}
              />
            </Field>
          )}
        </div>
      )}
    </Modal>
  );
}

export default PriceAlertDialog;
