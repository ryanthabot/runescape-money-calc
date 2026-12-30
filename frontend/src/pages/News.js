import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getApiErrorMessage,
  getNews,
  getNewsHarvestStatus,
  getNewsImpact,
  getNewsWarnings,
  getSeasonal
} from '../api';
import { useAppLayout } from '../context/LayoutContext';
import { formatAge } from '../timeAgo';
import { formatDateLong, formatTimestamp, fromStoredUtc } from '../dateTime';
import { formatGp, formatNumber } from '../money';
import Badge from '../components/Badge';
import { Change } from '../components/Change';
import DataTable, { arrangementForLayout } from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { DataStatus, DataStatusPlaceholder } from '../components/DataStatus';
import { Fieldset, Select } from '../components/FormControls';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import ItemPicker from '../components/ItemPicker';
import Note from '../components/Note';
import PageHeader from '../components/PageHeader';
import RankedList from '../components/RankedList';
import Section from '../components/Section';
import SkeletonList from '../components/SkeletonList';
import Tabs from '../components/Tabs';
import UnknownFigure from '../components/UnknownFigure';
import WikiLink from '../components/WikiLink';
import '../styles/News.css';

// The News & updates page (Goal 9, issue #1470): the player-facing half of the
// market-intelligence backends. Four tabs over four read-only routes:
//
// - Warnings — GET /api/news/warnings: the items the player holds or watches
//   that a stored announcement's wiki Update page names, each with its
//   match/candidate label, the announcement and the wiki page linked.
// - Feed — GET /api/news: Jagex's official RSS, newest first, with the
//   harvest's stamp as the tab's age chip.
// - Updates — GET /api/news/:id/impact: how one announcement moved prices,
//   measured over the app's own price history, ranked, or the honest reason it
//   cannot be measured yet.
// - Seasonal — GET /api/market/seasonal: the Double XP and holiday calendar,
//   and one item's track record around each event's windows, labelled holding
//   or broken (broken is never recommended).
//
// Every tab's answer belongs to one attempt and is shown only under it; the
// impact and track-record answers belong to their picked id besides, so a pick
// or a retry reads as loading until its own answer lands.

// The item page a row's name opens (the address names the item).
const itemPage = (id) => `/search?item=${id}`;

const gpText = (value) => (Number.isFinite(value) ? formatGp(value, { compact: true }) : '—');

// The kinds a warning can carry, in the route's own words.
const KIND_LABELS = { held: 'Held', watched: 'Watched' };

// A countdown span in the shared age clock's own words, without the "ago":
// formatAge says how old a moment is; a window's end says how far off it is.
const spanWords = (seconds) => formatAge(seconds).replace(/ ago$/, '');

// --- Warnings ----------------------------------------------------------------

const NO_WARNINGS = Object.freeze({
  attempt: 0,
  status: 'loading',
  warnings: [],
  unjoined: [],
  windowDays: null,
  error: null
});

const WARNING_COLUMNS = [
  {
    key: 'item',
    label: 'Item',
    card: 'title',
    render: (warning) => (
      <span className="news-item">
        <ItemIcon src={itemIconUrl(warning.item_name)} name={warning.item_name} />
        <Link to={itemPage(warning.api_item_id)}>{warning.item_name || warning.api_item_id}</Link>
      </span>
    )
  },
  {
    key: 'kinds',
    label: 'Held or watched',
    card: 'line',
    render: (warning) => (
      <span className="news-badges">
        {warning.kinds.map((kind) => (
          <Badge key={kind}>{KIND_LABELS[kind] || kind}</Badge>
        ))}
      </span>
    )
  },
  {
    key: 'match',
    label: 'Match',
    card: 'line',
    render: (warning) => (
      <Badge variant={warning.match === 'match' ? 'warning' : 'neutral'}>
        {warning.match === 'match' ? 'Match' : 'Candidate'}
      </Badge>
    )
  },
  {
    key: 'announcement',
    label: 'Announcement',
    card: 'line',
    render: (warning) => (
      <span className="news-stacked">
        <a
          className="news-wrap"
          href={warning.announcement.link}
          target="_blank"
          rel="noopener noreferrer"
        >
          {warning.announcement.title}
        </a>
        <span className="news-muted">{formatAge(warning.announcement.age_seconds) || '—'}</span>
      </span>
    )
  },
  {
    key: 'updatePage',
    label: 'Wiki update page',
    card: 'line',
    render: (warning) => (
      <span className="news-stacked">
        <WikiLink
          href={warning.update_page && warning.update_page.url}
          label={(warning.update_page && warning.update_page.title) || 'Update page'}
          title={warning.update_page && warning.update_page.title}
        />
        <span className="news-muted">
          page read {formatAge(warning.update_page && warning.update_page.age_seconds) || '—'}
        </span>
      </span>
    )
  }
];

