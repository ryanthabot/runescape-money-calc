import { MISSING, formatNumber } from './money';

// The words of a calculator row's traded volume and liquidity (issue #1515).
//
// The backend computes the rule (backend/src/services/liquidity.js): the
// output's traded volume from the reported-trade feed's 5-minute and 1-hour
// block averages, the sell-through time at the player's rate, and the
// verdict - Liquid (absorbed within the hour), Slow (within a day), Thin
// (longer than a day, or the output did not trade). This module only writes
// those answers: the figure with its unit, the badge's word and colour, and
// the sentence in words that is the tooltip. Every unknown is the em dash,
// never a 0.

export const LIQUIDITY_LABEL = Object.freeze({
  liquid: 'Liquid',
  slow: 'Slow',
  thin: 'Thin'
});

// Colour only for meaning: a market that absorbs the output is the success
// tone, one that takes a day the warning tone, one that cannot the error tone.
export const LIQUIDITY_VARIANT = Object.freeze({
  liquid: 'success',
  slow: 'warning',
  thin: 'error'
});

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const DAYS_PER_MONTH = 30;
// Days up to two months, then months: a thin market's "~3 months" reads
// better than "~83 days", a six-week wait still counts its days.
const DAYS_BEFORE_MONTHS = 2 * DAYS_PER_MONTH;

const compact = (value) => (Number.isFinite(value) ? formatNumber(value, { compact: true }) : MISSING);

// The volume figure with its unit, as the brief writes it: "12.3k/h traded"
// for the last hour's traded quantity; the em dash when there is none.
export function formatVolume(volume) {
  if (!volume || !Number.isFinite(volume.one_hour)) return MISSING;
  return `${compact(volume.one_hour)}/h traded`;
}

// A duration in words: "under a minute", "~50 min", "~3 hr", "~3 days",
// "~3 months". The tilde is the app's word for an estimate.
export function formatDuration(minutes) {
  if (!Number.isFinite(minutes)) return MISSING;
  if (minutes < 1) return 'under a minute';
  if (minutes < MINUTES_PER_HOUR) return `~${Math.round(minutes)} min`;
  if (minutes < MINUTES_PER_DAY) {
    const hours = minutes / MINUTES_PER_HOUR;
    return `~${Number.isInteger(hours) ? hours : Math.round(hours * 10) / 10} hr`;
  }
  const days = minutes / MINUTES_PER_DAY;
  if (days < DAYS_BEFORE_MONTHS) {
    return `~${Number.isInteger(days) ? days : Math.round(days * 10) / 10} days`;
  }
  return `~${Math.round(days / DAYS_PER_MONTH)} months`;
}

// The traded volume in a sentence: the hour's figure, then the block's when
// the item traded in it. Null when there is no volume (the reason stands in
// the tooltip's place).
export function volumeWords(volume) {
  if (!volume || !Number.isFinite(volume.one_hour)) return null;
  const five = Number.isFinite(volume.five_minute)
    ? `, ${compact(volume.five_minute)} in the last 5 minutes`
    : '';
  return `${compact(volume.one_hour)} traded in the last hour${five}`;
}

// The tooltip in words, on the figure and on the badge alike: the item, how
// long the market takes to absorb an hour's output at the player's rate, then
// what traded; or, with no verdict, the reason. `row` carries the route's
// fields: volume, volume_reason, volume_item, output_per_hour,
// sell_through_minutes, liquidity, liquidity_reason.
//
//   "Oak plank: ~50 min to sell 10k at this rate · 12k traded in the last hour"
//   "Eternal plank was not traded in the last hour: whatever you make of it
//    will take a long time to sell"
//
export function liquidityWords(row) {
  if (!row) return null;
  const name = row.volume_item?.name;
  const traded = volumeWords(row.volume);
  const verdict = row.liquidity;
  if (verdict === 'liquid' || verdict === 'slow' || verdict === 'thin') {
    if (Number.isFinite(row.sell_through_minutes) && Number.isFinite(row.output_per_hour)) {
      const duration = formatDuration(row.sell_through_minutes);
      const quantity = compact(row.output_per_hour);
      return [name ? `${name}: ${duration} to sell ${quantity} at this rate` : `${duration} to sell ${quantity} at this rate`, traded]
        .filter(Boolean)
        .join(' · ');
    }
    if (row.volume_reason === 'not traded in the last hour') {
      return name
        ? `${name} was not traded in the last hour: whatever you make of it will take a long time to sell`
        : 'Not traded in the last hour: whatever you make will take a long time to sell';
    }
    return traded;
  }
  // No verdict: the reason, in words, beside whatever traded.
  const reason = row.liquidity_reason || row.volume_reason;
  if (reason === 'no actions-per-hour rate') {
    return [traded, 'no actions-per-hour rate, so no sell-through time'].filter(Boolean).join(' · ');
  }
  if (reason === 'live trade feed unavailable') {
    return 'Live trade feed unavailable: no traded volume right now';
  }
  if (reason === 'output item not in the catalogue') {
    return 'Output item not in the catalogue: no traded volume';
  }
  return traded;
}
