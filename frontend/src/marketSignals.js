// The words of the backend's market signals (backend/src/services/
// marketSignals.js): how a label reads on a badge or a chip, and what the
// figure that triggered a signal says.
//
// The labels a screen may offer come from the screener's own answer
// (`signal_labels`), so a page can only ask for a signal this server filters
// by; a label these words do not know still renders, as its own name.
//
// An explanation never states a threshold. The thresholds are the server's
// to tune, and every signal carries the figure and the threshold that
// triggered it (docs/design/direction.md, section 6.18).
import { formatGp, formatNumber, formatPercent } from './money';
import { formatDay, formatTimeAgo } from './timeAgo';

export const SIGNAL_WORDS = Object.freeze({
  surge: { name: 'Surge', hint: 'Trading well above its 7-day and 30-day averages.' },
  dump: { name: 'Dump', hint: 'Trading well below its 7-day and 30-day averages.' },
  accumulation: { name: 'Accumulation', hint: 'Unusually heavy trading while the price holds.' },
  wide_spread: { name: 'Wide spread', hint: 'A wide gap between what buyers pay and what sellers take.' },
  thin: { name: 'Thin', hint: 'Too little trading to trust a fill.' },
  alch: { name: 'Alch', hint: 'High Alchemy would pay after the nature rune.' },
  overpriced: { name: 'Overpriced', hint: 'Far above its 90-day median while trading falls.' }
});

const compact = { compact: true };

const inWords = (label) => String(label).replace(/_/g, ' ');
const capitalise = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// A label as it reads: the word the direction gives it, or for a signal
// these words have not met, its own name with its underscores opened up.
export function signalName(label) {
  const known = SIGNAL_WORDS[label];
  return known ? known.name : capitalise(inWords(label));
}

// One sentence on what the signal means, without a number; null for a label
// these words do not know.
export function signalHint(label) {
  const known = SIGNAL_WORDS[label];
  return known ? known.hint : null;
}

// The figure that triggered a signal, with the threshold it was flagged
// from — each under the service's own name for it (marketSignals.js).
const FIGURES = {
  deviation7dPct: (figure) =>
    `${formatPercent(figure.value)} against the 7-day average, flagged from ${formatNumber(figure.threshold)}%`,
  volumeRatio: (figure) =>
    `${formatNumber(figure.value, compact)}× its earlier daily volume, flagged from ${formatNumber(figure.threshold, compact)}×`,
  spreadPct: (figure) =>
    `${formatNumber(figure.value, compact)}% between instant buy and instant sell, flagged from ${formatNumber(figure.threshold, compact)}%`,
  avgVolume: (figure) =>
    `${formatNumber(figure.value, compact)} traded a day on average, flagged below ${formatNumber(figure.threshold, compact)}`,
  alchProfit: (figure) =>
    `${formatGp(figure.value, compact)} after one nature rune, flagged from ${formatGp(figure.threshold)}`,
  priceVsMedian90Pct: (figure) =>
    `${formatPercent(figure.value)} against the 90-day median, flagged from ${formatNumber(figure.threshold)}%`
};

// The family a signal was computed from, in words (the service's `kind`).
const KINDS = {
  'stored-history': 'stored daily history',
  'reported-trades': 'reported trades',
  catalogue: 'the item catalogue'
};

const BARE_DAY = /^\d{4}-\d{2}-\d{2}$/;

// A signal's age: a stored day is "as of" that day, a live time is so long
// ago, and a signal with no age says so rather than guessing one.
function ageWords(age, now) {
  if (age === null || age === undefined || age === '') return 'age unknown';
  if (typeof age === 'string' && BARE_DAY.test(age.trim())) return `as of ${formatDay(age)}`;
  const ago = formatTimeAgo(age, now);
  return ago || 'age unknown';
}

/**
 * What a signal says in full, for a tooltip or a detail row:
 * `Surge — +21.5% against the 7-day average, flagged from 10%. Stored daily
 * history, as of 20 Dec.` A signal without a figure these words know keeps
 * its name and its meaning. `withName: false` leaves the name off, for a row
 * that already carries it as its label. `now` is for tests.
 */
export function signalDetail(signal, { now = Date.now(), withName = true } = {}) {
  if (!signal) return '';
  const name = signalName(signal.label);
  const build = signal.figure ? FIGURES[signal.figure.name] : null;
  const hint = signalHint(signal.label);

  let figure;
  if (build) {
    figure = `${withName ? `${name} — ` : ''}${build(signal.figure)}.`;
  } else if (hint) {
    figure = withName ? `${name} — ${hint}` : hint;
  } else {
    figure = withName ? `${name}.` : '';
  }

  const source = KINDS[signal.kind];
  return [figure, `${source ? capitalise(source) : 'Source unknown'}, ${ageWords(signal.age, now)}.`]
    .filter(Boolean)
    .join(' ');
}

// The labels a screen may offer: the answer's own list when it carries one,
// else nothing (never a guess at the server's).
export function signalLabelsOf(answer) {
  const labels = answer && answer.signal_labels;
  return Array.isArray(labels) ? labels.filter((label) => typeof label === 'string' && label) : [];
}
