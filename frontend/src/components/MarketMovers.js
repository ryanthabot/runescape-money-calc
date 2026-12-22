import { formatNumber, formatGp, formatPercent } from '../money';
import { formatAge, formatDay } from '../timeAgo';
import Change from './Change';
import DataStatus, { DataStatusPlaceholder } from './DataStatus';
import EmptyState from './EmptyState';
import { BarsIcon, ClockIcon, TrendIcon } from './icons';
import Panel from './Panel';
import RankedList, { FromTo } from './RankedList';
import UnknownFigure from './UnknownFigure';
import '../styles/MarketMovers.css';

// Three of the lists GET /api/market/summary answers, as the Screener shows
// them (docs/design/direction.md, section 6.18): the top movers by guide
// price, the top movers by live trades, and the volume anomalies. Each is a
// panel of ranked rows — the figure the list ranks by, then the figure that
// explains it — and each row is a link to the item's page. Every figure is a
// shared Money or Change; each list's age is the shared chip in its head.
//
// The summary serves ten of a list; a panel shows the first five, the count
// the two pulse panels beside it show. These lists are a glance at what is
// moving; the screener beneath them is the whole market.

const SHOWN = 5;
const COMPACT = { compact: true };

const known = (value) => typeof value === 'number' && Number.isFinite(value);
const valueOf = (figure) => (figure && known(figure.value) ? figure.value : null);

// A figure's age in the API's own words: a stored day is that day, a live
// time is so long ago (the seconds it reports). '' when it names none.
const BARE_DAY = /^\d{4}-\d{2}-\d{2}$/;

function figureAge(figure) {
  const age = figure && figure.age;
  if (!age) return '';
  const at = typeof age.at === 'string' ? age.at.trim() : '';
  if (BARE_DAY.test(at)) return formatDay(at);
  if (known(age.age_seconds)) return formatAge(age.age_seconds);
  return at ? formatDay(at) : '';
}

// The earliest of a list's figure times: a list is as old as its oldest
// figure. null when none of them names a time.
function oldestAt(times) {
  let oldest = null;
  for (const time of times) {
    const ms = typeof time === 'string' ? Date.parse(time) : NaN;
    if (!Number.isFinite(ms)) continue;
    if (oldest === null || ms < oldest) oldest = ms;
  }
  return oldest === null ? null : new Date(oldest).toISOString();
}

// Guide price movers: the window's first and last stored guide price, ranked
// by the size of the move. The leading figure is the move as a Change; the
// supporting one the two prices it was taken from.
function guideMovers(list) {
  return (Array.isArray(list) ? list : []).slice(0, SHOWN).map((mover) => {
    const first = mover.first || {};
    const last = mover.last || {};
    const pct = valueOf(mover.change_pct);
    const days = mover.window ? mover.window.days : null;
    const firstOn = figureAge(first);
    const lastOn = figureAge(last);
    return {
      id: mover.id,
      name: mover.name,
      icon: mover.icon,
      leading: <Change percent={pct} />,
      support: <FromTo from={valueOf(first)} to={valueOf(last)} />,
      detail:
        `${mover.name}: ${formatGp(valueOf(first))}${firstOn ? ` on ${firstOn}` : ''} to ` +
        `${formatGp(valueOf(last))}${lastOn ? ` on ${lastOn}` : ''} — ${formatPercent(pct)}` +
        `${known(days) ? ` over ${formatNumber(days)} stored days` : ''}. Guide price (daily, stored).`
    };
  });
}

// Live trade movers: the 5-minute reported average against the 1-hour one.
// The supporting figure runs from the older average to the newer.
function liveMovers(list) {
  return (Array.isArray(list) ? list : []).slice(0, SHOWN).map((mover) => {
    const avg5 = mover.avg_5m || {};
    const avg1h = mover.avg_1h || {};
    const pct = valueOf(mover.change_pct);
    const age5 = figureAge(avg5);
    const age1h = figureAge(avg1h);
    return {
      id: mover.id,
      name: mover.name,
      icon: mover.icon,
      leading: <Change percent={pct} />,
      support: <FromTo from={valueOf(avg1h)} to={valueOf(avg5)} />,
      detail:
        `${mover.name}: 1-hour average ${formatGp(valueOf(avg1h))}${age1h ? ` (${age1h})` : ''} to ` +
        `5-minute average ${formatGp(valueOf(avg5))}${age5 ? ` (${age5})` : ''} — ${formatPercent(pct)}. ` +
        'Reported trades.'
    };
  });
}

