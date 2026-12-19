import { useState } from 'react';
import DataTable from './DataTable';
import EmptyState from './EmptyState';
import ItemPicker from './ItemPicker';
import ItemIcon, { itemIconUrl } from './ItemIcon';
import ItemName from './ItemName';
import Stat from './Stat';
import Tabs from './Tabs';
import WikiLink from './WikiLink';
import { Checkbox, Field, Select, TextArea, TextInput } from './FormControls';
import { InboxIcon, PlusIcon, TrashIcon } from './icons';
import { formatNumber } from '../money';
import { trendClass } from '../trendClass';
import { isWikiPageUrl } from '../isWikiPage';
import GpFigure from '../gpFigure';
import '../styles/MethodForm.css';

export const CATEGORY_OPTIONS = ['processing', 'production', 'gathering', 'combat', 'other'];
export const REQUIREMENT_TYPES = ['skill', 'quest', 'item', 'other'];
// Mirrors the Intensity column on the wiki's money-making guide tables.
export const INTENSITY_OPTIONS = ['Low', 'Medium', 'High'];

const WIKI_HINT =
  'Optional link to the runescape.wiki money-making guide for this method (copied from the browser address bar).';
const WIKI_WARNING = 'Enter a runescape.wiki page address, like https://runescape.wiki/w/…';
// What the figures under the lists are: the catalogue's guide prices as they
// stood when each item was picked. The profit is worked out again, live, on save.
const PRICE_KIND = 'Grand Exchange guide prices (daily) when picked';

