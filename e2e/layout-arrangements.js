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

// The arrangement the Yours pages own (Saved, Frequent, the Watchlist and
// Collections: styles/layouts/<layout>/yours.css), pinned at the viewport
// below: the gap between a page's regions on every one of them, and the
// summary strip of Saved and of the Collections list — its track list (one
// band of three tiles in Ledger; the base strip inside its frame in Panels),
// its own padding and border, and a tile's shadow. Computed from the
// arrangement files and the shell's own widths (the sidebar and the page
// gutter) only: no font or text read goes into them.
//
// A strip carries two classes, the shared `.stat-strip` and the page's own
// (`.saved-summary`, `.collections-summary`), and the shared Ledger strip sets
// its columns by a rule of the same weight as a page-scoped one: the Yours
// rule is scoped under the page so it wins whatever order the layout's
// arrangement stylesheets load in (yours-arrangements.spec.js forces each of
// them last in turn).
const YOURS_VIEWPORT = Object.freeze({ width: 1440, height: 900 });

const YOURS_ARRANGEMENTS = Object.freeze({
  ledger: {
    gap: '8px',
    summaryTracks: '381.328px 381.328px 381.344px',
    summaryPaddingTop: '0px',
    summaryBorderTopWidth: '0px',
    tileShadow: 'none'
  },
  panels: {
    gap: '20px',
    summaryTracks: '367.328px 367.328px 367.344px 0px 0px 0px',
    summaryPaddingTop: '16px',
    summaryBorderTopWidth: '1px',
    tileShadow: 'none'
  }
});

function normaliseTracks(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

module.exports = {
  SETTINGS_VIEWPORT,
  LAYOUT_ARRANGEMENTS,
  YOURS_VIEWPORT,
  YOURS_ARRANGEMENTS,
  normaliseTracks
};
