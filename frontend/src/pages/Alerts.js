import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  deletePriceAlert,
  getApiErrorMessage,
  getPriceAlerts,
  rearmPriceAlert
} from '../api';
import { formatNumber } from '../money';
import { useAppLayout } from '../context/LayoutContext';
import Badge from '../components/Badge';
import Chip from '../components/Chip';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Fieldset } from '../components/FormControls';
import { guidePricesUpdatedAt, PageDataStatus, useMarketStatus } from '../components/DataStatus';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import Money from '../components/Money';
import PageHeader from '../components/PageHeader';
import Panel from '../components/Panel';
import PriceAlertDialog from '../components/PriceAlertDialog';
import UnknownFigure from '../components/UnknownFigure';
import WikiLink from '../components/WikiLink';
import { BellIcon, PlusIcon, TrashIcon } from '../components/icons';
import { formatTimestamp, fromStoredUtc } from '../dateTime';
import '../styles/Alerts.css';

// The Alerts page (Goal 6, docs/design/direction.md, section 6.23): the price
// rules the player has armed, one row each, newest first as the route answers
// them, each checked by the backend after every hourly market snapshot. The
// rule reads in words with its threshold, a fired alert shows the price it
// crossed at and when, and the rows offer Re-arm (back to active with today's
// guide price as its base) and Delete behind the shared confirm. Add alert
// opens the shared dialog (no item yet: the picker), the one the item page's
// "Set an alert" opens with the item prefilled. Every price is a Money
// figure; the base price's age is the page chip's, from the shell's market
// status.

// An answer belongs to one attempt and one filter: kept but never shown once
// a newer request exists, so a retry or a filter change reads as loading
// until its own answer lands.
const NO_LIST = Object.freeze({ attempt: null, filter: null, status: 'loading', alerts: [], error: null });

// The item page a row's name opens (the address names the item).
const itemPage = (id) => `/search?item=${id}`;

// The states the filter offers, in the route's own words (?state=). 'All'
// sends no param and asks for everything.
const STATE_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'triggered', label: 'Triggered' }
];

// The rule in words, with its threshold: the kind's own sentence (the issue's
// wording). A threshold kind's gp goes through Money, so it reads like every
// other price; a percent is its own figure with the sign the direction
// already says; a day is the stored one, wherever the player is.
function ruleWords(alert) {
  switch (alert.kind) {
    case 'above':
      return (
        <>
          Above <Money value={alert.threshold} compact />
        </>
      );
    case 'below':
      return (
        <>
          Below <Money value={alert.threshold} compact />
        </>
      );
    case 'percent_move':
      return (
        <>
          Moves {formatNumber(alert.threshold)}% {alert.direction === 'down' ? 'down' : 'up'}
        </>
      );
    case 'stops_falling':
      return <>Stops falling {formatNumber(alert.threshold)}%</>;
    case 'on_date':
      return <>On {alert.target_date}</>;
    default:
      return <UnknownFigure />;
  }
}

// The rule in words with its threshold, and for a fired alert the price it
// crossed at beside it. In a card this is the line under the item (the card's
// lead line, as the siblings' figures are); in a table its own column. The
// space before the fired price is outside its nowrap span: inside, the
// threshold figure and the fired price would be one unbreakable chunk, and a
// narrow card would orphan the rule's first word instead of breaking after
// the threshold it crossed.
const ruleLine = (alert) => (
  <>
    {ruleWords(alert)}
    {alert.state === 'triggered' && alert.trigger_price != null && (
      <>
        {' '}
        <span className="alerts-fired-price">
          · fired at <Money value={alert.trigger_price} compact />
        </span>
      </>
    )}
  </>
);