function WarningsTab({ view, onViewChange }) {
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_WARNINGS);

  useEffect(() => {
    let cancelled = false;
    getNewsWarnings().then(
      (response) => {
        if (cancelled) return;
        const data = response.data || {};
        setList({
          attempt,
          status: 'ready',
          warnings: data.warnings || [],
          unjoined: data.unjoined || [],
          windowDays: data.window_days || null,
          error: null
        });
      },
      (err) => {
        if (cancelled) return;
        console.error('Fetch error:', err);
        setList({ ...NO_WARNINGS, attempt, status: 'error', error: getApiErrorMessage(err, 'Failed to load warnings') });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const ready = list.status === 'ready';

  return (
    <Section
      title="Warnings"
      caption={
        list.windowDays
          ? `Announcements of the last ${list.windowDays} days that name something you hold or watch`
          : 'Announcements that name something you hold or watch'
      }
    >
      {list.status === 'error' ? (
        <ErrorState message={list.error} onRetry={retry} />
      ) : (
        <DataTable
          className="news-table"
          caption="Warnings"
          columns={WARNING_COLUMNS}
          rows={list.warnings}
          sortable={false}
          loading={list.status === 'loading'}
          loadingLabel="Loading warnings"
          arrangement={view}
          onArrangementChange={onViewChange}
          summary={ready ? `${list.warnings.length} ${list.warnings.length === 1 ? 'warning' : 'warnings'}` : null}
          empty={
            <EmptyState
              title="No warnings"
              hint="Items you hold or watch are checked against every game update the app stores; one that names them warns here."
            />
          }
        />
      )}
      {ready && list.unjoined.length > 0 && (
        <Note>
          {list.unjoined.length} announcement{list.unjoined.length === 1 ? '' : 's'} in the window{' '}
          {list.unjoined.length === 1 ? 'has' : 'have'} no matching wiki Update page yet.
        </Note>
      )}
    </Section>
  );
}

// --- Feed ---------------------------------------------------------------------

const NO_FEED = Object.freeze({
  attempt: 0,
  status: 'loading',
  news: [],
  total: 0,
  harvest: null,
  error: null
});

const FEED_COLUMNS = [
  {
    key: 'title',
    label: 'Announcement',
    card: 'title',
    render: (row) => (
      <span className="news-stacked">
        <a className="news-wrap" href={row.link} target="_blank" rel="noopener noreferrer">
          {row.title}
        </a>
        {row.description ? <span className="news-muted news-wrap">{row.description}</span> : null}
      </span>
    )
  },
  {
    key: 'category',
    label: 'Category',
    card: 'line',
    render: (row) => (row.category ? <Badge>{row.category}</Badge> : <UnknownFigure />)
  },
  {
    key: 'published',
    label: 'Published',
    card: 'line',
    render: (row) => (
      <span className="news-muted">{formatTimestamp(fromStoredUtc(row.pub_date)) || '—'}</span>
    )
  }
];

function FeedTab({ view, onViewChange }) {
  const [attempt, setAttempt] = useState(0);
  const [feed, setFeed] = useState(NO_FEED);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getNews(), getNewsHarvestStatus()]).then(
      ([newsResponse, harvestResponse]) => {
        if (cancelled) return;
        const data = newsResponse.data || {};
        setFeed({
          attempt,
          status: 'ready',
          news: data.news || [],
          total: data.total || 0,
          harvest: harvestResponse.data || null,
          error: null
        });
      },
      (err) => {
        if (cancelled) return;
        console.error('Fetch error:', err);
        setFeed({ ...NO_FEED, attempt, status: 'error', error: getApiErrorMessage(err, 'Failed to load the news feed') });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const ready = feed.status === 'ready';
  const stamp = feed.harvest && feed.harvest.last_success ? feed.harvest.last_success.harvested_at : null;
  const chip =
    feed.status === 'loading' ? (
      <DataStatusPlaceholder />
    ) : (
      <DataStatus updatedAt={stamp} failed={ready && feed.harvest && feed.harvest.status === 'error'} label="Feed" />
    );

  return (
    <Section title="Jagex news feed" caption="The official RuneScape news RSS, newest first" action={chip}>
      {feed.status === 'error' ? (
        <ErrorState message={feed.error} onRetry={retry} />
      ) : (
        <DataTable
          className="news-table"
          caption="Jagex news feed"
          columns={FEED_COLUMNS}
          rows={feed.news}
          sortable={false}
          loading={feed.status === 'loading'}
          loadingLabel="Loading the feed"
          arrangement={view}
          onArrangementChange={onViewChange}
          summary={
            ready && feed.total > feed.news.length
              ? `${feed.news.length} of ${feed.total} announcements`
              : ready
                ? `${feed.news.length} ${feed.news.length === 1 ? 'announcement' : 'announcements'}`
                : null
          }
          empty={
            <EmptyState
              title="No announcements yet"
              hint="The feed fills itself from Jagex's news RSS shortly after the app starts, then keeps itself current."
            />
          }
        />
      )}
    </Section>
  );
}

// --- Updates ------------------------------------------------------------------

const NO_UPDATES = Object.freeze({ attempt: 0, status: 'loading', announcements: [], error: null });
const NO_IMPACT = Object.freeze({ id: null, status: 'idle', answer: null, error: null });

// One ranked mover row: the figure the list ranks by is the post-window move,
// the one that explains it is the run-up; the tooltip carries the two prices
// and the figures' kind.
function moverEntry(mover) {
  const name = mover.name || `Item ${mover.item_id}`;
  const post = mover.post_window_move;
  const pre = mover.pre_window_move;
  return {
    id: mover.item_id,
    name,
    icon: itemIconUrl(name),
    leading: <Change percent={post ? post.pct : null} />,
    support: <Change percent={pre ? pre.pct : null} />,
    detail:
      `${name}: ${post ? formatNumber(post.pct) + '%' : 'no figure'} over the 7 days after publication` +
      (post ? ` (from ${gpText(post.from && post.from.price)} to ${gpText(post.to && post.to.price)})` : '') +
      `, ${pre ? formatNumber(pre.pct) + '%' : 'no figure'} over the 7 days before. ${post ? post.kind : ''}`
  };
}

function ImpactAnswer({ answer }) {
  if (answer.status === 'ok') {
    const movers = answer.items || [];
    return (
      <>
        <Note>
          Measured from {formatDateLong((answer.windows && answer.windows.pre && answer.windows.pre.from) || null)} to{' '}
          {formatDateLong((answer.windows && answer.windows.post && answer.windows.post.to) || null)} · items moving{' '}
          {answer.threshold_pct}% or more after publication · ranked by the size of the move
        </Note>
        {movers.length === 0 ? (
          <EmptyState
            title="No abnormal moves"
            hint="No item the app prices moved that far across this announcement's window."
          />
        ) : (
          <>
            <RankedList
              entries={movers.map(moverEntry)}
              rows={movers.length}
              loadingLabel="Loading movers"
            />
            {answer.total > movers.length && (
              <Note>Showing the largest {movers.length} of {answer.total} movers.</Note>
            )}
          </>
        )}
      </>
    );
  }
  return (
    <div className="news-impact-state">
      <Badge variant={answer.status === 'impact_unavailable' ? 'warning' : 'neutral'}>
        {answer.status === 'impact_unavailable' ? 'Too soon' : 'Not enough history'}
      </Badge>
      <Note>{answer.reason}</Note>
      {answer.post_window_ends_at && (
        <Note>Measurable from {formatDateLong(answer.post_window_ends_at)}.</Note>
      )}
    </div>
  );
}

function UpdatesTab() {
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_UPDATES);
  const [pickedId, setPickedId] = useState(null);
  const [impact, setImpact] = useState(NO_IMPACT);
  const pickedRef = useRef(null);
  const impactSeq = useRef(0);

  const loadImpact = useCallback((id) => {
    if (id == null) return;
    const seq = impactSeq.current + 1;
    impactSeq.current = seq;
    setImpact({ id, status: 'loading', answer: null, error: null });
    getNewsImpact(id).then(
      (response) => {
        if (seq !== impactSeq.current) return;
        setImpact({ id, status: 'ready', answer: response.data || {}, error: null });
      },
      (err) => {
        if (seq !== impactSeq.current) return;
        console.error('Fetch error:', err);
        setImpact({
          id,
          status: 'error',
          answer: null,
          error: getApiErrorMessage(err, 'Failed to measure the update impact')
        });
      }
    );
  }, []);

  const pick = useCallback(
    (id) => {
      pickedRef.current = id;
      setPickedId(id);
      loadImpact(id);
    },
    [loadImpact]
  );

  useEffect(() => {
    let cancelled = false;
    getNews().then(
      (response) => {
        if (cancelled) return;
        const rows = (response.data && response.data.news) || [];
        setList({ attempt, status: 'ready', announcements: rows, error: null });
        // The newest announcement is the one to measure until the player
        // picks another; a list retry keeps the pick that survived it.
        if (pickedRef.current == null && rows.length > 0) pick(rows[0].id);
      },
      (err) => {
        if (cancelled) return;
        console.error('Fetch error:', err);
        setList({ ...NO_UPDATES, attempt, status: 'error', error: getApiErrorMessage(err, 'Failed to load the announcements') });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, pick]);

  const retryList = useCallback(() => setAttempt((value) => value + 1), []);
  const retryImpact = useCallback(() => loadImpact(pickedId), [loadImpact, pickedId]);

  const impactPending = impact.status === 'loading' || impact.id !== pickedId;

  return (
    <Section
      title="Update impact"
      caption="How one announcement moved prices, measured over the app's own price history"
    >
      {list.status === 'error' ? (
        <ErrorState message={list.error} onRetry={retryList} />
      ) : list.status === 'loading' ? (
        <SkeletonList rows={3} label="Loading announcements" />
      ) : list.announcements.length === 0 ? (
        <EmptyState
          title="No announcements yet"
          hint="The announcements the feed stores are the ones an impact can be measured for."
        />
      ) : (
        <>
          <Fieldset label="Announcement" inline>
            <Select
              options={list.announcements.map((row) => ({ value: String(row.id), label: row.title }))}
              value={pickedId == null ? '' : String(pickedId)}
              onChange={(event) => pick(Number(event.target.value))}
              aria-label="Announcement"
            />
          </Fieldset>
          {impact.status === 'error' && !impactPending ? (
            <ErrorState message={impact.error} onRetry={retryImpact} />
          ) : impactPending || impact.status === 'idle' ? (
            <RankedList loading rows={5} loadingLabel="Measuring the impact" />
          ) : (
            <div className="news-impact">
              <ImpactAnswer answer={impact.answer} />
            </div>
          )}
        </>
      )}
    </Section>
  );
}

// --- Seasonal -----------------------------------------------------------------

const NO_CALENDAR = Object.freeze({
  attempt: 0,
  status: 'loading',
  current: [],
  upcoming: [],
  accessed: null,
  error: null
});
const NO_TRACK = Object.freeze({ id: null, status: 'idle', answer: null, error: null });

const TRACK_LABELS = {
  holding: { label: 'Holding', variant: 'success' },
  broken: { label: 'Broken', variant: 'error' },
  insufficient_history: { label: 'Insufficient history', variant: 'neutral' }
};

const CALENDAR_COLUMNS = [
  {
    key: 'event',
    label: 'Event',
    card: 'title',
    render: (row) => (
      <span className="news-item">
        <span>{row.type_name}</span>
        <WikiLink
          href={row.wiki_url}
          label=""
          aria-label={`${row.type_name} on the RuneScape Wiki`}
          title={row.type_name}
        />
      </span>
    )
  },
  {
    key: 'status',
    label: 'Status',
    card: 'line',
    render: (row) =>
      row.status === 'current' ? (
        <Badge variant="success">Current</Badge>
      ) : (
        <Badge>Upcoming</Badge>
      )
  },
  {
    key: 'window',
    label: 'Window',
    card: 'line',
    render: (row) => (
      <span className="news-stacked">
        <span>
          {formatDateLong(row.start)} → {formatDateLong(row.end)}
        </span>
        <span className="news-muted">
          {row.status === 'current'
            ? `ends in ${spanWords(row.ends_in_seconds) || '—'}`
            : `starts in ${spanWords(row.starts_in_seconds) || '—'}`}
        </span>
      </span>
    )
  },
  {
    key: 'notes',
    label: 'Notes',
    card: 'line',
    render: (row) => (row.notes ? <span className="news-wrap">{row.notes}</span> : <UnknownFigure />)
  }
];

function trackMeans(type, key) {
  const mean = type.means ? type.means[key] : null;
  const value = mean ? mean.value : null;
  return <Change percent={value == null ? null : value * 100} />;
}

const TRACK_COLUMNS = [
  {
    key: 'event',
    label: 'Event',
    card: 'title',
    render: (row) => (
      <span className="news-item">
        <span>{row.name}</span>
        <WikiLink href={row.wiki_url} label="" aria-label={`${row.name} on the RuneScape Wiki`} title={row.name} />
      </span>
    )
  },
  {
    key: 'track',
    label: 'Track record',
    card: 'line',
    render: (row) => {
      const known = TRACK_LABELS[row.label];
      return known ? <Badge variant={known.variant}>{known.label}</Badge> : <UnknownFigure />;
    }
  },
  {
    key: 'verdict',
    label: 'Verdict',
    card: 'line',
    render: (row) =>
      row.recommended ? (
        <Badge variant="success">Recommended</Badge>
      ) : (
        <Badge>Not recommended</Badge>
      )
  },
  {
    key: 'holdRate',
    label: 'Hold rate',
    numeric: true,
    card: 'line',
    render: (row) =>
      row.hold_rate == null ? (
        <UnknownFigure />
      ) : (
        <span className="rs-money">{formatNumber(row.hold_rate * 100)}%</span>
      )
  },
  {
    key: 'windows',
    label: 'Windows held',
    card: 'line',
    render: (row) => (
      <span className="news-muted">
        {row.held_count} of {row.observed_count} observed of {row.occurrences.length}
      </span>
    )
  },
  {
    key: 'runUp',
    label: 'Run-up (mean)',
    numeric: true,
    card: 'line',
    render: (row) => trackMeans(row, 'pre_window_run_up')
  },
  {
    key: 'during',
    label: 'During (mean)',
    numeric: true,
    card: 'emphasis',
    render: (row) => trackMeans(row, 'during_window_move')
  },
  {
    key: 'after',
    label: 'After (mean)',
    numeric: true,
    card: 'line',
    render: (row) => trackMeans(row, 'post_window_drift')
  }
];

function SeasonalTab({ view, onViewChange }) {
  const [attempt, setAttempt] = useState(0);
  const [calendar, setCalendar] = useState(NO_CALENDAR);
  const [picked, setPicked] = useState(null);
  const [track, setTrack] = useState(NO_TRACK);
  const trackSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    getSeasonal().then(
      (response) => {
        if (cancelled) return;
        const data = response.data || {};
        setCalendar({
          attempt,
          status: 'ready',
          current: data.current || [],
          upcoming: data.upcoming || [],
          accessed: data.accessed || null,
          error: null
        });
      },
      (err) => {
        if (cancelled) return;
        console.error('Fetch error:', err);
        setCalendar({
          ...NO_CALENDAR,
          attempt,
          status: 'error',
          error: getApiErrorMessage(err, 'Failed to load the seasonal calendar')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const loadTrack = useCallback((item) => {
    if (item == null || item.id == null) return;
    const seq = trackSeq.current + 1;
    trackSeq.current = seq;
    setPicked(item);
    setTrack({ id: item.id, status: 'loading', answer: null, error: null });
    getSeasonal({ api_item_id: item.id }).then(
      (response) => {
        if (seq !== trackSeq.current) return;
        setTrack({ id: item.id, status: 'ready', answer: response.data || {}, error: null });
      },
      (err) => {
        if (seq !== trackSeq.current) return;
        console.error('Fetch error:', err);
        setTrack({
          id: item.id,
          status: 'error',
          answer: null,
          error: getApiErrorMessage(err, 'Failed to measure the seasonal track record')
        });
      }
    );
  }, []);

  const retryCalendar = useCallback(() => setAttempt((value) => value + 1), []);
  const retryTrack = useCallback(() => loadTrack(picked), [loadTrack, picked]);

  const rows = [...calendar.current, ...calendar.upcoming];
  const calendarReady = calendar.status === 'ready';
  const trackRows = track.answer ? track.answer.event_types || [] : [];
  const trackPending = track.status === 'loading' || (picked != null && track.answer && track.answer.item && track.answer.item.id !== picked.id);

  return (
    <div className="news-seasonal">
      <Section
        title="Seasonal calendar"
        caption="The Double XP and holiday windows, from the wiki's event listings"
        action={
          calendar.status === 'loading' ? (
            <DataStatusPlaceholder />
          ) : (
            <DataStatus updatedAt={calendar.accessed} label="Calendar" />
          )
        }
      >
        {calendar.status === 'error' ? (
          <ErrorState message={calendar.error} onRetry={retryCalendar} />
        ) : (
          <DataTable
            className="news-table"
            caption="Seasonal calendar"
            columns={CALENDAR_COLUMNS}
            rows={rows}
            sortable={false}
            loading={calendar.status === 'loading'}
            loadingLabel="Loading the calendar"
            arrangement={view}
            onArrangementChange={onViewChange}
            summary={calendarReady ? `${rows.length} ${rows.length === 1 ? 'window' : 'windows'}` : null}
            empty={
              <EmptyState
                title="No windows coming up"
                hint="The calendar ships with the app and refreshes from the wiki's event listings on its own schedule."
              />
            }
          />
        )}
      </Section>
      <Section
        title="Seasonal track record"
        caption="One item's price around each event's windows, labelled from its own history"
      >
        <ItemPicker
          onPick={loadTrack}
          selectedId={picked ? picked.id : undefined}
          label="Pick an item"
          intro="Search for an item to see how its price has moved around each Double XP and holiday window so far."
        />
        {track.status === 'error' && !trackPending ? (
          <ErrorState message={track.error} onRetry={retryTrack} />
        ) : picked == null ? null : (
          <DataTable
            className="news-table"
            caption="Seasonal track record"
            columns={TRACK_COLUMNS}
            rows={trackRows}
            sortable={false}
            loading={trackPending || track.status === 'idle'}
            loadingLabel="Measuring the track record"
            arrangement={view}
            onArrangementChange={onViewChange}
            summary={
              track.status === 'ready' && track.answer.item
                ? `${track.answer.item.name} around ${trackRows.length} event types`
                : null
            }
            empty={
              <EmptyState
                title="No event types stored"
                hint="The track record reads the shipped event calendar, which the app holds on its own."
              />
            }
          />
        )}
      </Section>
    </div>
  );
}

// --- The page -----------------------------------------------------------------

export default function News() {
  const layout = useAppLayout();
  const [view, setView] = useState(null);
  const arrangement = view ?? arrangementForLayout(layout);

  return (
    <div className="news-page">
      <PageHeader
        title="News & updates"
        subtitle="The Jagex feed, what past updates did to prices, and the seasonal calendar."
        attribution
      />
      <Tabs
        tabs={[
          { label: 'Warnings', content: <WarningsTab view={arrangement} onViewChange={setView} /> },
          { label: 'Feed', content: <FeedTab view={arrangement} onViewChange={setView} /> },
          { label: 'Updates', content: <UpdatesTab /> },
          { label: 'Seasonal', content: <SeasonalTab view={arrangement} onViewChange={setView} /> }
        ]}
      />
    </div>
  );
}