// Volume anomalies: the last hour's reported trades against the stored
// average per hour. The leading figure is how many times the usual hour that
// is; the supporting one the two volumes it was taken from.
function volumeAnomalies(list) {
  return (Array.isArray(list) ? list : []).slice(0, SHOWN).map((anomaly) => {
    const live = anomaly.live_volume_1h || {};
    const hourly = anomaly.stored_avg_hourly_volume || {};
    const ratio = valueOf(anomaly.ratio);
    const threshold = known(anomaly.threshold) ? anomaly.threshold : null;
    const window = anomaly.window || {};
    const liveAge = figureAge(live);
    const toDay = window.to_day ? formatDay(window.to_day) : '';
    return {
      id: anomaly.id,
      name: anomaly.name,
      icon: anomaly.icon,
      leading: ratio === null ? <UnknownFigure /> : `${formatNumber(ratio, COMPACT)}×`,
      support: `${formatNumber(valueOf(live), COMPACT)} vs ${formatNumber(valueOf(hourly), COMPACT)} an hour`,
      detail:
        `${anomaly.name}: ${formatNumber(valueOf(live), COMPACT)} reported trades in the last hour` +
        `${liveAge ? ` (${liveAge})` : ''} against a stored average of ${formatNumber(valueOf(hourly), COMPACT)} an hour` +
        `${known(window.days) ? ` over ${formatNumber(window.days)} stored days${toDay ? ` to ${toDay}` : ''}` : ''}` +
        ` — ${formatNumber(ratio, COMPACT)}×` +
        `${threshold === null ? '' : `, flagged from ${formatNumber(threshold, COMPACT)}×`}.`
    };
  });
}

// One list panel: its title, the caption that says what its two figures are,
// the chip that ages it, and its three states — the shape of its rows, the
// empty state that teaches what it is waiting for, the rows themselves.
function MoverPanel({ title, caption, updatedAt, status, loadingLabel, empty, entries, className }) {
  const loading = status === 'loading';
  return (
    <Panel
      title={title}
      caption={caption}
      className={className}
      action={
        loading ? (
          <DataStatusPlaceholder />
        ) : updatedAt !== undefined ? (
          <DataStatus updatedAt={updatedAt} />
        ) : undefined
      }
    >
      {loading && <RankedList loading rows={SHOWN} loadingLabel={loadingLabel} />}
      {!loading && entries.length === 0 && empty}
      {!loading && entries.length > 0 && <RankedList entries={entries} />}
    </Panel>
  );
}

/**
 * The band of three list panels. `status` is the summary's ('loading' |
 * 'ready' | 'error') and `data` its answer when ready.
 *
 * A summary that failed draws nothing here: the page already says it once,
 * with the Retry, beside the two pulse panels.
 *
 * A list's chip ages the figure it ranks by: the stored lists by the last
 * snapshot, the live ones by the feed's own block time. Each row's tooltip
 * carries every figure with its kind and its age.
 */
export default function MarketMovers({ status, data }) {
  if (status === 'error') return null;

  const loading = status === 'loading';
  const guide = !loading && data ? guideMovers(data.movers_guide) : [];
  const live = !loading && data ? liveMovers(data.movers_live) : [];
  const anomalies = !loading && data ? volumeAnomalies(data.volume_anomalies) : [];

  // A chip only for a list that has a figure to age; the stored data's age
  // is the summary's own `refresh`.
  const guideAge = guide.length > 0 && data ? data.refresh || null : undefined;
  const liveAge =
    live.length > 0 && data ? oldestAt(data.movers_live.map((mover) => mover.change_pct?.age?.at)) : undefined;
  const anomalyAge =
    anomalies.length > 0 && data
      ? oldestAt(data.volume_anomalies.map((anomaly) => anomaly.ratio?.age?.at))
      : undefined;

  return (
    <div className="market-movers">
      <MoverPanel
        className="market-movers-guide"
        title="Guide price movers"
        caption="First to latest stored guide price"
        updatedAt={guideAge}
        status={status}
        loadingLabel="Loading guide price movers"
        entries={guide}
        empty={
          <EmptyState
            icon={ClockIcon}
            title="No guide-price movers yet"
            hint="Movers appear once a couple of days of guide prices are stored. The app takes a snapshot every hour while it runs."
          />
        }
      />
      <MoverPanel
        className="market-movers-live"
        title="Live trade movers"
        caption="1-hour to 5-minute average"
        updatedAt={liveAge}
        status={status}
        loadingLabel="Loading live trade movers"
        entries={live}
        empty={
          <EmptyState
            icon={TrendIcon}
            title="No live movers yet"
            hint="A mover needs both a 5-minute and a 1-hour average from the reported-trade feed, which the app reads while it runs."
          />
        }
      />
      <MoverPanel
        className="market-movers-anomalies"
        title="Volume anomalies"
        caption="Last hour's trades vs the usual hour"
        updatedAt={anomalyAge}
        status={status}
        loadingLabel="Loading volume anomalies"
        entries={anomalies}
        empty={
          <EmptyState
            icon={BarsIcon}
            title="No volume anomalies yet"
            hint="An item is flagged when its last hour's trading runs well above its usual hour, which takes a few days of snapshots. Keep the app running."
          />
        }
      />
    </div>
  );
}
