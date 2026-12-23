import { useEffect, useId, useState } from 'react';
import { getApiErrorMessage, getMarketIndexes } from '../api';
import { MISSING, formatNumber } from '../money';
import { formatTimeAgo } from '../timeAgo';
import { DataStatus, describeDataStatus } from './DataStatus';
import Badge from './Badge';
import Change from './Change';
import EmptyState from './EmptyState';
import ErrorState from './ErrorState';
import Stat from './Stat';
import WikiLink from './WikiLink';
import { TrendIcon } from './icons';
import '../styles/MarketIndexes.css';

// The strip has six tiles, so its loading state has six.
const STAT_TILES = ['a', 'b', 'c', 'd', 'e', 'f'];

// No answer yet (and the shape a retry has before its own answer lands).
const NO_INDEXES = Object.freeze({ attempt: null, status: 'loading', data: null, error: null });

// The six wiki Grand Exchange market indexes as a strip of stats: each index's
// value, its day change (a Change: sign and percent in the trend colour), the
// age of each figure — the value's own stamp, and the day change's the moment
// its 90-day series was last fetched, which can lag the value when a series
// is backing off — and a link to the index's page. Index points are not gp,
// so the value is a plain number. Fetches once when mounted - never on a timer.
function MarketIndexes() {
  const titleId = useId();
  const [attempt, setAttempt] = useState(0);
  // One answer per attempt, kept but never shown once a newer attempt exists:
  // a retry reads as loading until its own answer lands, and a slow answer for
  // an earlier attempt cannot replace it.
  const [answer, setAnswer] = useState(NO_INDEXES);

  useEffect(() => {
    let cancelled = false;
    getMarketIndexes()
      .then((response) => {
        if (cancelled) return;
        setAnswer({ attempt, status: 'ready', data: response.data || null, error: null });
      })
      .catch((err) => {
        if (cancelled) return;
        setAnswer({
          attempt,
          status: 'error',
          data: null,
          error: getApiErrorMessage(err, 'Market indexes unavailable.')
        });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const current = answer.attempt === attempt ? answer : NO_INDEXES;
  const indexes = (current.data && current.data.indexes) || [];
  const kind = current.data && current.data.kind;

  return (
    <section className="market-indexes" aria-labelledby={titleId}>
      <div className="market-indexes-head">
        <h3 className="market-indexes-title" id={titleId}>
          Market indexes
        </h3>
        {kind && <Badge>{kind}</Badge>}
      </div>

      {current.status === 'loading' && (
        <div className="market-indexes-grid stat-strip" role="status" aria-label="Loading market indexes">
          <span className="rs-visually-hidden">Loading market indexes…</span>
          {STAT_TILES.map((tile) => (
            <div className="stat" key={tile} aria-hidden="true">
              <span className="skeleton-line rs-skeleton-label" />
              <span className="skeleton-line rs-skeleton-value" />
              <span className="skeleton-line rs-skeleton-hint" />
            </div>
          ))}
        </div>
      )}

      {current.status === 'error' && (
        <ErrorState message={current.error} onRetry={() => setAttempt((n) => n + 1)} />
      )}

      {current.status === 'ready' && indexes.length === 0 && (
        <EmptyState
          icon={TrendIcon}
          title="No market index data yet"
          hint="The six Grand Exchange indexes appear after the next market refresh."
        />
      )}

      {current.status === 'ready' && indexes.length > 0 && (
        <ul className="market-indexes-grid stat-strip">
          {indexes.map((index) => {
            const age = formatTimeAgo(index.updated_at);
            // The day change's own age: when the series behind it was last
            // fetched, not the response's freshness — a backed-off series is
            // older than the run, and says so here. The line exists only when
            // there is a change to age: the backend answers change: null when
            // its series has no usable previous point, and a dash is no
            // figure to stamp. And a series instant 48 hours or more old is
            // past the day the change describes, so it takes the shared
            // DataStatus stale wording instead of the 'day change … ago'
            // misnomer (the recorded decision on #942's tails).
            const changeKnown = index.change !== null;
            const changeStatus = changeKnown ? describeDataStatus(index.series_fetched_at) : null;
            const changeStale = changeStatus !== null && changeStatus.state === 'stale';
            const changeAge = changeKnown && !changeStale ? formatTimeAgo(index.series_fetched_at) : '';
            return (
              <li className="market-index-tile" key={index.id}>
                <Stat
                  label={index.name}
                  value={index.price === null ? MISSING : formatNumber(index.price)}
                  hint={
                    <>
                      <Change value={index.change} percent={index.change_pct} />
                      {changeStale && <DataStatus updatedAt={index.series_fetched_at} />}
                      {!changeStale && changeAge && (
                        <span className="market-index-age">day change {changeAge}</span>
                      )}
                      <span className="market-index-age">
                        {age ? `updated ${age}` : 'age unknown'}
                      </span>
                      <WikiLink href={index.wiki_url} label="Wiki" className="market-index-wiki" iconSize={12} />
                    </>
                  }
                />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default MarketIndexes;
