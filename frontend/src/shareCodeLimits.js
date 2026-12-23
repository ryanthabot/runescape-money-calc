// Limits for an imported share code (shared/methodCodec.js).
//
// encodeMethod caps every field it writes: name 200, description 5000,
// skill 100, intensity 50, wiki_url 500, base_xp a finite number rounded to
// 2 decimals, iterations_per_hour an integer clamped to 0..1 000 000.
// decodeMethod trusts whatever a link carries (it only coerces the numbers
// with Number()), so the import holds the same caps itself: an oversized
// fragment is refused before the codec decodes (and allocates) it, and a
// decoded field past its cap is refused instead of kept.

// The longest code encodeMethod can write: every capped string filled with
// three-byte UTF-8 characters is about 41 000 characters, 122 900 bytes (a
// 1-byte-per-character estimate said 63 kB), the JSON keys, ids, quantities
// and punctuation add 6 037 bytes (about 5.9 kB), and base64url turns every
// 3 bytes into 4 characters — about 171 900 characters in total (measured:
// 171 922). The id worst case is 21 digits, not the 16 of a safe integer:
// the codec puts no upper cap on an id (it only requires a positive integer),
// and JSON writes an integer below 1e21 in full (at 1e21 it switches to
// exponent form). The limit admits the app's own worst case with headroom
// while still refusing a hostile multi-megabyte fragment before decode.
export const MAX_SHARE_CODE_LENGTH = 200000;

export const SHARE_FIELD_CAPS = Object.freeze({
  description: 5000,
  skill: 100,
  intensity: 50,
  wiki_url: 500
});

const FIELD_LABELS = {
  description: 'description',
  skill: 'skill',
  intensity: 'intensity',
  wiki_url: 'wiki address'
};

// The numeric bounds encodeMethod writes. A hand-edited or legacy link can
// carry x: -1 or h: 1e12 past decode (the codec only coerces), and the save
// endpoint would answer it with a bare 422 — the import refuses them instead,
// with the same clear error shape as the string caps. base_xp's rounding
// check keeps a few ulps of slack so no float magnitude makes it refuse a
// value the encoder itself wrote.
const MAX_ITERATIONS_PER_HOUR = 1000000;

function isEncodableBaseXp(value) {
  if (!Number.isFinite(value) || value < 0) return false;
  const rounded = Math.round(value * 100) / 100;
  return Math.abs(value - rounded) <= Number.EPSILON * Math.max(1, Math.abs(value)) * 8;
}

function isEncodableRate(value) {
  return Number.isInteger(value) && value >= 0 && value <= MAX_ITERATIONS_PER_HOUR;
}

const NUMERIC_FIELD_CHECKS = Object.freeze([
  ['base_xp', isEncodableBaseXp, 'base XP'],
  ['iterations_per_hour', isEncodableRate, 'iterations-per-hour rate']
]);

export function checkShareCodeLength(input) {
  if (String(input ?? '').trim().length > MAX_SHARE_CODE_LENGTH) {
    throw new Error('Share code is too long');
  }
}

export function checkDecodedMethod(method) {
  for (const [field, cap] of Object.entries(SHARE_FIELD_CAPS)) {
    if (String(method?.[field] ?? '').length > cap) {
      throw new Error(`Share code has an invalid ${FIELD_LABELS[field]}`);
    }
  }
  for (const [field, isEncodable, label] of NUMERIC_FIELD_CHECKS) {
    if (!isEncodable(method?.[field])) {
      throw new Error(`Share code has an invalid ${label}`);
    }
  }
  return method;
}