// A list's total, or null when any of its items has no price: an unknown
// price never counts as nothing.
function listTotal(items) {
  return items.every((item) => item.price != null)
    ? items.reduce((sum, item) => sum + item.price * item.quantity, 0)
    : null;
}

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// A method's fields, drawn once for two pages: the editor dialog (with
// `onChange`, which edits `form` field by field) and the share import page
// (`readOnly`, which shows a decoded method exactly as the editor would).
// Everything sits on the shared form controls; the three lists are tabs, each
// one the shared DataTable, so a long method never makes the form taller than
// its longest list. `errors` are field errors by name ({ name, wiki_url }).
// `children` follow the form (a note, on the read-only page).
export default function MethodForm({ form, onChange, errors = {}, readOnly = false, children }) {
  const set = onChange ?? (() => {});
  const locked = readOnly || !onChange;
  // Which list's item picker is open: null, 'inputs' or 'outputs'.
  const [pickerFor, setPickerFor] = useState(null);

  const setQuantity = (listName, item, text) => {
    const quantity = Math.max(1, Math.floor(Number(text) || 1));
    set(listName, form[listName].map((entry) => (entry.id === item.id ? { ...entry, quantity } : entry)));
  };

  // Picking an item that is already in the list bumps its quantity instead of
  // adding a second row. The price is the catalogue's when picked, for display.
  const pickInto = (listName) => (item) => {
    const list = form[listName];
    const existing = list.findIndex((entry) => entry.id === item.id);
    set(
      listName,
      existing === -1
        ? [
            ...list,
            {
              id: item.id,
              name: item.name,
              quantity: 1,
              price: item.current?.price ?? null,
              wiki_url: item.wiki_url ?? null,
              icon: item.icon ?? null
            }
          ]
        : list.map((entry, index) => (index === existing ? { ...entry, quantity: entry.quantity + 1 } : entry))
    );
    setPickerFor(null);
  };

  const removeItem = (listName, id) => set(listName, form[listName].filter((entry) => entry.id !== id));

  const addRequirement = () => set('requirements', [...form.requirements, { type: 'skill', label: '' }]);
  const setRequirement = (index, patch) =>
    set('requirements', form.requirements.map((req, i) => (i === index ? { ...req, ...patch } : req)));
  const removeRequirement = (index) =>
    set('requirements', form.requirements.filter((_, i) => i !== index));

  const itemColumns = (listName) => {
    const columns = [
      {
        key: 'name',
        label: 'Item',
        card: 'title',
        render: (item) => (
          <>
            <ItemIcon src={item.icon || itemIconUrl(item.name)} name={item.name} className="item-icon" />
            <ItemName name={item.name} wikiUrl={item.wiki_url} />
          </>
        )
      }
    ];
    if (locked) {
      columns.push({
        key: 'quantity',
        label: 'Quantity',
        numeric: true,
        card: 'line',
        render: (item) => formatNumber(item.quantity)
      });
      return columns;
    }
    return [
      ...columns,
      {
        key: 'quantity',
        label: 'Quantity',
        numeric: true,
        card: 'line',
        render: (item) => (
          <TextInput
            type="number"
            min={1}
            step={1}
            size="sm"
            className="method-qty"
            aria-label={`Quantity of ${item.name}`}
            value={item.quantity}
            onChange={(event) => setQuantity(listName, item, event.target.value)}
          />
        )
      },
      {
        key: 'price',
        label: 'Guide price',
        numeric: true,
        card: 'line',
        render: (item) => <GpFigure value={item.price} />
      },
      {
        key: 'total',
        label: 'Line total',
        numeric: true,
        card: 'line',
        render: (item) => <GpFigure value={item.price == null ? null : item.price * item.quantity} />
      },
      {
        key: 'remove',
        label: 'Remove',
        card: 'line',
        render: (item) => (
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            aria-label={`Remove ${item.name}`}
            onClick={() => removeItem(listName, item.id)}
          >
            <TrashIcon size={16} />
          </button>
        )
      }
    ];
  };

  // One list: a line saying what it holds, the Add action (once, wherever the
  // list is empty or not), the picker while it is open, and the table.
  const listPanel = (listName, noun, note) => {
    const items = form[listName];
    const add = () => setPickerFor(listName);
    return (
      <div className="method-list">
        <div className="method-list-head">
          <p className="method-list-note">{note}</p>
          {!locked && items.length > 0 && pickerFor !== listName && (
            <button type="button" className="ds-btn ds-btn--sm" onClick={add}>
              <PlusIcon size={16} />
              Add item
            </button>
          )}
        </div>
        {pickerFor === listName && (
          <ItemPicker onPick={pickInto(listName)} onClose={() => setPickerFor(null)} />
        )}
        <DataTable
          sortable={false}
          columns={itemColumns(listName)}
          rows={items}
          rowKey={(item) => item.id}
          caption={noun}
          empty={
            <EmptyState
              icon={InboxIcon}
              title={`No ${noun.toLowerCase()} yet`}
              hint={
                locked
                  ? `This method ${listName === 'inputs' ? 'consumes' : 'produces'} no items.`
                  : 'Add item searches the Grand Exchange catalogue; pick one to add it here.'
              }
              actionLabel={locked ? undefined : 'Add item'}
              onAction={locked ? undefined : add}
            />
          }
        />
      </div>
    );
  };

  const requirementsPanel = () => (
    <div className="method-list">
      <div className="method-list-head">
        <p className="method-list-note">What a player needs before the method pays.</p>
        {!locked && form.requirements.length > 0 && (
          <button type="button" className="ds-btn ds-btn--sm" onClick={addRequirement}>
            <PlusIcon size={16} />
            Add requirement
          </button>
        )}
      </div>
      {form.requirements.length === 0 ? (
        <EmptyState
          icon={InboxIcon}
          title="No requirements listed"
          hint={
            locked
              ? 'Nothing stands between a new player and this method.'
              : 'Most methods need a skill level. Add one so the method says what it takes.'
          }
          actionLabel={locked ? undefined : 'Add requirement'}
          onAction={locked ? undefined : addRequirement}
        />
      ) : (
        <div className="method-requirements">
          {form.requirements.map((req, index) => (
            <div className="method-requirement-row" key={index}>
              <Select
                value={req.type}
                onChange={(event) => setRequirement(index, { type: event.target.value })}
                options={REQUIREMENT_TYPES}
                aria-label={`Requirement ${index + 1} type`}
                disabled={locked}
              />
              <TextInput
                value={req.label}
                onChange={(event) => setRequirement(index, { label: event.target.value })}
                placeholder="e.g. Herblore 45"
                maxLength={300}
                aria-label={`Requirement ${index + 1} label`}
                disabled={locked}
              />
              {!locked && (
                <button
                  type="button"
                  className="ds-btn ds-btn--sm"
                  onClick={() => removeRequirement(index)}
                  aria-label="Remove requirement"
                >
                  <TrashIcon size={16} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const wikiUrl = (form.wiki_url || '').trim();
  const wikiIsPage = wikiUrl !== '' && isWikiPageUrl(wikiUrl);

  const inputsTotal = listTotal(form.inputs);
  const outputsTotal = listTotal(form.outputs);
  const profit = inputsTotal != null && outputsTotal != null ? outputsTotal - inputsTotal : null;
  const priceUnknown = inputsTotal == null || outputsTotal == null;

  return (
    <div className="method-form">
      <div className="method-form-grid">
        <Field
          label={
            <>
              Name <span aria-hidden="true">*</span>
            </>
          }
          error={errors.name}
        >
          <TextInput
            value={form.name}
            onChange={(event) => set('name', event.target.value)}
            required
            maxLength={200}
            disabled={locked}
          />
        </Field>
        <Field label="Skill">
          <TextInput
            value={form.skill}
            onChange={(event) => set('skill', event.target.value)}
            placeholder="e.g. Herblore"
            maxLength={100}
            disabled={locked}
          />
        </Field>
        <Field label="Category">
          <Select
            value={form.category}
            onChange={(event) => set('category', event.target.value)}
            options={CATEGORY_OPTIONS.map((category) => ({ value: category, label: capitalize(category) }))}
            disabled={locked}
          />
        </Field>
        <Field label="Intensity">
          <Select
            value={form.intensity}
            onChange={(event) => set('intensity', event.target.value)}
            options={[{ value: '', label: 'None' }, ...INTENSITY_OPTIONS]}
            disabled={locked}
          />
        </Field>
        <Field label="Base XP / iteration">
          <TextInput
            type="number"
            min={0}
            step={0.1}
            value={form.base_xp}
            onChange={(event) => set('base_xp', event.target.value)}
            placeholder="0"
            disabled={locked}
          />
        </Field>
        <Field label="Iterations / hour">
          <TextInput
            type="number"
            min={0}
            step={1}
            value={form.iterations_per_hour}
            onChange={(event) => set('iterations_per_hour', event.target.value)}
            placeholder="0"
            disabled={locked}
          />
        </Field>
        <Checkbox
          className="method-form-check"
          label="Members method"
          checked={form.members}
          onChange={(event) => set('members', event.target.checked)}
          disabled={locked}
        />
      </div>

      <Field label="Description">
        <TextArea
          value={form.description}
          onChange={(event) => set('description', event.target.value)}
          rows={3}
          maxLength={5000}
          placeholder="How does this method work? Assumptions, banking, boosts..."
          disabled={locked}
        />
      </Field>

      <Field
        label="Wiki URL"
        hint={wikiUrl !== '' && !wikiIsPage && !errors.wiki_url ? WIKI_WARNING : WIKI_HINT}
        error={errors.wiki_url}
      >
        <TextInput
          value={form.wiki_url}
          onChange={(event) => set('wiki_url', event.target.value)}
          placeholder="https://runescape.wiki/w/..."
          maxLength={500}
          disabled={locked}
        />
      </Field>
      {wikiIsPage && <WikiLink href={wikiUrl} />}

      <Tabs
        className="method-form-tabs"
        // A picker left open in one list closes when another list is shown.
        onChange={() => setPickerFor(null)}
        tabs={[
          {
            label: `Inputs (${form.inputs.length})`,
            content: listPanel('inputs', 'Inputs', 'What one iteration consumes.')
          },
          {
            label: `Outputs (${form.outputs.length})`,
            content: listPanel('outputs', 'Outputs', 'What one iteration produces.')
          },
          {
            label: `Requirements (${form.requirements.length})`,
            content: requirementsPanel()
          }
        ]}
      />

      {locked ? (
        children
      ) : (
        <>
          <div className="method-form-summary">
            <Stat
              label="Inputs total"
              value={<GpFigure value={inputsTotal} />}
              hint={priceUnknown && form.inputs.length > 0 ? 'An item has no guide price' : PRICE_KIND}
            />
            <Stat
              label="Outputs total"
              value={<GpFigure value={outputsTotal} />}
              hint={priceUnknown && form.outputs.length > 0 ? 'An item has no guide price' : PRICE_KIND}
            />
            <Stat
              label="Est. profit / iteration"
              value={<GpFigure signed value={profit} className={trendClass(profit)} />}
              hint="Recalculated with live prices on save"
            />
          </div>
          {children}
        </>
      )}
    </div>
  );
}
