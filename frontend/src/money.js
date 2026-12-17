// The one place the app formats gp, quantities and percentages.
// Every formatter shares the same rules:
//   - anything that is not a finite number (null, undefined, NaN, ±Infinity)
//     renders as a single missing glyph, never as 0 or NaN;
//   - zero is a value and renders as "0 gp" / "0";
//   - fractions round to whole units (half away from zero) before formatting;
//   - the full form groups thousands ("1,234,567 gp");
//   - the compact form uses k/m/b with at most three significant figures.
export const MISSING = '—';

// GP unit thresholds for the compact form: 1,000 = k, 1,000,000 = m, 1,000,000,000 = b.
export const THOUSAND = 1e3;
export const MILLION = 1e6;
export const BILLION = 1e9;

const SUFFIXES = [
  [BILLION, 'b'],
  [MILLION, 'm'],
  [THOUSAND, 'k']
];

// Round to a whole unit, half away from zero so 0.5 and -0.5 behave the same,
// and never return negative zero.
function roundWhole(value) {
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  return Object.is(rounded, -0) ? 0 : rounded;
}

// Three significant figures, trailing zeros dropped. The value is already a
// whole number of units, so rounding can push it over 1,000 (999,500 -> "1000k"):
// when that happens promote to the next suffix instead.
function compact(value) {
  let unit = 1;
  let suffix = '';
  for (const [threshold, label] of SUFFIXES) {
    if (Math.abs(value) >= threshold) {
      unit = threshold;
      suffix = label;
      break;
    }
  }

  let scaled = Number((value / unit).toPrecision(3));
  const next = SUFFIXES[SUFFIXES.findIndex(([, label]) => label === suffix) - 1];
  if (Math.abs(scaled) >= THOUSAND && next) {
    [unit, suffix] = next;
    scaled = Number((value / unit).toPrecision(3));
  }
  return `${scaled}${suffix}`;
}

export function formatNumber(value, { compact: useCompact = false } = {}) {
  if (!Number.isFinite(value)) return MISSING;
  const rounded = roundWhole(value);
  return useCompact ? compact(rounded) : rounded.toLocaleString();
}

export function formatGp(value, { compact: useCompact = false } = {}) {
  const formatted = formatNumber(value, { compact: useCompact });
  return formatted === MISSING ? MISSING : `${formatted} gp`;
}

export function formatGpSigned(value, { compact: useCompact = false } = {}) {
  if (!Number.isFinite(value)) return MISSING;
  const rounded = roundWhole(value);
  if (rounded === 0) return formatGp(0, { compact: useCompact });
  const sign = rounded > 0 ? '+' : '-';
  return `${sign}${formatGp(Math.abs(rounded), { compact: useCompact })}`;
}

export function formatPercent(value) {
  if (!Number.isFinite(value)) return MISSING;
  const fixed = value.toFixed(1);
  // -0.04 rounds to "-0.0": show it as zero rather than as a negative nothing.
  const text = fixed === '-0.0' ? '0.0' : fixed;
  return `${value > 0 ? '+' : ''}${text}%`;
}

export class MoneyParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MoneyParseError';
  }
}

const MULTIPLIERS = { '': 1, k: THOUSAND, m: MILLION, b: BILLION };

// Parse a gp amount the way players type it: "500", "1,234,567", "500k",
// "2.5m", "1b", "500k gp", upper or lower case, with or without spaces, and an
// optional leading minus. All whitespace is ignored, so "500 k" reads as 500k.
// Returns null for empty text and throws MoneyParseError for anything else;
// it never returns NaN.
export function parseGp(text) {
  if (text === null || text === undefined) return null;
  const raw = String(text);
  const cleaned = raw.replace(/\s+/g, '').toLowerCase();
  if (cleaned === '') return null;

  const withoutGp = cleaned.endsWith('gp') ? cleaned.slice(0, -2) : cleaned;
  const suffixMatch = /[kmb]$/.exec(withoutGp);
  const suffix = suffixMatch ? suffixMatch[0] : '';
  const numberText = suffix ? withoutGp.slice(0, -1) : withoutGp;

  // Integer part: plain digits or correctly grouped thousands; optional fraction.
  const match = /^(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/.exec(numberText);
  if (!match) {
    throw new MoneyParseError(`"${raw.trim()}" is not a gp amount — try 500, 2.5m or 1b.`);
  }

  const [, sign, integerPart, fractionPart] = match;
  const digits = integerPart.replace(/,/g, '');
  const amount = Number(fractionPart ? `${digits}.${fractionPart}` : digits);
  const gp = roundWhole((sign === '-' ? -1 : 1) * amount * MULTIPLIERS[suffix]);
  if (!Number.isFinite(gp)) {
    throw new MoneyParseError(`"${raw.trim()}" is too large to be a gp amount.`);
  }
  return gp;
}
