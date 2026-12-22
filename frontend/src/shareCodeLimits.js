// Limits for an imported share code (shared/methodCodec.js).
//
// encodeMethod caps every field it writes: name 200, description 5000,
// skill 100, intensity 50, wiki_url 500. decodeMethod trusts whatever a link
// carries, so the import holds the same caps itself: an oversized fragment is
// refused before the codec decodes (and allocates) it, and a decoded field
// past its cap is refused instead of kept.

// The longest method encodeMethod can write is about 63 kB (every field at its
// cap, every list full); this leaves headroom while staying far below a
// hostile multi-megabyte fragment.
export const MAX_SHARE_CODE_LENGTH = 100000;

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
  return method;
}