function Alerts() {
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);
  const isCards = arrangement === 'cards';

  // The shell's status ages the page's guide prices (the base price is the
  // guide price when the alert was armed).
  const { status } = useMarketStatus();

  // The list, read once on mount and again after every change or filter move.
  const [filter, setFilter] = useState('all');
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_LIST);
  useEffect(() => {
    let cancelled = false;
    getPriceAlerts(filter === 'all' ? undefined : { state: filter }).then(
      (response) => {
        if (cancelled) return;
        setList({
          attempt,
          filter,
          status: 'ready',
          alerts: response.data.alerts || [],
          error: null
        });
      },
      (err) => {
        if (cancelled) return;
        console.error('Fetch error:', err);
        setList({
          attempt,
          filter,
          status: 'error',
          alerts: [],
          error: getApiErrorMessage(err, 'Failed to load alerts')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, filter]);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);

  // The answer on screen is the one to the latest request and the filter it
  // was asked under. While a re-read is out the last answer stays, so the
  // rows never flash to a skeleton after a change; a filter move, the first
  // read and a retry after a failure read as loading.
  const current =
    list.attempt === attempt && list.filter === filter
      ? list
      : list.status === 'ready' && list.filter === filter
        ? { ...list, attempt, refreshing: true }
        : NO_LIST;
  const alerts = current.status === 'ready' ? current.alerts : [];

  // Each outcome is said once, in the shared status line under the header.
  const [notice, setNotice] = useState(null);
  // A failed re-arm is the red plate with Retry above the list.
  const [rearmError, setRearmError] = useState(null);

  // ---- Add: the shared dialog, no item yet ----

  const [adding, setAdding] = useState(false);

  const armAlert = (alert) => {
    setAdding(false);
    if (!alert) {
      refresh();
      return;
    }
    setNotice({ type: 'success', text: `Alert armed for ${alert.item_name || 'the item'}.` });
    refresh();
  };

  // ---- Re-arm: the row's rule watches from today's guide price again ----

  const rearm = async (alert) => {
    // A retry arrives through this same handler; the error (if any) belongs
    // to the attempt now being replaced, and clearing it is a no-op when
    // there is none.
    setRearmError(null);
    setNotice(null);
    try {
      await rearmPriceAlert(alert.id);
      setNotice({
        type: 'success',
        text: `Alert re-armed — ${alert.item_name || 'the item'} watches from today's guide price.`
      });
    } catch (err) {
      console.error('Re-arm error:', err);
      setRearmError({
        message: getApiErrorMessage(err, `Could not re-arm the alert for ${alert.item_name}`),
        retry: () => rearm(alert)
      });
    } finally {
      // The list is read again either way, so the screen never disagrees
      // with what was stored.
      refresh();
    }
  };

  // ---- Delete, behind the shared confirm ----

  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async () => {
    if (!deleteConfirm) return;
    try {
      setDeleting(true);
      await deletePriceAlert(deleteConfirm.id);
      setDeleteConfirm(null);
      setNotice({
        type: 'success',
        text: `Deleted the alert for ${deleteConfirm.item_name || 'the item'}.`
      });
      refresh();
    } catch (err) {
      console.error('Delete error:', err);
      setDeleteConfirm(null);
      setNotice({ type: 'error', text: getApiErrorMessage(err, 'Failed to delete the alert') });
    } finally {
      setDeleting(false);
    }
  };

  // ---- The table ----

  const columns = [
    {
      key: 'item_name',
      label: 'Item',
      card: 'title',
      render: (alert) => (
        <>
          <span className="alerts-item">
            <ItemIcon
              src={itemIconUrl(alert.item_name)}
              name={alert.item_name}
              className="item-icon"
            />
            <Link className="alerts-item-name" to={itemPage(alert.item_id)}>
              {alert.item_name || `Item ${alert.item_id}`}
            </Link>
          </span>
          <WikiLink
            href={alert.wiki_url}
            label=""
            className="rs-icon-link"
            aria-label={`${alert.item_name || 'Item'} on the RuneScape Wiki`}
            title="View on the wiki"
          />
          {/* A card's rule is the line under the item — the card's lead
              line — not the receipt's first row (6.23's card order). */}
          {isCards && <span className="alerts-rule-card">{ruleLine(alert)}</span>}
        </>
      )
    },
    {
      key: 'rule',
      label: 'Rule',
      card: 'none',
      className: () => 'alerts-rule',
      render: ruleLine
    },
    {
      key: 'state',
      label: 'State',
      card: 'line',
      render: (alert) =>
        alert.state === 'triggered' ? (
          <Badge variant="success">Triggered</Badge>
        ) : (
          <Badge>Active</Badge>
        )
    },
    {
      // The unit is in the header; the cell carries the bare figure. The
      // base price is the guide price when the alert was armed (an unpriced
      // item arms with none: the em dash), and its age is the page chip's.
      key: 'base_price',
      label: 'Base price (gp)',
      numeric: true,
      card: 'line',
      render: (alert) => <Money value={alert.base_price} showUnit={false} />
    },
    {
      key: 'fired',
      label: 'Fired',
      card: 'line',
      render: (alert) => {
        if (alert.state !== 'triggered') return <span className="rs-none">Not yet</span>;
        const when = formatTimestamp(fromStoredUtc(alert.triggered_at));
        return when || <UnknownFigure />;
      }
    },
    {
      key: 'actions',
      label: 'Actions',
      card: 'actions',
      render: (alert) => (
        <span className="rs-row-actions">
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            aria-label={`Re-arm the alert for ${alert.item_name || 'this item'}`}
            onClick={() => rearm(alert)}
          >
            Re-arm
          </button>
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            aria-label={`Delete the alert for ${alert.item_name || 'this item'}`}
            title="Delete"
            onClick={() => setDeleteConfirm(alert)}
          >
            <TrashIcon size={16} />
          </button>
        </span>
      )
    }
  ];

  const countText = `${formatNumber(alerts.length)} ${alerts.length === 1 ? 'alert' : 'alerts'}`;
  const nothingArmed = current.status === 'ready' && filter === 'all' && alerts.length === 0;

  return (
    <div className="alerts-page">
      <PageHeader
        title="Alerts"
        subtitle="The price rules you have armed. Each is checked against the guide price after every market snapshot."
        attribution
        meta={<PageDataStatus updatedAt={guidePricesUpdatedAt(status)} label="Guide prices" />}
        // Offered once on a screen: with nothing armed at all the empty state
        // carries Add alert.
        actions={
          current.status === 'ready' && !nothingArmed ? (
            <button type="button" className="ds-btn ds-btn--primary" onClick={() => setAdding(true)}>
              <PlusIcon size={16} />
              Add alert
            </button>
          ) : null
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

      {rearmError && <ErrorState message={rearmError.message} onRetry={rearmError.retry} />}

      {filter !== 'all' || (list.status === 'ready' && list.alerts.length > 0) ? (
        // The filter bar sits on the shared toolbar in the shared panel, as
        // every page's filter bar does (Saved's group chips sit exactly here).
        <Panel label="Filters" className="alerts-filters">
          <div className="ds-toolbar">
            <Fieldset inline label="Filter by state">
              {STATE_FILTERS.map(({ value, label }) => (
                <Chip key={value} pressed={filter === value} onClick={() => setFilter(value)}>
                  {label}
                </Chip>
              ))}
            </Fieldset>
          </div>
        </Panel>
      ) : null}

      <DataTable
        className="alerts-table"
        columns={columns}
        rows={alerts}
        rowKey={(alert) => alert.id}
        caption="Price alerts"
        sortable={false}
        arrangement={arrangement}
        onArrangementChange={setView}
        loading={current.status === 'loading'}
        loadingLabel="Loading your alerts"
        error={
          current.status === 'error' ? (
            <ErrorState message={current.error} onRetry={refresh} />
          ) : null
        }
        empty={
          nothingArmed ? (
            <EmptyState
              icon={BellIcon}
              title="No alerts yet"
              hint="Set one from any item — it checks the guide price after every market snapshot."
              actionLabel="Add alert"
              onAction={() => setAdding(true)}
            />
          ) : filter === 'active' ? (
            <EmptyState
              icon={BellIcon}
              title="No active alerts"
              hint="Alerts that are armed and waiting show here."
            />
          ) : (
            <EmptyState
              icon={BellIcon}
              title="Nothing has fired yet"
              hint="Alerts that fire show here, with the price they crossed at and when."
            />
          )
        }
        summary={current.status === 'ready' && alerts.length > 0 ? <span aria-live="polite">{countText}</span> : null}
      />

      {adding && (
        <PriceAlertDialog onClose={() => setAdding(false)} onSaved={armAlert} />
      )}

      {deleteConfirm !== null && (
        <ConfirmModal
          title="Delete alert?"
          message={`The alert for ${deleteConfirm.item_name || 'this item'} leaves the list. You can set it again any time.`}
          confirmLabel="Delete"
          busy={deleting}
          onConfirm={handleDelete}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default Alerts;
