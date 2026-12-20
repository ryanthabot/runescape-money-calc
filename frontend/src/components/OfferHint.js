import { useEffect, useState } from 'react';
import { getApiErrorMessage, getOfferHint } from '../api';
import { formatAge } from '../timeAgo';
import Badge from './Badge';
import EmptyState from './EmptyState';
import ErrorState from './ErrorState';
import Money from './Money';
import Region from './Region';
import SkeletonStats from './SkeletonStats';
import Stat from './Stat';
import { AlertIcon, TrendIcon } from './icons';
import '../styles/OfferHint.css';

// "What to offer" on the item page (docs/design/direction.md, section 6.15):
// GET /api/market/offer_hint's answer as a strip of Stats — the margin after
// tax and the margin before it, each a signed Money figure in the colour of
// its sign, then the suggested buy and sell offers. Every figure says what it
// was worked out from and how old that is; a side with no suggestion is the
// em dash with the route's reason, never a guessed price. One request per
// item, never on a timer.

// No answer yet (and the shape a retry has before its own answer lands).
const NO_ANSWER = Object.freeze({ itemId: null, attempt: null, status: 'loading', data: null, error: null });

const known = (value) => typeof value === 'number' && Number.isFinite(value);

// A route reason in a sentence's voice: "No instant buy trade".
function sentence(text) {
  return typeof text === 'string' && text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

// What a suggestion was taken from, in words.
const BASIS = { instant: 'last instant trade', '5m-average': '5-minute average' };

// The margin figures live at the top of the answer; before the route answered
// them the fields are simply absent, and the em dash carries the reason.
function marginValue(figure) {
  return known(figure && figure.value) ? figure.value : null;
}

function marginAge(figure) {
  return figure && typeof figure.age_seconds === 'number' ? formatAge(figure.age_seconds) : '';
}

function Offer({ label, side }) {
  const suggestion = side && side.suggestion;
  const basis = suggestion ? BASIS[suggestion.basis] || suggestion.basis : null;
  const age = suggestion ? formatAge(suggestion.age_seconds) : '';
  return (
    <Stat
      label={label}
      value={<Money value={suggestion ? suggestion.value : null} compact />}
      hint={
        suggestion ? (
          <>
            <span>reported trades</span>
            {basis && <span>{basis}</span>}
            {age && (
              <time className="offer-hint-age" dateTime={suggestion.time || undefined}>
                {age}
              </time>
            )}
          </>
        ) : (
          sentence(side && side.reason)
        )
      }
    />
  );
}

function Margin({ label, figure, before, note }) {
  const value = marginValue(figure);
  const age = marginAge(figure);
  return (
    <Stat
      label={label}
      value={<Money value={value} signed compact />}
      hint={
        value === null ? (
          note
        ) : (
          <>
            <span>{before ? 'before tax' : 'after tax'}</span>
            <span>per item</span>
            {age && (
              <time className="offer-hint-age" dateTime={figure.time || undefined}>
                {age}
              </time>
            )}
          </>
        )
      }
    />
  );
}

export default function OfferHint({ itemId }) {
  const [attempt, setAttempt] = useState(0);
  // One answer per item and attempt, kept but never shown once a newer
  // request exists: a retry reads as loading until its own answer lands, and
  // a slow answer for the item before cannot replace it.
  const [answer, setAnswer] = useState(NO_ANSWER);

  useEffect(() => {
    if (itemId == null) return undefined;
    let cancelled = false;
    getOfferHint(itemId).then(
      (response) => {
        if (cancelled) return;
        setAnswer({ itemId, attempt, status: 'ready', data: response.data ?? null, error: null });
      },
      (err) => {
        if (cancelled) return;
        // An item the feed does not know is no data, not a failure.
        const missing = err?.response?.status === 404;
        setAnswer(
          missing
            ? { itemId, attempt, status: 'ready', data: null, error: null }
            : {
                itemId,
                attempt,
                status: 'error',
                data: null,
                error: getApiErrorMessage(err, 'Unable to load the offer hint.')
              }
        );
      }
    );
    return () => {
      cancelled = true;
    };
  }, [itemId, attempt]);

  if (itemId == null) return null;

  const current = answer.itemId === itemId && answer.attempt === attempt ? answer : NO_ANSWER;
  const data = current.status === 'ready' ? current.data : null;
  const buy = data ? data.buy : null;
  const sell = data ? data.sell : null;
  const hasSides = buy != null || sell != null;

  // Why a margin is unknown: the first side that has no suggestion says so.
  const sideReason = (buy && buy.suggestion ? null : buy && buy.reason) || (sell && sell.suggestion ? null : sell && sell.reason);
  const missingMargin = sentence(sideReason) || 'No margin yet';
  const stale = Boolean(data && data.stale);

  return (
    <Region
      title="What to offer"
      kind="live-computed"
      action={
        stale ? (
          <Badge variant="warning">
            <AlertIcon size={14} className="offer-hint-stale-icon" />
            May be out of date
          </Badge>
        ) : null
      }
      className="offer-hint"
    >
      {current.status === 'loading' && <SkeletonStats count={4} label="Loading the offer hint" />}

      {current.status === 'error' && (
        <ErrorState message={current.error} onRetry={() => setAttempt((n) => n + 1)} />
      )}

      {current.status === 'ready' && !hasSides && (
        <EmptyState
          icon={TrendIcon}
          title="No offer hint for this item yet"
          hint="The hint is worked out from the reported-trade feed once the item has traded."
        />
      )}

      {current.status === 'ready' && hasSides && (
        <ul className="stat-strip offer-hint-strip">
          <li>
            <Margin
              label="Margin after tax"
              figure={data.margin_after_tax}
              note={missingMargin}
            />
          </li>
          <li>
            <Margin label="Margin" figure={data.margin} before note={missingMargin} />
          </li>
          <li>
            <Offer label="Offer to buy" side={buy} />
          </li>
          <li>
            <Offer label="Offer to sell" side={sell} />
          </li>
        </ul>
      )}
    </Region>
  );
}
