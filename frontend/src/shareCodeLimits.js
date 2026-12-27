// The share-code length contract between the encoder (shared/methodCodec.js)
// and this app's own import — held on both sides.
import MethodCodec from './methodCodec';

// encodeMethod caps every field it writes: name 200, description 5000,
// skill 100, intensity 50, wiki_url 500, base_xp a finite number rounded to
// 2 decimals, iterations_per_hour an integer clamped to 0..1 000 000.
// decodeMethod trusts whatever a link carries (it only coerces the numbers
// with Number()), so the import holds the same caps itself: an oversized
// fragment is refused before the codec decodes (and allocates) it, and a
// decoded field past its cap is refused instead of kept.

// The longest code encodeMethod can write from ordinary text: every capped
// string filled with three-byte UTF-8 characters is about 41 000 characters,
// 122 900 bytes, the JSON keys, ids, quantities and punctuation add 6 037
// bytes (about 5.9 kB), and base64url turns every 3 bytes into 4 characters —
// about 172 000 characters in total (one suite fixture measures 171 922; an
// earlier 1-byte-per-character estimate said about 63 000, which was a
// character count, not a byte size). The id worst case is 21 digits, not the
// 16 of a safe integer: the codec puts no upper cap on an id (it only
// requires a positive integer), and JSON writes an integer below 1e21 in
// full (at 1e21 it switches to exponent form). The limit admits the app's
// own worst case with headroom while still refusing a hostile multi-megabyte
// fragment before decode. Text that JSON.stringify escapes cannot grow a
// code past it: buildShareLink strips the characters that escape at more
// than 3 bytes per unit before encoding (below), so the strip leaves every
// unit at or under the three-byte budget this measurement assumes.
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

// ---- The encode side ----

// JSON.stringify escapes control characters and lone surrogates as \uXXXX —
// 6 characters, all one byte in UTF-8, against the 3 bytes the three-byte
// measurement above spends per unit. A capped field full of them writes a
// code roughly twice the worst case — far past MAX_SHARE_CODE_LENGTH — and
// the codec caps lengths, not contents (the encoder accepts them silently).
// The short-escape controls are not in the class: \b \t \n \f \r write 2
// characters, under the budget, so ordinary formatting survives sharing.
// The control characters are the point of the class: it names exactly the
// units JSON.stringify escapes at 6 characters.
// eslint-disable-next-line no-control-regex
const LONG_ESCAPE_CONTROLS = /[\u0000-\u0007\u000B\u000E-\u001F]/g;
// A lone surrogate is broken text (a truncated copy, a mangled read) and
// escapes at the same 6 characters. The lookarounds keep real astral
// characters — a paired surrogate travels untouched.
const LONE_SURROGATES = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function cleanShareText(value) {
  return String(value ?? '')
    .replace(LONE_SURROGATES, '')
    .replace(LONG_ESCAPE_CONTROLS, '');
}

// The payload walker accepts both spellings encodeMethod accepts: the
// friendly ones the pages' share payloads use (name, inputs with name) and
// the compact ones a decoded link carries when it is shared onward (n, i) —
// requirements included (r, its entries label ?? name like the codec's own
// sanitizeRequirements).
function cleanSharePayload(method) {
  if (!method || typeof method !== 'object') return method;
  const items = (list) =>
    (Array.isArray(list) ? list : []).map((entry) =>
      entry && typeof entry === 'object'
        ? { ...entry, n: cleanShareText(entry.n ?? entry.name) }
        : entry
    );
  const requirementSource = method.requirements ?? method.r;
  const requirements = (Array.isArray(requirementSource) ? requirementSource : []).map((entry) =>
    entry && typeof entry === 'object'
      ? { ...entry, label: cleanShareText(entry.label ?? entry.name) }
      : entry
  );
  return {
    ...method,
    name: cleanShareText(method.name ?? method.n),
    description: cleanShareText(method.description ?? method.d),
    skill: cleanShareText(method.skill ?? method.k),
    intensity: cleanShareText(method.intensity ?? method.t),
    wiki_url: cleanShareText(method.wiki_url ?? method.u),
    requirements,
    inputs: items(method.inputs ?? method.i),
    outputs: items(method.outputs ?? method.o)
  };
}

// The one share-link builder for the frontend's share actions (Methods' and
// My Methods' Share buttons, the import page's Share onward): the payload's
// text fields are stripped of escaped-length characters, the link is built,
// and the result is held to the same length the import enforces — so a share
// button can never show or copy a link the app's own import refuses with
// "Share code is too long". After the strip nothing within the caps can pass
// the limit (every remaining unit writes at most 3 bytes, the budget the
// measurement assumes), so this guard is a safety net, not a step methods
// hit: it fires only if the codec or these bounds ever change under it.
export function buildShareLink(method, origin) {
  const url = MethodCodec.buildShareUrl(cleanSharePayload(method), origin);
  try {
    // The import measures what the player pastes — the copied link, not just
    // the code inside it — so the guard measures the link too.
    checkShareCodeLength(url);
  } catch {
    throw new Error(
      'This method is too large to share as a link. Shorten the description or the item lists, then share again.'
    );
  }
  return url;
}
