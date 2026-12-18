// The arrangement each layout owns for the Settings layout options. These are
// computed values from styles/layouts/<layout>/settings.css only: no font,
// viewport or option-text read goes into them. The specs pin the viewport to
// the size below before comparing.
const SETTINGS_VIEWPORT = Object.freeze({ width: 1280, height: 720 });

const LAYOUT_ARRANGEMENTS = Object.freeze({
  cards: '309.328px 309.328px 309.344px',
  ledger: 'none',
  panels: '720px',
});

function normaliseTracks(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

module.exports = { SETTINGS_VIEWPORT, LAYOUT_ARRANGEMENTS, normaliseTracks };
