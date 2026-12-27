// The arrangement each layout owns for the Settings page, in computed values
// from styles/layouts/<layout>/settings.css and styles/Settings.css only: no
// font or option-text read goes into them (every track below follows the
// shell's own widths, the page's columns and its gaps). The specs pin the
// viewport to the sizes below before comparing.
//
// The layout choices (.settings-layout-options) at 1280x720: the exact track
// list is the arrangement the layout stylesheet owns — three tiles in Cards
// and Panels, one dense list in Ledger — so a broken arrangement is rejected
// even when its display keyword or track count is unchanged (issue #124).
const SETTINGS_VIEWPORT = Object.freeze({ width: 1280, height: 720 });

const LAYOUT_ARRANGEMENTS = Object.freeze({
  cards: '232.156px 232.172px 232.172px',
  ledger: 'none',
  panels: '232.156px 232.172px 232.172px'
});

// The rest of the page at 1440x900: the gap between the page's regions; the
// Prices strip (.settings-summary) — its track list (a row of three in Cards,
// one band of three two-line stats in Ledger, the three tiles stacked in a
// third of the width in Panels), its own padding and border (the strip draws
// no frame of its own: its Section is the plate) and a tile's shadow where
// the layout flattens it; and the layout choices there — their display, track
// list and own border, and the first card's tracks (a tile: the radio's
// column and its text; a Ledger row: its preview, the radio, its text), its
// padding, border and radius. The gold rule of the chosen Ledger row is
// matched by its shape, not its colour: the colour is the theme's.
//
// A strip carries two classes, the shared `.stat-strip` and the page's own
// (`.settings-summary`), and the shared Ledger strip sets its columns by a
// rule of the same weight as a page-scoped one: the Settings rule is scoped
// under the page so it wins whatever order the layout's arrangement
// stylesheets load in (settings.spec.js forces each of them last in turn).
const SETTINGS_PAGE_VIEWPORT = Object.freeze({ width: 1440, height: 900 });

const SETTINGS_ARRANGEMENTS = Object.freeze({
  cards: {
    gap: '16px',
    summaryTracks: '367.328px 367.328px 367.344px 0px 0px 0px',
    summaryPadding: '0px',
    summaryBorderTopWidth: '0px',
    optionsDisplay: 'grid',
    optionsTracks: '272.156px 272.172px 272.156px',
    optionsBorderTopWidth: '0px',
    cardTracks: '16px 222.156px',
    cardPaddingTop: '12px',
    cardBorderTopWidth: '1px',
    cardRadius: '12px'
  },
  ledger: {
    gap: '8px',
    summaryTracks: '370px 370px 370px',
    summaryPadding: '0px',
    summaryBorderTopWidth: '0px',
    tileShadow: 'none',
    tilePaddingTop: '8px',
    optionsDisplay: 'block',
    optionsTracks: 'none',
    optionsBorderTopWidth: '1px',
    cardTracks: '80px 16px 694.5px',
    cardPaddingTop: '8px',
    cardBorderTopWidth: '0px',
    cardRadius: '0px',
    selectedRule: / 3px 0px 0px 0px inset$/
  },
  panels: {
    gap: '20px',
    summaryTracks: '339.328px',
    summaryPadding: '0px',
    summaryBorderTopWidth: '0px',
    tileShadow: 'none',
    optionsDisplay: 'grid',
    optionsTracks: '272.156px 272.172px 272.156px',
    optionsBorderTopWidth: '0px',
    cardTracks: '16px 222.156px',
    cardPaddingTop: '12px',
    cardBorderTopWidth: '1px',
    cardRadius: '12px'
  }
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
  SETTINGS_PAGE_VIEWPORT,
  SETTINGS_ARRANGEMENTS,
  YOURS_VIEWPORT,
  YOURS_ARRANGEMENTS,
  normaliseTracks
};
