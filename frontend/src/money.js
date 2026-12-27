// The one money formatter for the app.
//
// Every page formats gp, quantities and percentages through these functions so
// the same number is never written two ways. The rules:
//
// - Anything that is not a finite number (null, undefined, NaN, ±Infinity, a
//   non-numeric string) is missing and shows one glyph: `—`. It is never shown
//   as 0 and never as `NaN`. A decimal digit string is not missing: it is the
//   exact-amount spelling `exactGp` reads (a whole-gp amount past what a number
//   holds exactly), shown grouped as text and never compacted. The formatters
//   still answer `MISSING` for every string; `exactGp` is the one reader of
//   that spelling.
// - Zero is a value: `0 gp`, not a dash.
// - gp is whole: a fractional gp amount rounds to the nearest gp, halves away
//   from zero (money is symmetric around zero; Math.round(-0.5) is -0).
// - Full form has thousands separators: `1,234,567 gp`.
// - Compact form uses `k`, `m`, `b` with at most three significant figures and
//   trailing zeros dropped (`2.5m gp`). The value is rounded to three
//   significant figures *before* the suffix is chosen, so it never reads
//   `1000k` or `1000m` or `1000b`; once the rounded value reaches 1e12 the
//   compact form falls back to the full form with thousands separators.
// - Numbers use the English convention (comma thousands, dot decimals) no
//   matter the OS locale: the game and the wiki are English, and a money figure
//   must not change shape between machines.

export const MISSING = '—';

// Compact suffixes, largest first: 1000 = k, 1e6 = m, 1e9 = b.
const COMPACT_UNITS = [
  { threshold: 1e9, suffix: 'b' },
  { threshold: 1e6, suffix: 'm' },
  { threshold: 1e3, suffix: 'k' },
];

const GP_SUFFIX_MULTIPLIERS = { k: 1e3, m: 1e6, b: 1e9 };

const GP_ERROR = 'Enter gp as a number, like 500, 500k or 2.5m';

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

// Round half away from zero and normalise -0 to 0.
function roundGp(value) {
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  return Object.is(rounded, -0) ? 0 : rounded;
}

// Exactly three significant figures, as a number.
function roundToThreeSignificant(value) {
  return value === 0 ? 0 : Number(value.toExponential(2));
}

function trimZeros(text) {
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

// A 3-significant-figure value without a trailing `.0`: 123, 12.3, 1.23,
// 0.0042.
function significantText(value) {
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  let decimals;
  if (abs >= 100) decimals = 0;
  else if (abs >= 10) decimals = 1;
  else if (abs >= 1) decimals = 2;
  else decimals = Math.min(2 - Math.floor(Math.log10(abs)), 10);
  return trimZeros(value.toFixed(decimals));
}

// Split a finite value into its compact digits and suffix. Returns null when the
// rounded value reaches 1e12, so the caller falls back to the full form.
function compactParts(value) {
  const rounded = roundToThreeSignificant(value);
  const abs = Math.abs(rounded);
  if (abs >= 1e12) return null;
  const unit = COMPACT_UNITS.find((candidate) => abs >= candidate.threshold);
  if (!unit) return { text: significantText(rounded), suffix: '' };
  return { text: significantText(rounded / unit.threshold), suffix: unit.suffix };
}

/**
 * Format gp: `1,234,567 gp`, or with `{ compact: true }` `1.23m gp`.
 * Missing values render `MISSING`.
 */
export function formatGp(value, { compact = false } = {}) {
  if (!isFiniteNumber(value)) return MISSING;
  const gp = roundGp(value);
  if (gp === 0) return '0 gp';
  if (!compact) return `${gp.toLocaleString('en-US')} gp`;
  const parts = compactParts(gp);
  if (!parts) return `${gp.toLocaleString('en-US')} gp`;
  const { text, suffix } = parts;
  return `${text}${suffix} gp`;
}

/**
 * Format gp with an explicit sign for gains and losses: `+1,234 gp`,
 * `-1,234 gp`. Zero carries no sign.
 */
export function formatGpSigned(value, { compact = false } = {}) {
  if (!isFiniteNumber(value)) return MISSING;
  const gp = roundGp(value);
  if (gp === 0) return '0 gp';
  return `${gp > 0 ? '+' : '-'}${formatGp(Math.abs(gp), { compact })}`;
}

// A whole gp amount past what a number holds exactly is carried as text - the
// server's quantity_times_price, a decimal digit string - and summed as a
// bigint. This is the one place that reads that spelling.
const DIGITS = /^\d+$/;

/** The exact whole-gp amount a decimal digit string carries, or null. */
export function exactGp(value) {
  return typeof value === 'string' && DIGITS.test(value) ? BigInt(value) : null;
}

/**
 * Format an exact whole-gp amount, as the bigint `exactGp` reads:
 * `999,999,998,000,000,001 gp`. Never compact: the compact form rounds, and an
 * exact amount is shown exactly. `signed` writes a gain's plus; zero carries
 * no sign.
 */
export function formatGpExact(value, { signed = false } = {}) {
  if (typeof value !== 'bigint') return MISSING;
  const text = `${value.toLocaleString('en-US')} gp`;
  return signed && value > 0n ? `+${text}` : text;
}

/**
 * Format a plain number (quantity, volume, XP): `1,234,567`, or with
 * `{ compact: true }` `1.23m`. Fractions survive in full form; compact keeps
 * three significant figures.
 */
export function formatNumber(value, { compact = false } = {}) {
  if (!isFiniteNumber(value)) return MISSING;
  if (compact) {
    const parts = compactParts(value);
    if (!parts) return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
    const { text, suffix } = parts;
    return `${text}${suffix}`;
  }
  return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

/** Format a percentage with one decimal: `+12.3%`, `-5.0%`, `0.0%`. */
export function formatPercent(value) {
  if (!isFiniteNumber(value)) return MISSING;
  const rounded = roundGp(value * 10) / 10;
  if (rounded === 0) return '0.0%';
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}%`;
}

/**
 * Parse a player-typed gp amount: `500`, `1,234,567`, `500k`, `2.5m`, `1b`,
 * `500k gp`, ` 1b `, `-500k`, `500 k` (spaces around the suffix are fine).
 *
 * Returns a whole number of gp — a fractional amount rounds to the nearest gp,
 * halves away from zero, because a gp amount is whole. Callers taking a rate
 * or an assumption rather than an amount of coins pass `{ decimals: true }`
 * and keep the fraction they typed (`19.5` stays `19.5`). Returns `null` for
 * empty text. Anything else throws an Error with a player-readable message;
 * it never returns NaN.
 */
export function parseGp(text, { decimals = false } = {}) {
  if (text === null || text === undefined) return null;
  const input = String(text).trim();
  if (input === '') return null;

  const match = /^(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([kmb])?\s*(?:gp)?$/i.exec(input);
  if (!match) throw new Error(GP_ERROR);

  const [, sign, whole, fraction = '', suffix = ''] = match;
  const base = Number(`${whole.replace(/,/g, '')}.${fraction || '0'}`);
  const multiplier = GP_SUFFIX_MULTIPLIERS[suffix.toLowerCase()] || 1;
  const parsed = (sign === '-' ? -base : base) * multiplier;
  const gp = decimals ? parsed : roundGp(parsed);

  // A gp amount must stay exactly representable; beyond that the number would
  // silently lose precision, which is worse than refusing it.
  if (!Number.isFinite(gp) || Math.abs(gp) > Number.MAX_SAFE_INTEGER) throw new Error(GP_ERROR);
  return gp;
}
