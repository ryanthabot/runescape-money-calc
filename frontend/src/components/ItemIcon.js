import { useState } from 'react';

// Wiki sprite URL synthesized from an item name — mirrors the backend's
// getIconUrl(): https://runescape.wiki/w/Special:FilePath/<Item_name>.png
// Used where an API response only carries names (collection rows), and safe
// because ItemIcon falls back to the letter tile when the URL 404s.
export function itemIconUrl(name) {
  if (!name) return null;
  return `https://runescape.wiki/w/Special:FilePath/${name.replace(/ /g, '_')}.png`;
}

// Item sprite with graceful degradation. Wiki Special:FilePath icons are tiny
// pixel art and frequently 404/timeout — on error (or when no src exists) we
// swap in a gold-tinted letter tile so rows never show broken-image glyphs.
// The img gets `image-rendering: pixelated` (via .item-icon styles in
// index.css) so sprites stay crisp when upscaled.
//
// A failure is recorded against the src that failed. When the src prop moves
// on, that record no longer applies, so the new image is tried: the state is
// adjusted during render rather than reset from an effect.
function ItemIcon({ src, name = '', className = 'item-icon', alt = '' }) {
  const [outcome, setOutcome] = useState(() => ({ src, failed: false }));
  if (outcome.src !== src) {
    setOutcome({ src, failed: false });
  }

  if (!src || outcome.failed) {
    return (
      <span className={`${className} item-icon-fallback`} aria-hidden="true">
        {(name || '?').charAt(0).toUpperCase()}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      className={`${className} item-icon-img`}
      onError={() => setOutcome({ src, failed: true })}
    />
  );
}

export default ItemIcon;
