# Design direction: the pricecheck.gg look

The owner's instruction of 2026-12-19, in their words: *"The final look of the UI needs to
look somewhat like pricecheck.gg and I want a GLM 5.4 max model to make the decisions on it
and do the code."* This document is those decisions. It is written for the sessions that
build the rest: it says what the look is, why, and how each page gets there by composing
shared parts rather than by restyling.

The vision's bar and principles stand unchanged: clean, dense, calm, data-first; one design
system; colour only for meaning (profit green, loss red, RuneScape gold accent); light and
dark with equal polish; WCAG 2.1 AA; full keyboard use with a visible focus; SVG icons, never
emoji; one shared chart; designed loading, empty and error states; tabular numerals and one
money format; no page-specific styling. Where this document and `.codeden/vision.md`
disagree, the vision wins and this file gets the fix.

## 0. Status

**Done in the first slice** (the pull request that adds this file):

- `frontend/src/styles/tokens.css`: the whole token set of section 2, both themes.
- The shell: `frontend/src/components/Dashboard.js` and `styles/Dashboard.css` — the
  navigation grouped by question, Quick find, the footer, the page frame, a skip link.
- The base: `styles/index.css`, `styles/components.css`, `styles/App.css`,
  `styles/GlobalSearch.css`.
- The shared `DataTable` and the chart presentation: `styles/DataTable.css`,
  `styles/PriceChart.css`, and the swatch on each chart chip.
- The favicon (`frontend/public/favicon.svg`) on the new canvas.
- Tests that follow, `e2e/shell.spec.js`, and the docs that describe the app.

No page stylesheet was edited: every page moved through the tokens and the shared parts.

**Done in the second slice** (slices 1 and 2 of section 3; the decisions it took are in section 6):

- The shared figures: `components/Change.js`, `components/Money.js`,
  `components/DataStatus.js`, and the small shared parts they needed — `Note`, the
  stat strip, the pill, the toolbar (section 6.3).
- The data status: the read-only `GET /api/market/status`, the shell's provider
  (`MarketStatusProvider` in `DataStatus.js`), the chip in the footer above Settings,
  and the page chip in a page's header.
- The Screener (`/screener`) on the shared parts, in all three layouts, with
  `e2e/screener.spec.js` and the footer chip checked in `e2e/shell.spec.js`.
- The shell's own components and the Screener are clean under
  `react-hooks/set-state-in-effect` (8 sites; section 4.3).
- The tokens the first slice's review left open (section 6.1).

**Done in slices 7 and 10**: `/my-methods`, `/share` and `/calculators`, with the shared parts
they needed. Their decisions, and the parts they added to the design system for the slices
after them, are in section 6.

**Done in slices 3 and 4**: `/alch` and `/shops` on the shared parts, in all three layouts,
with `e2e/high-alch.spec.js`, `e2e/shop-deals.spec.js` and `HighAlch.test.js`; the lint rule
clean in both pages' files; `styles/MarketLegacy.css` deleted. Their decisions are in section
6.14.

**Done in slice 5**: `/search` — the item page and the market home — on the shared parts, in all
three layouts, with `e2e/item-page.spec.js`, `ItemPage.test.js`, `MarketHome.test.js` and
`OfferHint.test.js`; the lint rule closed in `Search.js`, `LivePricesPanel.js` and
`ItemSourcesPanel.js`. Their decisions are in section 6.15.

**Done in slice 6**: `/methods` and `/guides` on the shared parts, in all three layouts, with
`e2e/methods-guides.spec.js`, `MethodsPage.test.js`, `GuidesPage.test.js` and the after-tax
figures of #461 in `MethodsUnknownPrices.test.js`; the lint rule closed in `Methods.js` (3
sites) and `Guides.js` (2); the page's own clipboard helper retired for `clipboard.js`. Their
decisions are in section 6.16.

**Done in slice 6b**: `/screener`'s movers, anomalies and signals — the summary's three lists
the page did not show, as a band of ranked-row panels, every row's signals as badges, and a
Signal filter in the toolbar — with `e2e/screener-signals.spec.js`, `ScreenerMarket.test.js`
and the screener route's additive `signal_labels`; the files the slice touched stay clean
under the lint rule. Its decisions are in section 6.18.

**Done in slice 13**: `/trades`, the trade log — a page the plan gained with issue #236,
built on master ahead of the stack of slices 5 to 12 from the parts that exist there — in all
three layouts, with `Trades.test.js` and `e2e/trades-page.spec.js`; its one file is clean under
the lint rule. Its decisions are in section 6.17.

**Done in slice 8**: the player's own pages — `/saved`, `/frequent` and the new `/watchlist`
(issue #459) — on the shared parts, in all three layouts, with `SavedItems.test.js`,
`FrequentItems.test.js`, `Watchlist.test.js`, `e2e/watchlist.spec.js`, the Saved specs
following their page onto the shared table, and `e2e/yours-arrangements.spec.js` pinning the
pages' Ledger and Panels arrangement; the lint rule closed in `SavedItems.js` (1 site)
and `FrequentItems.js` (1 site). Their decisions are in section 6.19.

**Done in slice 9**: the Collections pages (`/collections` and `/collections/:id`) on the
shared parts, in all three layouts, with `CollectionsPage.test.js`, `CollectionDetail.test.js`,
`e2e/collections.spec.js`, the Yours arrangement pins extended to the two pages, and the
collections list route's additive `items`; the lint rule closed in `Collections.js` (1 site)
and `CollectionDetail.js` (2 sites). Their decisions are in section 6.20.

**Done in slice 11**: the Settings page (`/settings`) on the shared parts, in all three
layouts, with the shared `ChoiceCard` it needed, `Settings.test.js` (a component suite in
each layout's arrangement), `ChoiceCard.test.js`, `e2e/settings.spec.js` following the page
and pinning its arrangement in every layout, and the storage route's additive
`GET /api/storage` (the data folder); the lint rule clean in the page and in the parts it
added. Their decisions are in section 6.21.

**Done in slice 12**: the lint gate (pull request #105 is the one it supersedes) —
`react-hooks/set-state-in-effect` on at `error` for all of `frontend/src`, where switching it on
found no site left, and `npm run lint` failing on any warning (`--max-warnings=0`) in every area
it lints, with `backend/test/lint-gate.test.js` pinning the rule, the budget, the two workflows'
Lint step and that no disable comment silences the rule. No component changed. Nothing of
section 3 is left.

**Done in the offer reader slice**: the Trades page's offer reader (issue #1355) — one press
from the header to one logged trade, on the shared parts, with the browser-image seam the
component tests mock and the e2e drives for real. Its decisions are in section 6.25.

**Left for the owner or for later** (section 5): bundled fonts, the desktop icon, the two
remaining non-text-contrast gaps, and anything a slice discovers.

## 1. What "somewhat like pricecheck.gg" means here

### 1.1 What was studied

`pricecheck.gg` was read, never copied from: its home page, help and FAQ (structure and
language), the HTML shell of its market and portfolio pages (its navigation), and the one
stylesheet it serves (palette, faces, radii, motion). Cloudflare's challenge blocked a
rendered view of its item pages, so their layout is known from its own help page: a chart
from a week to everything on record, the low, high and volume of the chosen range under it,
and below that the facts people look up most (buy limit, high and low alchemy, members,
release date). Its vocabulary — price, buy, sell, spread, last trade, change over 24 hours and
7 days, volume — is already this app's (`LivePricesPanel` says the same things with the same
words), which is the strongest sign the direction fits.

### 1.2 Taken from it

| # | Quality | Why |
|---|---------|-----|
| 1 | A warm, near-black surface ladder, each step one shade lighter and told apart by a hairline, never by a tint of colour | Data-first: nothing on the surface competes with the figures. |
| 2 | A sans voice with a strong hierarchy: 22px semibold page titles, 14px reading, 13px tables, 11px tracked uppercase labels | Density with hierarchy; a stranger reads the page top-down without a legend. |
| 3 | Every figure in a mono face with tabular numerals | Columns of prices line up and scan like a ledger. |
| 4 | Density: 35px table rows (28px in Ledger), 32px controls, 16px panel padding | More rows per screen is the point of a desktop tool. |
| 5 | Green and red only for change, profit and loss, always with the sign and the percent | A colour must answer a question ("did it go up?") on its own. |
| 6 | Gold used sparingly and precisely: the brand mark, the selected item, the primary action, the emphasis figure | Scarcity keeps gold meaning "this one". |
| 7 | The chart: one loud gold line with a wash under it, volume as a quiet haze in its own band, hairline grid, mono axis labels, pill chips for the overlays | One chart reading everywhere, on every page. |
| 8 | Navigation grouped by what the player came for (there: partyhats, dyes, each boss), then the tools | A player arrives with a question, not with a page name. |
| 9 | Soft geometry and quick motion: 12px panels, 8px controls, pill chips; 120–280ms; a card lifts two pixels, a button presses two percent smaller | Polish that never delays the answer. |

### 1.3 Deliberately different

| Difference | Why |
|------------|-----|
| Three layouts (Cards, Ledger, Panels) express the same language | The owner's decision of 2026-12-17. One of them (Ledger) is the closest to the reference's density; the others keep its surfaces, type and colour. |
| A light theme with equal polish | A desktop app is used in daylight; the reference is dark only. The light theme is the same ladder in warm paper. |
| System fonts only (Segoe UI, Cascadia Mono) | The app is local-first and offline-capable and holds a 250 kB gzipped budget; a downloaded face would cost bytes, a licence line and a flash of the wrong face. The hierarchy carries the look, not the typeface. |
| Links stay blue | On these surfaces gold marks a figure and a selection; "go somewhere" needs a colour of its own, and blue is the convention every player already knows. |
| No ticker, no rotating gold borders, no pulsing glow | Motion only answers an action; ambience is noise in a tool that is watched for minutes. |
| Personal tools are local lists (Saved, Frequent, Collections, My Methods), not accounts, a Discord bot, an exchange or a forum | Local-first and private (vision); nothing leaves the machine. |
| Wiki links and the "Data from the RuneScape Wiki" line on every detail | Wiki everywhere (vision, Goal 3). |

## 2. The design system

### 2.1 Tokens (`frontend/src/styles/tokens.css`)

Every colour, size, radius, shadow and duration lives in that one file; no other stylesheet
defines a colour (`designTokens.test.js`), and every text token reaches 4.5:1 on every
surface (`contrast.test.js`).

**Surfaces** — a five-step ladder. In dark each step up is lighter; in light each step up is
whiter.

| Token | Role | Dark | Light |
|-------|------|------|-------|
| `--bg-canvas` | The window; the navigation sits on it | `#0f0d0b` | `#e8e4dc` |
| `--bg-page` | The work area behind the cards | `#151210` | `#f4f2ed` |
| `--bg-primary` | A card, a table frame, a text control | `#1b1815` | `#fcfbf9` |
| `--bg-secondary` | A tinted or raised plate: hero cards, dialogs' tinted rows, list rows | `#24201b` | `#f3f0ea` |
| `--bg-tertiary` | A hover, a neutral chip, a skeleton, a well | `#2e2822` | `#e9e5dc` |
| `--bg-elevated` | What floats above the page: the palette, a popover, a dialog | `#2a251f` | `#ffffff` |

**Ink**: `--text-primary`, `--text-secondary`, `--text-muted` (labels, hints, the third line).

**Lines**: `--border-color` (the hairline between surfaces), `--border-strong` (a firm line on
a control that is also named by its label: a ghost button, a table's header rule), and
`--border-control` (the line that on its own outlines a text control or a checkbox: 3:1 or
better on every surface, WCAG 1.4.11).

**Gold** (the brand): `--gold` and `--gold-hover` (fills; always with `--on-gold` ink),
`--gold-text` (gold as writing, deepened on paper so it stays AA), `--gold-soft` (the
selection wash, 12%), `--gold-border` (a line in gold, about 40%), `--gold-sheen` (the
two-tone gold of a wealth total; a material, never animated).

**Blue** (interactive): `--accent-color`, `--accent-hover`, `--accent-soft` — links, and the
informational callouts pages already draw with it — and `--accent-text`, the accent tuned
for writing on a soft chip (added on master by #253, used by My Methods; it reaches 4.5:1 on
every surface and is under the contrast test with the others).

**Meaning**: `--success-color` / `--trend-positive` (one green), `--error-color` /
`--trend-negative` (one red), `--warning-color`, `--trend-neutral`. A change and a profit are
the same green on purpose. Each has a soft surface to be read on (`--*-soft`,
`--trend-positive-soft`, `--trend-negative-soft`) for chips and plates.

**Chart**: `--chart-price` (the strong gold), `--chart-volume` / `-active` (a cool haze),
`--chart-ma30` (blue), `--chart-ma90` (purple), `--chart-ma200` (teal), `--chart-median`
(warm grey). Overlays are told apart by dash first (30 solid, 90 long dash, 200 dotted, the
median a dashed reference) so the colours never carry the meaning alone.

**Type**: `--font-body` and `--font-display` are the system UI sans (`Segoe UI Variable Text`
and `Display`, then `Segoe UI`); `--font-mono` is `Cascadia Mono`, then Consolas. Scale:
xs 11/1.35, sm 13/1.45, base 14/1.5, md 16/1.4, lg 20/1.3, xl 24/1.25, 2xl 32/1.15. Weights
400/500/600/700; `--tracking-tight` (−0.01em, headings) and `--tracking-label` (0.06em, the
uppercase label).

**Spacing**: the 4px scale (`--space-1` to `--space-12`), unchanged.

**Shape**: `--radius-card` 12px (panels, cards, table frames, empty plates), `--radius-chip`
8px (controls, inputs, the brand tile), `--radius-pill` (badges, chips, legend entries),
`--radius-pop` 14px (dialogs, the palette).

**Elevation**: three flat levels — `--shadow-card`, `--shadow-raised`, `--shadow-pop` — plus
`--shadow-sticky`, `--shadow-drawer` and `--shadow-gold` (under a hovered primary button and
the brand mark). No bevels: `--edge-highlight`, `--glow-gold` and `--glow-ambient` are retired
tokens kept at zero so an older page style still computes to nothing.

**Motion**: `--motion-fast` 120ms, `--motion-med` 200ms, `--motion-slow` 280ms, one curve
(`--ease-out-soft`). Transform and opacity only; a route rises 4px once; a card lifts 2px; a
button presses to 98%. `prefers-reduced-motion` collapses all of it.

**Shell**: `--sidebar-width` 232px; `--page-gutter-x` 24px; `--page-gutter-y` 20px.
(232 + 48 stays under the old 240 + 72, so a page's own max-width, and the layout
arrangements pinned in `e2e/layout-arrangements.js`, are unchanged.)

### 2.2 The shell

**Navigation** (`Dashboard.js`): a fixed left column on the canvas, one hairline from the work
area, four parts top to bottom:

1. The wordmark: a 28px gold tile with the coin glyph, "RS Calc" in the sans with a gold
   "Calc", and "RuneScape money tools" as a tracked label. The only glow in the shell.
2. Quick find: a field-shaped button (icon, "Quick find", the `Ctrl K` chip) that opens the
   palette. Its accessible name is its visible text — an `aria-label` that left out the
   visible "Ctrl K" failed axe on every page before this slice.
3. Groups, each a tracked label and 34px items with an 18px icon: **Market** (Search,
   Screener, High Alch, Shop Deals), **Money making** (Methods, Guides, Calculators, My
   Methods), **Yours** (Saved, Watchlist, Frequent, Collections). They are the vision's three questions
   in order: what is it worth, how do I make money, how am I doing. In development builds a
   fourth group, Dev, holds the mockups and the component showcase.
4. The footer: Settings, then the theme toggle, both shaped as navigation items.

States: hover lifts the item to the secondary surface with a short gold rule on its leading
edge; the current item is gold ink on the gold wash with an 18px rule. Exactly one item in the
whole shell is active, the footer's included. Below 1025px the column becomes a drawer behind
a top bar: closed, it is inert (no tab stop, out of the accessibility tree); open, it takes
the focus and keeps Tab and Shift+Tab inside it, yielding both keys to a modal dialog or the
Quick find palette open above it — the topmost surface closes on Escape, never the drawer
behind it — and hands the focus back to the toggle when it closes, except when a nav link
closed it: that was a navigation, so the focus follows into the page (#1172).

**Skip link**: the first tab stop, out of sight until focused, handing focus to
`#main-content`, which then carries the global gold ring like any focused element.

**Page frame** (every page renders into it): a 22px semibold title with no rule under it; the
"Data from the RuneScape Wiki" line directly under it as the page's source (11px, muted);
then the page. A page with actions wraps its title in `.page-header` (title left, actions
right, one row).

**Page header pattern for page slices**: title, an optional one-line subtitle (13px,
secondary) that says what the page answers, and on the right the page's actions as `.ds-btn`
(one primary at most). Under the title, the page's data-status chip ("Status of data" above).
As built in the second slice the heading is one block, `.page-heading` (`Dashboard.css`), read
top to bottom: the title, the attribution line directly under it, the subtitle, the page's
chip; the actions, when a page has them, sit in `.page-actions` at the right of the same row.

**Search**: Quick find in the shell (above) opens the palette (`GlobalSearch`), a field on the
elevated surface with grouped results (Items, Methods, Guides) and a footer of key chips.

**Status of data** (built in the second slice): a quiet chip that says how old the prices
are — "Live · updated 12:04" or "Stale · 3 days" — with a neutral dot that turns amber
past 48 hours. It reads the read-only `GET /api/market/status` (last snapshot, last
live-price fetch, the catalogue's last fetch, whether the last refresh failed); a read
never starts a refresh (vision: reads stay read-only), pinned by the route's tests. It goes
in the shell's footer above Settings, so every page carries it, and a page whose figures
are older than the global status shows its own chip in its header. What the chip ages,
its wording and its states are decided in section 6.2.

### 2.3 The language of surfaces

**Tables** (`DataTable`): a bordered, rounded frame on the primary surface; a sticky header on
the page's own glass (11px, uppercase, tracked, muted; 600 weight when sorted); rows 35px
(28px in Ledger); figures right-aligned in the mono face at 0.92em; the sorted column carries
a 2px gold rule in the header and a 5–7% gold wash down the body. Hover: a 2px gold rule on the
row's leading edge and a 6% wash; the open row: a 3px rule and 12%. Item names are links that
keep the row's ink with a dotted underline. A sort state is a row of gold pills (name, arrow,
rank when several columns sort); the Table | Cards switch is a two-segment control. A long
list is windowed: the table mounts only the rows around its scroll viewport (the cards only the
grid rows around theirs) and spacer rows or the grid's own padding reserve the rest, so a full
Screener scroll stays a few dozen rows of DOM. The sort, the selection and the keyboard path
are unchanged, a short list renders whole, and the table's `aria-rowcount`/`aria-rowindex` say
where a mounted row sits in the whole list.

**Change and profit** (the reference's signature; the shared `Change` is
`components/Change.js`, built in the second slice): always a sign and a percent —
`+12.27 (+1.2%)` — in the mono face, green or red, or the neutral grey with `0.0%` when
flat; a chip form puts the same text on the soft tint of its colour
(`--trend-positive-soft`, `--trend-negative-soft`). Never an arrow without the number, never
a colour without the sign. Flat means what the figure says: a part that rounds to zero is
written without a sign and never coloured (section 6.3).

**Money** (the shared `Money` is `components/Money.js`, built in the second slice): the mono
face, tabular, `money.js`'s format (`1,042,371 gp` in a ledger column, `13.9m` where a column
is narrow, the unit once in the column header otherwise). A total the player owns (a
collection, a portfolio) may take the gold sheen; a price never does. An unknown price is an
em dash in the muted ink.

**Cards and panels** (`Card`, `Panel`): the primary surface, a hairline, the level-1 shadow,
12px corners, 16px padding; a hero card takes the secondary surface and the level-2 shadow. A
clickable card lifts 2px and lights its edge to `--gold-border`. A panel's head is one row:
title (14px/600), optional count or status chip, actions at `size="sm"`.

**Badges**: pills, 11px/600, a hairline of the same hue; neutral, success, warning, error and
gold variants, each on its soft surface.

**Charts** (`PriceChart`): one gold 2px line with a wash under it, volume as a haze in a band
below, hairline grid, mono axis labels at 11px, a crosshair with a date tag, and a readout
legend of pills (label, swatch, mono value) that follows the pointer or the arrow keys. The
overlay chips are pills too, each carrying a 14px dash of its line's colour, so the key to the
chart is on the chart. A pressed chip is the app's selected state: gold ink on the gold wash.
A chart never draws its own frame: it sits on whatever panel holds it.

**Forms** (`Field`, `TextInput`, `Select`, `Checkbox`, `MoneyInput`): a label over the control
(11px, uppercase, tracked), a hint under it, the error taking the hint's line; controls 32px
(28px with `ds-sm`), the chip radius, the primary surface inside `--border-control`; focus is
a gold border with a 2px gold halo outside the box; invalid is red. Prices accept `500k`,
`2.5m`, `1b`.

**Buttons** (`.ds-btn`): one family. The default is an outline (primary surface, firm line);
hover turns the line and the ink gold. Primary is the flat gold plate with dark ink, a soft
gold shadow under the pointer. Danger is solid red. Small is 28px. A page gets one primary
button per view.

**Dialogs and drawers**: a dialog is the elevated surface, 14px corners, the pop shadow, a
head (icon tile, title, close), a scrolling body and a right-aligned action row; a question is
narrow and centred with its actions centred (`ConfirmModal`). A drawer (the screener's, the
high-alch's) slides from the right on the elevated surface with `--shadow-drawer`, and keeps
the page behind it still.

**States**: loading is the shape of what it replaces — a table skeleton with a head row and
numeric bars ending where the figures will, card skeletons, list skeletons — swept by one slow
gold-tinted shimmer. Empty is a dashed plate with one icon tile, a title, a hint that teaches
the next action, and the action itself when there is one. Error is the red plate: tint, left
rule, the ink's message, and Retry as an ordinary outline button (red buttons destroy).

**Icons**: the hand-rolled SVG set, 16–18px in the shell and controls, `currentColor`.

**Wiki links**: inline links with the external glyph; every detail view's "View on wiki ↗" is
an outline button; wiki-derived content shows the attribution line.

### 2.4 The three layouts

Layouts arrange; they never change tokens, wording or behaviour.

- **Cards** (default): the reference's dashboard read. A page's summary is a hero card or a
  row of `Stat`s, its list a grid of cards (`DataTable` in its cards arrangement: title, the
  emphasis figure with its label, the rest as a receipt), padding 16px, gaps 12–16px.
- **Ledger**: the reference's density and the closest to it. Every list is the table
  arrangement with 28px rows, panels sit edge to edge with 8px gaps and no shadow between
  them, stats become a one-line strip. A layout file may set `--control-h`, `--space-*` within
  its own region and `--data-table-cell-y`, nothing else.
- **Panels**: the reference's overview pages. A 12-column grid of panels, 16–24px gaps, a wide
  panel (`panel--wide`) for the list, narrow ones for indexes, movers and deals; the same
  table inside, at the default density.

Each layout lives in `frontend/src/styles/layouts/<layout>/`, scoped to
`html[data-layout='<layout>']`, loaded on demand except the default.

## 3. The page plan

Every page, by family, with the slice that brings it to the direction. Slices are in build
order after the first slice; each is one pull request that leaves its files clean under
`react-hooks/set-state-in-effect` (section 4.3), attaches light and dark screenshots of its
screens in all three layouts, and updates this file's status line.

### Slice 1 — The shared figures: `Change`, `Money`, `DataStatus` (no page) — done

Done in the second slice. Components only: `Change` (sign + percent chip, section 2.3),
`Money` (the mono figure with `money.js`'s formats), `DataStatus` (the age chip) with the
backend's read-only `GET /api/market/status`, shown once in the shell's footer. Also made
the shell's own components clean under the lint rule: `GlobalSearch.js` (3 sites),
`ItemIcon.js` (1), `MarketIndexes.js` (1), `PriceChart.js` (1).

### Family: market tables

| Page | Slice | What it does |
|------|-------|--------------|
| `/screener` | 2 — done | Market indexes become a strip of `Stat`s with `Change`; Most traded and Potential deals become panels of pills; the filters toolbar uses `FormControls` at `ds-sm`; the results table is the shared `DataTable` (item, price, volume, 7d/30d deviation as `Change`); the drawer keeps the chart. `Screener.js` (2 sites). Built in the second slice; how it is composed and arranged is in sections 6.4 and 6.5. **6b — done**: the summary's movers and anomalies as a band of ranked-row panels, the age chip in every list's head, every row's signals as badges, and a Signal filter of press-chips in the toolbar (section 6.18). **6.24 — done**: the summary's `most_traded` as a fourth panel after the band, the whole served list of ranked rows in columns inside a scroll frame (section 6.24). |
| `/alch` | 3 — done | The rune strip is a strip of `Stat`s (the two rune prices, and the fire-rune count as a stepper); the table is the shared `DataTable`; profit and profit % as `Money` and `Change`; the drawer's chart. `HighAlch.js` (2 sites, closed). Built in the second round; how it is composed and arranged is in section 6.14. |
| `/shops` | 4 — done | The page header (`PageHeader`) with its subtitle and count, the harvest status as a chip in the header, the toolbar on `FormControls`, profit columns as `Money` / `Change`. `ShopDeals.js` (1 site, closed). Built in the second round; section 6.14. |

### Family: item detail

| Page | Slice | What it does |
|------|-------|--------------|
| `/search?item=<id>` (and the Search list) | 5 — done | The item page the reference has: an item header (sprite, name, members badge, "View on wiki ↗"), a hero row of two cards — Instant buy and Instant sell, each a `Money` figure with its trade age — then the margin after tax and a what-to-offer hint; the price chart with range chips; the facts grid (guide price, high alch, low alch, buy limit, members); "Where it comes from"; the quantity calculator on `MoneyInput`. The Search list becomes the market home with curated price tables (rares, dyes, per-boss drops, per-collection tables: vision, Goal 5). The results are the shared picker, a row opens the item's own page, and the price tables are chips and one select over the shared `DataTable`. `Search.js` (sites closed), `LivePricesPanel.js` (closed), `ItemSourcesPanel.js` (closed). Built in the second round; section 6.15. |

### Family: methods and guides

| Page | Slice | What it does |
|------|-------|--------------|
| `/methods`, `/guides` | 6 — done | The list is the shared `DataTable`: on Methods the method (its wiki link and skill badge), a source badge, profit per hour after tax beside the before-tax figure and the wiki's stated one (the #461 figures, each with its kind), sorted by one key as the route sorts; on Guides the stated profit as the wiki's claim, with the order as one select because the route takes no direction. The compare panel is a `Section` whose open tabs are `Tabs` (one Close button in its head), pinned over the foot of the page while any is open; the detail's header carries the wiki link; on Guides the address names the open guide, read in a pane beside the list and edited in the shared dialog. Harvest and sync status as a chip in each header. `Methods.js` (3 sites, closed), `Guides.js` (2, closed). Built in the second round; section 6.16. |
| `/my-methods`, `/share` | 7 | The editor is a dialog of `Field`s on `FormControls` with the item picker as a `DataTable`; the share box is a field with a Copy action; the import page is the same form read-only with one primary action. `MyMethods.js` (1), `ShareImport.js` (1). **Done** (section 6.11). |

### Family: personal tools

| Page | Slice | What it does |
|------|-------|--------------|
| `/saved` | 8 | Saved Items on the shared parts: the page header, a strip of three `Stat`s (the items the filter shows, how many are priced, the guide price total), the group filter as press-chips with their counts, and the shared `DataTable` with a cards arrangement on the default layout — the guide price with its kind and the line total as `Money` (in full, the unit in the header), an unknown price as the em dash — with Edit (quantity and group, in place), Delete and Export items. **Done** (section 6.18). |
| `/frequent` | 8 | The same shape: pinned items first with the gold `Pinned` badge, "last viewed" in the shared clock, the searches count, the guide price with its kind; Pin / Unpin and Remove on each row, Clear unpinned behind `ConfirmModal`. **Done** (section 6.18). |
| `/watchlist` | 8 | New (issue #459): the player's tracked items in their order over `GET /api/watchlist` — Add item through the shared `ItemPicker` in the shared dialog, Move up / Move down on each row, the note edited in place, Remove behind `ConfirmModal`, every price with its kind and age — the name opening the item's page and the glyph beside it the wiki page. **Done** (section 6.18). |
| `/alerts` | 14 — done | New (issue #1314): the price alerts the player has armed over `GET /api/price_alerts` — one row each, the rule in words with its threshold, the state as a badge, the base price, and for a fired alert the price it crossed at and when; a state filter as press-chips, Re-arm and Delete on each row, and the shared Set-an-alert dialog that arms one from the page or prefilled from the item page's own header action. **Done** (section 6.23). |
| `/collections`, `/collections/:id` | 9 | The list of collections as cards (name, item count, total value in the gold sheen); the detail page as a ledger with the total in a hero card and reorder handles that are keyboard-operable. `Collections.js` (1), `CollectionDetail.js` (2). **Done** (section 6.20). |
| `/trades` | 13 — done | The trade log: the page header with the count, **Export CSV** and **Add trade**; a strip of two `Stat`s (Bought, Sold — unsigned, uncoloured: cash moved is not profit); the filters the API has (an item through the shared picker, a From/To of days) as the shared toolbar in a `Section`; the shared `DataTable` in the log's own order (newest first, `sortable={false}`), in chunks of 200, a row with an unreadable date flagged; the add and edit dialog on `FormControls` with the `ItemPicker` and a live total; delete behind `ConfirmModal`. `Trades.js` (0 sites). **Done** (section 6.17). **Offer reader — done**: the header's **Read an offer** opens the dialog that turns a screenshot of one offer slot into one confirmed trade (section 6.25). |

### Family: calculators

| Page | Slice | What it does |
|------|-------|--------------|
| `/calculators` | 10 | Each machine is a `Panel` with a form on `FormControls` at the left and a result strip of `Stat`s at the right; assumptions are labelled with their kind (wiki-stated, user-entered); the per-item table is the shared `DataTable`. `Calculators.js` (1). **Done** (section 6.12). |

### Family: settings

| Page | Slice | What it does |
|------|-------|--------------|
| `/settings` | 11 — done | The shared page header with the app's own status chip; four regions as `Section`s: Appearance (the theme as two press-chips, the layout as three shared `ChoiceCard`s, each with a preview drawn from the tokens), Prices (a strip of three `Stat`s, one per kind of price, each aged by the shared chip), Your data (the data folder from `GET /api/storage` as a read-only field with a Copy action, the backup note) and Sources (the three providers, with the wiki attribution line where the wiki is named). No refresh and no interval: the backend exposes neither (section 6.21). Built in the second round; section 6.21. |

### Slice 12 — The lint gate — done

`react-hooks/set-state-in-effect` is on at `error` for all of `frontend/src` in `eslint.config.js`,
and `npm run lint` runs with `--max-warnings=0`, so any warning in `backend/src`, `backend/test`,
`frontend/src`, `shared`, `scripts`, `e2e` or `playwright.config.js` fails lint; CI and the
release workflow both run that script, and `backend/test/lint-gate.test.js` pins each of these.
The pull request changes no component: counted with the rule at `error` on the tree that holds
slices 1 to 11, no site remained (section 4.3), and the linted areas held no warning. It
supersedes #105, which reworked 25 sites across 16 files in one change.

### Slice 13 — The Trades page — done

`/trades` (issue #236) was not in the plan above: the backend's trade log was served and no
screen used it. The page was built on master, independently of the stack of slices 5 to 12,
from the parts that exist there, and joins the personal-tools family. Section 6.17 holds its
decisions.

## 4. Rules for later sessions

### 4.1 What a page may and may not do

A page may:

- compose `Dashboard`'s frame, `Card`, `Panel`, `Stat`, `Badge`, `Tabs`, `DataTable`,
  `PriceChart`, `FormControls`, `Modal` / `ConfirmModal`, `EmptyState`, `ErrorState`,
  `SkeletonList`, and the figures of slice 1 (`Money`, `Change`, `DataStatus`);
- set `--data-table-max-height` on its own root, and nothing else that another file reads;
- keep a stylesheet for its own layout (grid, columns, the order of its panels) built from
  `--space-*`, `--font-size-*`, `--line-height-*`, `--radius-*` and the tokens of section 2.1;
- arrange per layout in `styles/layouts/<layout>/<page>.css`, every rule scoped under the
  page's own root class when it touches an element a shared arrangement also styles (a stat
  strip, a card, a panel): a layout's arrangement files are fetched on first use and land in
  the document in no fixed order, so a rule at a shared rule's own weight is won by whichever
  file loaded last. `e2e/yours-arrangements.spec.js` forces each of a layout's files last in
  turn and holds the Yours pages' arrangement through it (section 6.18).

A page may not:

- define a colour (a hex, an `rgb()`, a named colour), in its stylesheet or inline in its JSX;
  a new colour is a new token in `tokens.css`, with its contrast test extended;
- set a font family, a font size in pixels, a radius, a shadow or a duration of its own: the
  tokens are the whole vocabulary;
- draw a table, a chart, a chip, a badge, a button or a field of its own when a shared part
  renders it — adopt the shared part, and extend the shared part when it falls short;
- add a second gold, a second green or a decorative colour; recolour a surface per page;
- animate anything that is not a response to the player (the ticker rule);
- put an emoji or a bitmap icon in place of an SVG from `icons.js`;
- hide the focus ring: no `outline: none` anywhere except the design system's own
  form-control rule, which replaces it with a ring in the same rule (`focusRingGuard.test.js`
  fails any other, in a `:focus` rule or out of one);
- show a price without its kind and age, or a number without its unit where the column header
  does not carry it;
- change wording or behaviour between layouts.

### 4.2 How a new page is composed

1. Say the question it answers; it decides the navigation group (section 2.2). A new
   `NavLink` joins one group in `Dashboard.js`, with an icon from the set, and
   `Dashboard.test.js`'s `NAV_GROUPS` learns it.
2. Build the header: `.page-header` with the `.page-title`, the one-line subtitle, the actions
   (one primary at most), and `WikiAttribution` when anything on the page is wiki-derived.
3. Build the body from the shared parts: summary first (`Stat`s or a hero `Card`), then the
   list (`DataTable` with a `Change` / `Money` render per figure column), each region a
   `Card` or `Panel` with a one-row head.
4. Give every region its three states: the skeleton shaped like the region, an `EmptyState`
   whose hint teaches the next action, an `ErrorState` with a Retry.
5. Arrange per layout only if the default composition does not already work in all three;
   then add `styles/layouts/<layout>/<page>.css`, scoped to `html[data-layout]`.
6. Evidence: Playwright headless at 1440x900, light and dark, Cards, Ledger and Panels, with
   an axe scan of the whole document (zero serious or critical), attached to the pull request;
   screenshots and reports stay outside the repository.
7. Tests: a component test per behaviour, one end-to-end test for the page's flow, the page's
   files clean under the lint rule below.

### 4.3 The lint rule `react-hooks/set-state-in-effect`

The rule is on at `error` for all of `frontend/src` in `eslint.config.js` since slice 12, and
`npm run lint` fails on any warning. PR #105 would have turned it on after reworking every site
at once. This direction took the other road: **each slice made its own files clean, and the rule
was switched on globally in the last slice (12), when nothing was left to rework.** No slice may
add a site, and no slice may close while one of its files still has one; since the gate, the
linter refuses one, and a site is never silenced with a disable comment
(`backend/test/lint-gate.test.js`).

The sites at the start (27, in 19 files; counted with the rule at `error` on the tree the first
slice started from), and the slice that closed each — every one is closed:

| File | Sites | Slice |
|------|-------|-------|
| `components/GlobalSearch.js` | 3 | 1 |
| `components/ItemIcon.js` | 1 | 1 |
| `components/MarketIndexes.js` | 1 | 1 |
| `components/PriceChart.js` | 1 | 1 |
| `pages/Screener.js` | 2 | 2 |
| `pages/HighAlch.js` | 0, clean since slice 3 | 3 |
| `pages/ShopDeals.js` | 0, clean since slice 4 | 4 |
| `pages/Search.js` | 0, clean since slice 5 | 5 |
| `components/LivePricesPanel.js` | 0, clean since slice 5 | 5 |
| `components/ItemSourcesPanel.js` | 0, clean since slice 5 | 5 |
| `pages/Methods.js` | 0, clean since slice 6 | 6 |
| `pages/Guides.js` | 0, clean since slice 6 | 6 |
| `pages/MyMethods.js` | 0, clean since slice 7 | 7 |
| `pages/ShareImport.js` | 0, clean since slice 7 | 7 |
| `pages/SavedItems.js` | 0, clean since slice 8 | 8 |
| `pages/FrequentItems.js` | 0, clean since slice 8 | 8 |
| `pages/Watchlist.js` | 0, clean since it was added | 8 |
| `pages/Collections.js` | 0, clean since slice 9 | 9 |
| `pages/CollectionDetail.js` | 0, clean since slice 9 | 9 |
| `pages/Calculators.js` | 0, clean since slice 10 | 10 |
| `pages/Trades.js` | 0, clean since slice 13 | 13 |
| `eslint.config.js`, `package.json` (the gate) | 0 remained when the rule was switched on — 27 of 27 closed — and 0 warnings in the linted areas, so the gate changes no component | 12 |

**Clean since the second slice** (the rule at `error` finds nothing in them): the five files of
slices 1 and 2 — `components/GlobalSearch.js` (3 sites), `components/ItemIcon.js` (1),
`components/MarketIndexes.js` (1), `components/PriceChart.js` (1) and `pages/Screener.js` (2)
— 8 of the 27 sites. The same files' new companions (`Change.js`, `Money.js`,
`DataStatus.js`, `Note.js`) and everything a later slice adds must stay clean. How the second
slice reworked each of its sites is in section 6.6.

Slices 7 and 10 closed their three sites: the list is fetched by an effect that only sets state
when its answer lands, the share fragment is read once as a state initialiser, and a calculation
is keyed by what it asks for, its loading state derived from the key rather than set.

Slices 3 and 4 closed their three the same way the Screener closed its two (section 6.6): each
list answer belongs to one query and one attempt and is shown only under it, the hand-rolled
scroll observer went with the shared table's `onEndReached`, and High Alch's search debounce
runs only when the text actually changes.

Slice 5 closed its three the same way (section 6.6): each answer belongs to one request — the
item the address names, a snapshot's reload, an item's sources — and is shown only under it; the
message for an address that names no item is derived from the address during render; the focus
a disappearing Refresh hands back is given in the promise's own callback; and the market home's
search lives in the page, so the picker that shows it can go and come back with its results.

Slice 6 closed its five the same way: each answer belongs to one request — a list to its
query and attempt, the deep-linked method to its id, the open guide to the id the address
names — and is shown only under it; an address that names nothing is derived from the
address during render; the open tabs take the list's fresh copy in the request's own
callback; and Guides' detail is keyed by the address rather than set from an effect.

Slice 8 closed its two the same way: each list answer belongs to one attempt and is shown
only under it, the guide prices of a list are one request keyed by the ids it asks for
(`useCataloguePrices`), and a change's outcome is set in the handler that made it.

Slice 9 closed the last three the same way: each answer belongs to one collection and one
attempt and is shown only under them, the prices of a set are one request keyed by its ids,
and a change's outcome is set in the handler that made it.

Together that is all 27 sites closed in 19 files (counted again with the rule at `error` on the
tree that holds every slice). Slice 12 counted a third time before it switched the rule on: 0
sites in `frontend/src`, so the gate changed no component. It switched
`react-hooks/set-state-in-effect` on at `error` for all of `frontend/src`, put `npm run lint` at
`--max-warnings=0` over `backend/src`, `backend/test`, `frontend/src`, `shared`, `scripts` and
`e2e` (0 warnings), and pinned both in `backend/test/lint-gate.test.js`, with the rule that a
site is reworked, never silenced.

`Dashboard.js`, `DataTable.js`, `Settings.js` and every other component are already clean.
Slice 6b adds no site: `pages/Screener.js` stays clean and `components/MarketMovers.js`, with
the parts it added, is clean too (6.18); slice 8's new `pages/Watchlist.js` is clean from its
first line, and slice 9's two pages are clean too; slice 11 adds no site either — the
Settings page is rebuilt clean, with `components/ChoiceCard.js` and the `setTheme` it added to
`ThemeContext.js` (6.21). The patterns are React's "You Might Not Need an Effect": request state keyed by the
request (loading, error and data reset during render when the key changes), setters in the
callback that owns the event (a promise chain, an observer, a handler), and prop-owned state
adjusted during render. A slice that must keep an effect for a subscription keeps the
subscription and moves the setter into its callback.

## 5. Left for the owner or for later

- **Fonts.** The direction uses the system faces. Bundling a face (an open-licence grotesque
  and mono) would cost about 40–60 kB gzipped of the 250 kB budget and add a licence line to
  ship; it is the owner's call (a licence page is theirs), and the look does not depend on it.
- **The desktop icon** (`desktop/build-icon.js`, `desktop/assets/icon.ico`) still shows the
  coin on the old navy plate; the favicon now uses the charcoal canvas. Re-cutting the app
  icon is a release artefact and waits for the next release cut.
- **Two non-text-contrast gaps** outside this slice: page-level controls drawn by older
  page styles use `--border-strong` (about 1.9:1 light, 2.3:1 dark) rather than
  `--border-control`; each closes as its page adopts `FormControls` (section 3).
  Closed for `/my-methods`, `/share`, `/calculators`, `/alch` and `/shops`: their controls
  are `FormControls` now (sections 6.10 and 6.14), and their page stylesheets no longer paint
  a card or a control.
- **Money figures on these three pages** go through one seam, `frontend/src/gpFigure.js`
  (`money.js`'s format in the mono face), so the shared `Money` of slice 1 replaces them by
  changing one import. The seam retires with that change.
- **The production build lost the shared UMD globals** (found while taking evidence, not
  fixed here: it is a build matter outside this slice). In `frontend/dist` the whole app
  chunk was wrapped as one CommonJS module, so `shared/methodCodec.js` and
  `shared/wikiUrl.js` saw a truthy `module` and never set `self.MethodCodec` or
  `self.WikiUrl`: in the packaged app a share link did not decode and no `WikiLink`
  rendered. The Vite dev server, where the end-to-end suite runs, was unaffected, so CI
  could not see it. Closed by #984: the frontend imports the two files through its own
  seams (`isWikiPage.js`, `methodCodec.js`) — real imports no pipeline can drop, the
  side-effect imports and their `self.X` reads gone — and `vite.config.js` interops them,
  `build.commonjsOptions.include` covering the two files in the production build and the
  serve-only `sharedUmdDefaultExport` plugin answering the dev server's default imports.
  The production path is pinned by `productionModuleGraph.test.js`, and
  `e2e/built-bundle-interop.spec.js` browses the built bundle once per run, so CI sees the
  class now.
- **Naming.** The navigation keeps the pages' current names (Search, Screener, High Alch…).
  Renaming a page is wording, which a layout never touches and a slice changes only with its
  tests. Slice 5 kept "Search" for the market home; its reason is in section 6.15.

## 6. Decisions of the slices

What each slice built so far decided where this document left a choice, written so the slices
after it follow it. Where a later slice has a better answer it changes it here, with its
reason. Sections 6.1 to 6.8 are the second slice's (slices 1 and 2); 6.9 to 6.13 are the
decisions of slices 7 and 10, and the parts they added; 6.14 is the second round's (slices 3
and 4); 6.15 is slice 5's, the item page and the market home; 6.16 is slice 6's, Methods
and Guides; 6.17 is slice 13's, the Trades page; 6.18 is slice 6b's, the Screener's
movers, anomalies and signals; 6.19 is slice 8's, Saved's, Frequent's and the Watchlist's;
6.20 is slice 9's, the Collections pages; 6.21 is slice 11's, the Settings page; 6.22
onwards are the later slices' (the replay mode, the Alerts page, the Screener's most
traded, the offer reader).

### 6.1 Tokens: the three open risks, and the scale

- **`--border-control` keeps its 3:1, with room to spare.** It sat at 3.02:1 on the tertiary
  surface in both themes — inside rounding of the floor. Light is `#80786c` (lowest 3.47:1)
  and dark `#867a6c` (3.47:1). `contrast.test.js` now asks 3.3:1 of it on every control
  surface, so a later surface tweak cannot walk it back to the edge.
- **The gold sheen reads at text size.** Its light middle stop was the gold fill: 3.08:1 on a
  card and 2.80:1 on a hero card, which suited the 20px bold totals that wore it and no
  smaller figure. It is `#876312` now (5.3:1 and 4.8:1), and `contrast.test.js` holds every
  stop of both themes to 4.5:1 on both surfaces. The dark sheen was already above 9:1.
- **`--glass-bg` is written out in the dark block.** It used to inherit its value through
  `--bg-primary-rgb` from `:root`, which is right only for as long as the theme attribute
  sits on `<html>`. Both themes state it, and the test holds them to it.
- **The scale gained what the review found missing:** `--radius-kbd` (5px, the key cap),
  `--font-size-title` and `--line-height-title` (22px over 1.2, the page title, between lg
  and xl), `--motion-spinner` (0.8s) and `--motion-skeleton` (1.4s), the loop periods of the
  two waiting indicators. `designTokens.test.js` holds each defined once, for both themes.
- **No new colour.** The status dot is `--text-muted` when neutral and `--warning-color`
  when it needs the player's eye; a `Change` chip is the trend ink on its own soft tint.

### 6.2 The data status

- **The endpoint answers four facts** — `last_snapshot`, `last_live_prices`,
  `last_guide_prices` and `last_refresh_failed` — from what the services already record:
  `market_meta.last_snapshot`, the live client's slots, the catalogue's bookkeeping, and the
  outcome of the poller's last tick (which the poller did not keep, and keeps now). Three
  plain reads were added for it (`livePrices.getStatus()`, `weirdgloop.getCatalogueState()`,
  `poller.getStatus()`) and `marketStore.getLastSnapshot(db)` also replaces the inline query
  in `/summary`. None of them fetches, waits or refreshes, however cold or stale the caches
  are; the route's tests pin that with every cache cold and again with every cache expired.
- **`last_refresh_failed`** is true while the latest attempt of any refresh failed and
  nothing has succeeded since: a live endpoint, the catalogue (the stale catalogue keeps
  being served, so the app does not break), or the poller's snapshot or index refresh.
- **The footer chip ages the app by the newer of the last snapshot and the last live-price
  fetch**: the app's prices are as fresh as its latest successful refresh of either kind.
  The older of the two was considered and set aside — it would have the chip report the
  hourly guide prices while the live feed is current, which reads as a fault when
  nothing is wrong. The page chip below is what tells a player whose page shows the slower
  kind.
- **One grammar, `<state> · <detail>`, and five states.** `Live · updated 12:04` (or
  `updated 16 Dec, 09:05` when the fetch was not today); `Stale · 3 days` from 48 hours; 
  `Refresh failed · 2 hr old` (the figures are still shown, with their age); `No data yet`;
  `Status unavailable` when the status itself could not be read — never a made-up age. Stale
  wins over failed. The dot is amber for stale and for failed, and for nothing else.
- **The archive has its own chip.** The footer's second chip ages the app's own live-price
  archive capture by `last_archive_capture`, in the same grammar and states; it warns when
  `archive_capture_failed_at` is newer than the last success, and ages by the failure when
  there never was one. The archive is deliberately not folded into the price chip's moment:
  that chip means how fresh the prices are. Before the first capture (the outcome is this
  process's memory, empty at every launch) and against an older backend that sends no
  archive fields, the chip is absent rather than claiming "No data yet".
- **The chip is not a live region.** In ordinary use its text changes with each live refresh; a
  screen reader should not be interrupted by each refresh. Its loading placeholder is
  `Checking data status`, once.
- **When the shell reads it:** on mount, every five minutes, when the window becomes visible
  again, and when a page calls `refresh()` from `useMarketStatus()` after a fresh query has
  re-read its figures — so a page's own chip is never minutes behind its own data.
- **The page chip.** A page ages its figures by the moment they were fetched. For the
  catalogue's guide prices that is `guidePricesUpdatedAt(status)`: the catalogue's last
  fetch, falling back to the last snapshot before this run has fetched one. The chip shows
  only when that moment is strictly older than the shell's; a tracked label names the
  figures (`GUIDE PRICES`) and the chip's own text follows it. It carries no failure flag:
  the footer carries that warning once, for the whole app.
- **Known limit, left for later:** the snapshot time advances even when the catalogue refresh
  failed and the stale catalogue was served, so `last_snapshot` alone cannot reveal a stale
  catalogue. `last_guide_prices` and the failure flag can, which is why the page chip ages
  by the catalogue's fetch.

### 6.3 The shared figures, and the parts they needed

- **`Change`** takes `value`, `percent`, `money`, `compact` and `chip`. A prop left out is not
  part of the figure; one passed as `null` is unknown and is written `—` in its place
  (`-5 (—)`). Flat is what the figure says: a percent that rounds to `0.0%`, or a value that
  rounds to `0`, has no sign and the neutral grey, whichever side of zero the raw number fell
  on. The tone follows the sign that is written, the value's before the percent's.
- **`Money`** takes `compact`, `signed`, `showUnit={false}` (the column header carries the
  unit) and `emphasis` (the sheen; never together with `signed`). The backend writes an item
  with no price as `0`; a Grand Exchange price is never really zero, so the Screener shows
  that zero as the unknown it is. Pages do the same until the routes answer `null`.
- **A `Stat`'s value is a figure**, so it sets in the mono face; a hint may be a row of small
  parts (a change, an age, a link).
- **`.stat-strip`** is the row of stats, from one column up. Each tile lends its three rows
  (label, value, hint) to the strip through nested subgrid, so every value in a row starts
  on the same line however a label wraps.
- **`.rs-pill`** is an item's chip: the sprite, the name (its wiki link, in the row-link
  language the table uses), and a figure.
- **`Note`** is a quiet line for what is happening — a first-run explanation, a progress
  line. The secondary surface and a hairline; it is not an error and not an empty state, and
  it spends no colour.
- **`.ds-toolbar`** is a filter bar of `size="sm"` fields on one row, aligned to the top so
  a field that grows (a `MoneyInput`'s own message) extends the row downward without moving
  the fields beside it; `.ds-toolbar-grow` is the field that takes the free width.
- **`DataTable` gained a `summary`**: a node at the end of its toolbar, shown over rows
  only — where a page says how many rows there are instead of spending a row of its own. It
  also sizes the item sprite in its title cells itself (24px, 20px in Ledger), so no page
  has to.
- **An empty state inside a panel draws no second plate**: the panel is already the plate.
  Only the icon tile, the title and the hint remain.
- **`Panel` takes a `label`** for a panel with no visible title (the Screener's filter bar).
- **A `MoneyInput` inside a `Field` is named by the field's label alone.** While its own
  inline message shows, that message is its description and never part of its name. (The
  second slice won that with an `aria-labelledby` while the label still wrapped the control;
  slices 7 and 10 moved the label above it, tied by its id — section 6.10 — and that is the
  mechanism now.)
- **Skeleton parts** for the shapes the figures load as: `.rs-skeleton-pill`, `-label`,
  `-value`, `-hint`, and the chip's `.rs-data-status-skeleton`. `.rs-visually-hidden` is for
  text only a screen reader needs.

### 6.4 The Screener: how it is composed

The order of its regions is the same DOM in every layout: the page header; the market
indexes (six `Stat`s under a tracked label, with the figures' kind as a badge beside it);
Most traded and Potential deals (two `Panel`s of pills; the span of the stored data was a
caption under them until 6.18 gave every list the age chip in its head); the notes; the
filters; the results. Since 6.18 a band of three list panels — the movers and the anomalies —
stands between the pulse panels and the filters, and the table's last column is Signals.

- **The header** is the title, the attribution, the subtitle "What is moving, what is trading
  and what is cheap against its own average.", and the page chip. It offers no action: the
  page has none, and a read must not start a refresh.
- **The filters** are Search items, Min volume, Max price (short money accepted) and Members,
  with "Clear filters" while a filter is active and there are rows. When the list is empty
  with filters the empty state carries that action instead — never twice on one screen;
  after an error it stays in the toolbar, beside the Retry.
- **The count** ("Every tradeable RS3 item — 7,312 items", or "N items match the current
  filters") is the table's `summary`, a live region. **The loaded count** ("Showing 400 of
  7,312 items") is said under the table only while more remains.
- **The columns** are Item (the sprite and the wiki-linked name), Price (gp), Volume, Avg 7d
  (gp), 7d deviation, 30d deviation and Alch spread (gp). The unit is in each gp header and
  the cell carries the compact bare figure; a deviation is a `Change`. In a card the price
  is the emphasis figure with Volume and both deviations as lines; the averages and the alch
  spread stay in the table. "7d deviation" rather than the old "7d Dev": a stranger should
  not need a legend.
- **Sorting is the table's own** — the header clicks, the chips above them, Reset — so a
  column is sorted one way on every layout. The old toolbar's Sort by select and Desc | Asc
  toggle went with it; the first sort key is what the server is asked for.
- **Every region has its three states.** Loading is the shape (six stat tiles, two panels of
  five pills, the table's or the cards' skeleton). Empty teaches: what each panel is waiting
  for; with filters, one Clear filters; with none, "Nothing to screen yet" and a Retry. An
  error is an `ErrorState` with Retry, never "no matches".
- **Each answer is keyed by what it answers** (the list by its query and attempt, the summary
  by its attempt) and shown only under that, so a retry or a new query reads as loading and
  an answer to older text never lands on screen.
- **The next chunk** (the fix for #796): **a failed later chunk is the list's own failure,
  never the page's.** The list loads in chunks of 200 as the table's sentinel comes into view.
  When the request for a later chunk fails (a 502, a dropped connection), the rows on screen,
  the count and the loaded count stay, and the failure takes the loading line's place:
  `DataTable`'s `loadMoreError` slot, under the rows inside the table's own scroll frame, in
  both arrangements. The node is the shared `ErrorState`, as on High Alch and Shop Deals
  (6.14): the red plate, the message "The rest of this list did not load.", the cause under
  it as the detail and the ordinary small Retry. Its Retry asks for that chunk again at its
  own offset, never from the first; while it is out the plate gives way to "Loading more…"
  and the rows stay. Only a failed first chunk is the page's error, as before. The page
  keeps the sentinel quiet while a chunk is out or has failed, so a sentinel still in view
  never asks again.
- **Pages the slice touched without rebuilding them.** The older widgets High Alch and Shop
  Deals still draw (their toolbar, table, loaded count and sprite) moved unchanged from
  `Screener.css` to `styles/MarketLegacy.css`, which those two stylesheets import; slices 3
  and 4 retire it, and nothing may be added to it. Both pages take the shared page subtitle
  from `Dashboard.css`: its ink follows the direction and its bottom step is 16px (it was
  24px). Shop Deals' cards take the 24px sprite its rows already had.

### 6.5 The Screener in the three layouts

- **Cards** (the default, `Screener.css`): a two-column page grid in which only the two pulse
  panels share a row; six stat tiles in one row; the list a card grid. The page's stylesheet
  holds layout only — the grid, which regions share a row, how the pills wrap, and its two
  quiet captions.
- **Ledger** (`layouts/ledger/screener.css`, `stat-strip.css`, `surfaces.css`): 8px gaps; a
  stat reads as two lines — its label, then its figure with whatever qualifies it beside it —
  so a strip is a band two tiles wide and every tile has the same shape; panels, cards and
  stats lie flat, with no shadow between them; the table at its 28px rows with a 20px
  sprite. At 1440×900 the first row is about 680px down; the page this one replaced put its
  first row about 760px down.
- **Panels** (`layouts/panels/screener.css`, `market-indexes.css`): the three summaries share
  one row — the indexes as a panel whose tiles lie flat on it as tinted plates, Most traded,
  Potential deals — and then the filters, the count and the results each take the full
  width, at 20px gaps. Below 80rem the summaries stack.
- The arrangement pins in `e2e/layout-arrangements.js` are untouched: they pin the Settings
  page.

### 6.6 The lint sites, and how each was reworked

- **`ItemIcon`:** the failure is recorded against the src that failed; when the prop moves
  on, the state is adjusted during render.
- **`MarketIndexes` and the chart's `ItemHistoryChart`:** one answer per request (the
  attempt, the item), kept but never shown once a newer request exists; loading is derived
  from that, not set.
- **`GlobalSearch`:** the palette is a component that exists only while it is open
  (`GlobalSearchDialog`), so there is nothing to reset when it opens. The answer is keyed by
  the text typed, so a new query reads as searching from its first keystroke and a slow
  answer for older text can never replace newer results. The highlight is keyed by the
  answer and starts again at the first option when a new one arrives, during render. One
  change of behaviour fell out, deliberately kept: the previous query's results no longer
  stay on screen under new text while the new query is being typed.
- **`Screener`:** section 6.4; and its infinite scroll's own observer state went with the
  shared table's `onEndReached`. A latent race closed with it: the search debounce used to
  fire once on mount and reset the list, which threw away a chunk that had already been
  appended; it now runs only when the text actually changes.
- **The shared drawer** (from the item-detail-drawer pull request) took two one-line fixes
  the Screener's axe scan asked for: a `div` carries its dialog role, as the shared `Modal`
  does (`aside` has a role of its own), and its close button is the icon set's X, like the
  Modal's, instead of a typographic one.

### 6.7 Evidence

The capture script lives outside the repository, as the vision asks (nothing
evidence-related in git): a plain Node script that starts the e2e backend (`e2e/server.js`,
every upstream call answered by nock) and Vite itself, drives headless Chromium at 1440×900,
emulates reduced motion, answers item sprites locally, and runs axe over the whole document
for each screen. It runs once on the tree a slice started from and once on the finished
branch, writes a `summary.json` beside the screenshots, and exits 1 on any serious or
critical violation. A later slice writes its own in the same shape.

### 6.8 Left open, or for later

- **One `h1` per page.** Every page title is an `h2` with its sections at `h3`, so axe's
  "page-has-heading-one" (moderate) is on every page. Raising one page's title to `h1` only
  trades it for "heading-order", because that page's sections are `h3`s. It is one decision
  for the whole shell — every page's title becomes an `h1` and its sections `h2`s, in one
  slice — and stays open until a slice takes it.
- **"Data since …"** under the Screener's panels showed the time of the *last* snapshot, not
  of the first. The wording predates this slice and was kept: wording changes with its tests.
  Retired in 6.18, which gives every list the shared age chip in its head instead.
- **"Needs review" in axe** on the sort chips and the chart's axis labels (a colour over a
  tint axe cannot resolve). They are the first slice's, and the contrast tests cover their
  tokens.
- **`MarketLegacy.css`** went with slices 3 and 4, once both pages were on the shared parts
  (section 6.14).

### 6.9 The parts slices 7 and 10 added

Slices 7 (`/my-methods`, `/share`) and 10 (`/calculators`) were built on sections 1 to 4, as
the second slice was. What follows records what they decided where the direction left a choice,
and the parts they added to the design system for the slices after them. A later slice composes
these before it draws.

| Part | Where | What it is for |
|------|-------|----------------|
| `PageHeader` | `components/PageHeader.js`, `styles/PageHeader.css` | The page header of section 2.2 as one component: the title, a one-line subtitle (`.page-lede`) saying what the page answers, the licence line under it, and the page's actions at the right (`.page-actions`, one primary at most). A link inside the subtitle is underlined: axe's `link-in-text-block` is serious. |
| `Section` | `components/Section.js`, `styles/Section.css` | One region of a page in its layout's own container: a `Card` in Cards, a `Panel` in Panels, a flat sheet (`.section--ledger`, no shadow, half the air) in Ledger. The content never changes between layouts. |
| `Field` (changed), `TextArea`, `Fieldset` | `components/FormControls.js`, `styles/components.css` | See 6.10. |
| `ItemPicker` | `components/ItemPicker.js`, `styles/ItemPicker.css` | An item picker: a labelled search field with Search (and Cancel when it opens inside something) and the catalogue's answers as the shared `DataTable`. A row, or its pick button, picks the item. `columns` add a picker's own figures, each with `value(row)` to sort by. Enter searches and never submits a form around it. |
| `MethodForm` | `components/MethodForm.js`, `styles/MethodForm.css` | A method's fields, drawn once for the editor (with `onChange`) and the import page (`readOnly`). |
| `ShareLinkField`, `ShareLinkDialog` | `components/MethodShare.js` | A share link as a field with a Copy action. |
| `SkeletonStats` | `components/SkeletonStats.js`, `styles/SkeletonStats.css` | Loading shaped like a strip of `Stat`s: one block per figure, a label bar, a tall figure bar, a short hint bar, on the shared shimmer. |
| `sortRows` | `frontend/src/sortRows.js` | In-memory sorting by a `DataTable` sort stack; a missing figure stays last either way. |
| `copyText`, `isWikiPage` | `frontend/src/clipboard.js`, `frontend/src/isWikiPage.js` | The one clipboard helper and the frontend's one read of the shared wiki guard. (Slice 6 retired `pages/Methods.js`'s own copy of the helper: its Share is the shared `ShareLinkDialog` now.) |
| `GpFigure` | `frontend/src/gpFigure.js`, `styles/gpFigure.css` | The money seam of section 5: it retires when these pages take the shared `Money` of section 2.3. |
| `DataTable` props | `components/DataTable.js` | `sortable={false}`: a table whose order is the page's (a sum, a list being edited) shows no sort controls and no header buttons. `rowActionLabel` and `rowActionHeader`: what a row's button does and names its column when it is not "View details" (a picker's "Pick this item"). |
| `Modal` prop | `components/Modal.js` | `size="lg"`: the wide frame (`--dialog-width-lg`, 44rem) for a form with tables in it. |
| Icons | `components/icons.js` | `PlusIcon`, `CopyIcon`, `LinkIcon`. |
| `PageHeader` (changed) | `components/PageHeader.js`, `styles/PageHeader.css` | `meta`: the page's own chips and status lines, one row under the licence line (`.page-meta`) and inside the heading — the age of its figures, how many rows it holds (a count is a summary of a landed answer, never of a failed or still-loading read). Added by slices 3 and 4 (section 6.14). |
| `Money` (changed) | `components/Money.js` | `unit`: another currency the amount is counted in (`tokkul`), named in the place of gp and kept even with `showUnit={false}`. Slices 3 and 4. |
| `UnknownFigure` | `components/UnknownFigure.js` | An unknown plain figure (a count, a limit, a name): the em dash in the muted ink, as `Money` and `Change` write theirs. Slices 3 and 4. |
| `DataTable` (changed) | `components/DataTable.js`, `styles/DataTable.css`, `styles/components.css` | A card's title wraps a long item name instead of clipping it (whatever one-line rule the name inherits elsewhere). In a stat strip, a value centres in its row when a tile beside it holds a control there. Slices 3 and 4. |
| Icons | `components/icons.js` | `MinusIcon` (a stepper's step down), `RefreshIcon` (read the data again). Slices 3 and 4. |
| `DataTable` prop `loadMoreError` | `components/DataTable.js`, `styles/DataTable.css`; `components.css` for `.error-state-detail` | The caller's node shown where "Loading more…" sits when the next chunk failed instead: under the rows, which stay. The caller passes an `ErrorState` whose Retry asks for that chunk again (section 6.14). |
| `Chip` | `components/Chip.js`, `styles/components.css` | A pill-shaped press-button for choosing one of a few named things (a curated price table) where `Tabs`' underline is too heavy for a panel and a `Badge` says nothing to press. Pressed is the app's selected state (gold ink on the gold wash), said with `aria-pressed`; an optional `meta` count rides at the end and is part of the name ("Rares 8"). Slice 5. |
| `Region` | `components/Region.js`, `styles/components.css` | A named band of a page that sits directly on the page's own surface: a tracked label (an `h3`, so it names a region), an optional `kind` `Badge` saying what its figures are, an optional `action` at the right (a chip, a status), then its content — a strip of `Stat`s, a table. Where `Section` frames a region in the layout's container, `Region` only names one that is not framed, so no frame ever sits inside a frame. Slice 5. |
| `Section` (changed), `Panel` (changed) | `components/Section.js`, `components/Panel.js`, `styles/components.css` | `hero`: the tile that leads a page, on the secondary surface a level up (`card--hero`, `panel--hero`); Ledger keeps it flat like every sheet. Slice 5. |
| `Money` (changed) | `components/Money.js`, `styles/components.css` | `hero`: the figure of a hero card, at the top of the type scale (`rs-money--hero`). Still a price, so never the sheen. Slice 5. |
| `ItemPicker` (changed) | `components/ItemPicker.js` | `request` with `onRequestChange` makes the picker controlled: the owner keeps the request state (so it survives the picker unmounting, as the market home's does while an item page is open) and hears every request; the field opens on the request's term. `className` reaches the root; `arrangement` and `onArrangementChange` reach the table. The search landmark is no longer named after the field inside it, so the field's label is the one name. Slice 5. |
| `ItemHistoryChart` (changed) | `components/PriceChart.js`, `styles/PriceChart.css` | `ranges` (a chip per range, `CHART_RANGES` being 7D, 1M, 3M, 6M and 1Y) and `defaultRange`: each chip fetches its own window (`?days=`) and a ranged answer draws whole; without `ranges` the chart keeps the one legacy read of the last 90 days. While an ask is in flight the drawn chart stays with a quiet note; a failed ask keeps it drawn with the shared error state (and Retry) in a slot under the legend. Loading is the shape of the chart — its chips, the plot (as tall as the drawn chart), the legend — on the shared shimmer. Slice 5; the per-range reads are issue #926. |
| Empty state in a card | `styles/components.css`, `styles/Section.css` | An empty state inside a card draws no second plate, as inside a panel (section 6.3); the Ledger sheet says the same. Slice 5. |
| `.ds-btn` on a link | `styles/components.css` | The one button family serves an anchor shaped as a button ("View on wiki" as an outline button): it keeps no underline under the pointer. Slice 5. |
| `useAppLayout` | `context/LayoutContext.js` | The layout a shared part renders in (`Section` picks its container by it): the shell's, or the default where there is no shell, as a component test renders one — the same outside-the-shell answer `useMarketStatus` gives. `useLayout` still throws there. Slice 5. |
| `formatAge` | `frontend/src/timeAgo.js` | An age in seconds (`age_seconds` on the offer hint's figures) in `formatTimeAgo`'s words; nothing for an age it does not have. Slice 5. |
| `figureAge` | `frontend/src/timeAgo.js` | A market figure's age in the API's own words: a stored UTC day reads as that day (`formatDay`), an age in seconds as so long ago (`formatAge`), any other non-empty `at` as a day; a figure that names no time names nothing. Not the page-level `DataStatus` chip, which ages a page's figures from the market status. Issue #973. |
| API | `frontend/src/api.js` | `getOfferHint(itemId)`, `getMarketTables()` and `getMarketTable(id, offset)`: the table's id is encoded, since it may carry a prefix (`boss:nex`). Slice 5. |
| `DataTable` (changed) | `components/DataTable.js`, `styles/DataTable.css` | `footer`: a node under the rows — the totals of a working, as a `tfoot` in the table and a line after the cards — closed by the header's firm line, never sorted or clicked. `maxSortKeys`: how many columns may sort at once; `1` for a route that sorts by one key (a new key replaces the one before it, and the hint says "click again to reverse"). The toolbar stays for the view switch on a table that does not sort (`sortable={false}` with `onArrangementChange`). Slice 6. |
| `Section` (changed) | `components/Section.js`, `styles/Section.css` | `fill`: the region takes the height its parent gives it and its body fills what is left, so something in the body can keep a head of its own over a part that scrolls; `scroll` (with `fill`): the body itself is the part that scrolls. Slice 6. |
| `Tabs` (changed) | `components/Tabs.js`, `styles/components.css` | `fill`: the tabs take the height their container gives them and the panel is the part that scrolls under the list. Slice 6. |
| `RequirementChips` | `components/Requirements.js`, `styles/components.css` | A method's or a guide's requirements as chips: one neutral `Badge` per requirement, its type and its label, the label the requirement's `WikiLink` when the API resolved one. Slice 6. |
| Icons | `components/icons.js` | `ArrowRightIcon` (forward one page). Slice 6. |
| `DataTable` toolbar without sorting | `components/DataTable.js` | A table in the page's own order (`sortable={false}`) draws no sort controls, as before, but still its toolbar when it has a `summary` or an `onArrangementChange`: neither depends on sorting. Slice 13 (section 6.17). |
| `formatDateLong` | `frontend/src/dateTime.js` | A date in words with no time (`Jan 5, 2026`), the date part of `formatTimestamp`; a date-only string is read as the day it names, whatever the zone. Slice 13. |
| `tradeDates` | `frontend/src/tradeDates.js` | A trade's `traded_at` split into the day and time its form shows, and built back for the server; the local day and time spelled as the date and time controls spell them. Slice 13. |
| `downloadBlob` | `frontend/src/download.js` | A Blob handed to the browser as a named file, without navigating. Slice 13. |
| Icons | `components/icons.js` | `SwapIcon` (a trade: two arrows, opposite ways), `DownloadIcon` (an export). Slice 13. |
| `DataTable` prop `canOpenRow` | `components/DataTable.js` | A row the owner cannot open (a price table's unresolved drop: no item id) presents no action at all — not clickable, no details button, no keyboard stop that would do nothing. The action column itself stays, for the rows beside it that can open. Issue #897. |

### 6.10 The form controls

- **The label sits above the control and is tied to it by its id**, never wrapping it. Nothing
  that shares the control's row can join the label's name: a control's own message
  (`MoneyInput`), an `action` beside the control or a `meta` chip at the end of the label row.
  `Field` takes `id` when a page ties its own things to the control.
- **A field with an action** is the pattern for Copy and Reset: the control and the action on
  one row (`action`), the action dropping under the control when they do not fit, and a
  `MoneyInput`'s message always taking the whole line under both, where the hint otherwise
  sits. An action is never inside the label: a button inside a label is invalid and a click on
  it would also fire the label's control.
- **A chip at the end of the label row** (`meta`) labels an assumption with its kind. It is
  outside the label, so the control's name stays "Machine charge cost (gp per charge)".
- **Kinds are chips**: `wiki-stated` and `live-computed` are the neutral `Badge`; a figure of
  the player's own (`user-entered`) is the gold `Badge`, the colour of a selection. Colour only
  for meaning: gold says "this one is yours".
- **`Fieldset`** groups controls under a tracked label with an optional action at the right of
  the same row (an Add button, a kind chip). The group's name is the label alone.
- **`TextArea`** is the text control with more than one row, same shape, same wiring.
- **A required field** shows the asterisk in its label for the eye and hides it from assistive
  technology; the control is `required` and the form `noValidate`, so the page's own error
  takes the hint's line instead of the browser's bubble.
- **A dialog's action row is outside its form.** The save button reaches the form by the
  `form` attribute, and Enter in a single-line field saves through that button (the form says
  so itself, so it holds where a browser's default-button lookup does not cross the `form`
  attribute). A field that handles Enter itself (a picker's search) prevents the event.

### 6.11 My Methods and Share

- **The list is the shared `DataTable`**: cards in Cards, the table in Ledger and Panels, with
  the Table | Cards switch. It opens on profit per hour, best first; a method whose profit is
  unknown stays last on every profit key and shows an em dash, with a line under the table
  saying why — never 0.
- **The list scrolls with the page until it is longer than one server page** (200). Past that
  it takes the shared scroll frame (the one §6.19 sets aside for the market tables), because
  the sentinel must only report the end where the player can reach it; the frame, once on,
  stays for the visit. While pages remain, a quiet line names the loaded count ("Showing 200
  of 210 methods"), and a save that lands a method past the shown pages — created, imported
  or moved — fetches pages until it is on screen.
- **Profit carries its sign** (`+303k gp`, `-1.52m gp`) in the colour of a gain or a loss; the
  colour is the cell's and the sign is the figure's.
- **A method that cites a wiki page links there by its name**, as an item row does. The row's
  own actions are three small outline buttons at the trailing edge: Edit, Share, and a delete
  that is an icon button named "Delete method …". Delete stays quiet in the list; the red is
  `ConfirmModal`'s, where the destroying happens.
- **The skill is a gold `Badge`** beside the name. Intensity and access (Members, F2P) are
  facts, not meaning: they are columns of the table and lines of the card's receipt, in plain
  ink.
- **The editor is a dialog** (`Modal size="lg"`, icon tile, "New Method" or "Edit: …"), its
  fields on `FormControls`, its one primary action in the footer. Its three lists — Inputs,
  Outputs, Requirements — are `Tabs`, each one the shared `DataTable` (the page's order, so
  `sortable={false}`), so a long method never makes the form taller than its longest list.
- **The item picker is the shared table** (`ItemPicker`): search, then a row picks. Picking an
  item already in the list bumps its quantity.
- **Under the lists, three `Stat`s**: the inputs total, the outputs total and the estimated
  profit per iteration, each saying what its prices are (Grand Exchange guide prices, daily,
  as at picking). The profit is worked out again, live, on save. An item without a price shows
  an em dash and makes its total unknown.
- **The share link is a field with a Copy action** in a dialog named for the method. The
  field selects itself when focused, so Ctrl+C works too. "Copied!" is a status in the hint's
  place; a clipboard that could not be reached is the field's error, never a copy that
  silently did not happen.
- **Importing from a link is a dialog too**: one field for the link or the bare code, Import as
  its primary action, and a code that does not decode answered inside the dialog, which stays
  open with a Retry.
- **The import page is the same form, read-only**: the same component with every control
  disabled, the same tabs. The header holds the one primary action, Save to My Methods (then
  View in My Methods), and Share onward, which opens the same share dialog. A wiki address in
  the link that is not a runescape.wiki page is the Wiki URL field's error. Nothing on the page
  is wiki-derived, so it carries no licence line; My Methods does, because its profit is
  computed from the wiki's prices.
- **Errors sit where they happened**: a failed load is the list's `ErrorState` with Retry; a
  failed save is an `ErrorState` inside the dialog with Retry, the edit kept; a success is the
  shared status line under the header.

### 6.12 The Calculators

- **One machine is one `Section`** (a `Card`, a `Panel` or the Ledger's sheet) titled for the
  machine, with its wiki page as an outline button in the head once an answer has named it.
- **Two columns**: the form at the left (the item, then the assumptions), the result strip at
  the right; one column when the machine is narrower than 52rem. Under them the per-item
  working, then the sources and limits.
- **The form**: the item picker (`ItemPicker`, with High Alch and GE price as its columns), and
  under "Assumptions" the charge-cost field — the shared `MoneyInput` in a shared `Field` with
  the chip naming the kind in use — and the machine's constants grouped as "Fixed by the wiki"
  with one `wiki-stated` chip for the group. The field's behaviour is the one #197 shipped:
  short money forms, decimals, the wiki's figure as ghost text, Reset to wiki default, and the
  paused state that keeps the last answer.
- **The result strip is two `Stat`s**: profit per hour on the raised plate (the secondary
  surface), profit per item beside it, each a signed mono figure in the colour of its sign,
  its kind under it. The item's name heads the strip and links to its wiki page.
- **The working is the shared `DataTable`**, in the page's order: the line (with its operator,
  sighted-only, spoken as its word), its kind and age, and its amount in gp. The two answers
  are set in semibold. It appears with the item's first answer; before that the page asks for
  the item and does not pretend to have figures.
- **The regions' states**: before an item, the result strip is an `EmptyState` that teaches the
  pick. While the first answer is calculated, `SkeletonStats` holds the strip's shape and the
  table's own skeleton the working's. An answer stays on screen while it is recomputed, the
  region marked busy; a failed recalculation shows one `ErrorState` with Retry above the kept
  answer and a notice naming the charge cost that answer used.
- **A warning is words and a `Badge`**: the "Cannot process" plate the page used to paint is a
  warning `Badge` and a sentence; the page stylesheet lays them out and paints nothing.
- **Only Ledger keeps an arrangement file** for this page: the result strip becomes one line,
  each figure beside its label with no plate. Cards and Panels are the base composition.

### 6.13 What slices 7 and 10 retired

The page stylesheets of the three pages keep only layout: the cards they painted on the page
background, the controls they drew with `--border-strong` or `--border-color`, their own
badges, their own stat tiles and their own picker rows are gone, replaced by the shared parts.
`styles/layouts/cards/calculators.css` and `styles/layouts/panels/calculators.css` were
deleted: they arranged classes that no longer exist, and the base composition serves both.

### 6.14 High Alch and Shop Deals

Slices 3 (`/alch`) and 4 (`/shops`) were built on sections 1 to 4, as the slices before them.
Both follow the Screener's composition (6.4) — the page header, a summary, the filters as the
shared toolbar, the results as the shared `DataTable` with the shared figures, the shared
drawer with its chart — and each answer is keyed by what it asks for and shown only under it.
`styles/MarketLegacy.css` is deleted: nothing imports it. What follows records what the round
decided where the direction left a choice.

**High Alch (`/alch`)**

- **The header** is the title, the licence line and the subtitle "Profit per cast = High Alch
  value − GE price − rune cost." — the page's own formula, as it read before. It offers no
  action. Its figures are the catalogue's guide prices, so it carries the page chip (6.2),
  labelled "Guide prices", and tells the shell when a fresh query has re-read the catalogue.
- **The rune strip is three `Stat`s** on `.stat-strip`: the nature rune and the fire rune as
  `Money` figures, each with what a cast uses of it as the hint, and the one assumption — the
  fire runes a cast takes — as a stepper in the third tile's value: a step down, the count, a
  step up, the small shared button and the small text control on one line, the count named by
  the tile's label and never below zero.
- **Why the prices are not steppers.** The page plan asked for `MoneyInput` steppers on the
  strip. A stepper on the rune *prices* would need `GET /api/market/alch` to take the player's
  prices: the route works out every row's profit, the profit floor and the profit sort from
  the catalogue's. The round changes no backend file, so the two prices are read as figures,
  exactly as the route answers them, and the fire-rune count — the assumption the route does
  take — is the stepper. The price steppers wait for that parameter.
- **The strip appears with the first answer and stays through every later query.** It is
  `SkeletonStats` until the first answer names the prices. A re-query (a filter, a sort, a
  step) loads the table again and never the strip, so the stepper keeps its place and the
  focus on it. An answer that failed names no price: the strip then says so with its dashes,
  not with a skeleton that never ends.
- **An unknown rune price makes its dependants unknown.** The route works the rune cost out
  from a missing price as if the runes were free. The page shows that price as the em dash
  and, with it, the rune cost, the profit and the margin of every row — never the figure built
  on a zero — and the tile's hint says why ("No Grand Exchange price yet"). The item's own
  price and High Alch value still show.
- **The count** ("Every item with a High Alch value — N items", or "N items match the current
  filters") is the table's `summary`, as on the Screener, and is worded only when the list's
  answer landed: a still-loading or failed read shows no summary at all, because an error is
  not "0 items" (Shop Deals hides its count the same way). The loaded count is said under the
  table only while more remains.
- **The columns** carry their unit in the header (`GE Price (gp)`, `High Alch (gp)`, `Rune Cost
  (gp)`, `Profit (gp)`) and the bare compact figure in the cell. The profit is a signed `Money`
  in the colour of its sign and the table's emphasis; the margin is a `Change`. In a card the
  profit leads and the price, the High Alch value, the margin, the volume and the buy limit
  follow; the rune cost, the same on every row, stays in the table.
- **Sorting is the table's own**, multi-key, sent as the server spells it: a new key joins
  ahead of the page's own profit descending (`volume,profit`), and `-` is ascending.
- **Filters and states** are the Screener's (6.4): the `Field`s at the small size on
  `.ds-toolbar` in a `Panel` named Filters — Search items, Min profit (gp) through the shared
  `MoneyInput`, Min volume, Members — with Clear filters; the table's skeleton; an empty
  screen with filters that carries Clear filters, and without them "Nothing to alchemise yet"
  with a Retry; an `ErrorState` with Retry.
- **The drawer** keeps its chart and shows each figure in full with its unit: `Money` (signed
  for the profit), `Change` for the margin, the members badge as before.

**Shop Deals (`/shops`)**

- **The header** is the shared `PageHeader`: the title, the subtitle "Buy from in-game shops,
  sell on the Grand Exchange (profit after tax) — every shop line from the wiki.", the licence
  line, and under
  them the page's `meta` row: the age of the shop prices as the one `DataStatus` chip,
  labelled "Shop prices" (`Live · updated 09:41`, `Stale · 2 days` from 48 hours, `Refresh
  failed · 2 hr old` when the last attempt failed, `No data yet` before the first harvest),
  and the count ("N profitable shop deals", "N shop deals match the current filters",
  "Loading shop deals…" while the first chunk is out) as a live region. The count itself is
  worded only when the list's answer landed: a failed read hides it, because an error is not
  "0 profitable shop deals" (High Alch hides its summary the same way). The "Last harvested:
  …" line is gone: the chip says it.
- **The harvest action is the header's** — "Harvest shop prices", an outline button with the
  refresh icon — while there are deals to read (or filters that hide them) and a stamp to sit
  beside. It is offered once on a screen: with nothing yet the empty state carries it; when
  the last attempt failed, the `ErrorState`'s Retry is the one way and the header offers no
  second.
- **The harvest's states are the shared ones.** A running harvest is a `Note` with the shared
  spinner ("Harvesting shop prices… N imported", a status). A failed one is the red plate
  with Retry, and the chip's dot turns amber; the last run's outcome is read on mount, so a
  page opened after a failed harvest says so. When a harvest this page follows ends, the list
  is read again from its first chunk, once.
- **The toolbar** is the `Field`s at the small size on `.ds-toolbar` in a `Panel` named
  Filters: Search items or shops, Min profit (gp) through the shared `MoneyInput`, Members,
  and Clear filters — new on this page, as the Screener has it.
- **The columns** are Item, Shop price (gp), GE price (gp), Profit per unit (gp), Margin,
  Profit per stock (gp), Stock and Shop. Each gp header carries the unit and the cell the
  bare compact figure; a line sold for another currency names it beside its figure (`90k
  tokkul`, `Money`'s `unit`) and the drawer keeps its Currency row. A profit is a signed
  `Money` in the colour of its sign, the margin a `Change`; the profit per unit is the
  table's emphasis and the card's figure. A GE price of 0 is the catalogue's unknown and
  reads as the em dash, with the margin and the profit per stock it would give. The shop
  column keeps its fixed width in the table and wraps in a card.

**Both pages' next chunk** (the fix for #698)

- **A failed later chunk is the list's own failure, never the page's.** Both lists load
  in chunks of 200 as the table's sentinel comes into view. When the request for a later
  chunk fails (a 502, a dropped connection), the rows on screen, the count and the loaded
  count stay, and the failure takes the loading line's place: `DataTable`'s `loadMoreError`
  slot, under the rows inside the table's own scroll frame, in both arrangements (the
  table's inset in the table, the cards' edges in the grid). The node is the shared
  `ErrorState`, because errors sit where they happened (6.11): the red plate, the ink's
  message ("The rest of this list did not load."), the cause under it as the detail
  (`.error-state-detail`, the secondary ink) and the ordinary small Retry. Its Retry asks
  for that chunk again at its own offset, never from the first; while it is out the plate
  gives way to "Loading more…" and the rows stay. Only a failed first chunk is the page's
  error, as before. The page keeps the sentinel quiet while a chunk is out or has failed,
  so a sentinel still in view never asks again.

**The three layouts**

- **Cards** (the default): the base composition of each page — its regions in a column 16px
  apart.
- **Ledger:** the regions sit edge to edge with 8px gaps (`layouts/ledger/high-alch.css`,
  `layouts/ledger/shop-deals.css`); the tiles are flat and the table dense as every Ledger
  table is. High Alch's three tiles keep one band (the shared strip would wrap the third
  alone), and in the assumption's tile the hint centres on the stepper's line.
- **Panels:** High Alch's rune strip is the page's one summary panel, its tiles lying flat on
  it as tinted plates, as the Screener's index strip does (`layouts/panels/high-alch.css`).
  Shop Deals has no summary panels of its own — its chip is in its header — so the page head,
  the filters, the results and the loaded count each take the full width
  (`layouts/panels/shop-deals.css`, which arranged classes that no longer exist and painted a
  panel of its own). Both pages sit at 20px gaps in Panels, as the Screener does.

**What the round retired.** `styles/MarketLegacy.css`; High Alch's hand-drawn table and sort
controls; Shop Deals' toolbar, harvest row and loaded-count styles; both pages' own ink for an
item name (the shared table's row-link language says it). `useMultiSort.js`'s comment points
at `DataTable.css`, where the header styles live.

**Found and left open.** `styles/Search.css` defines a bare `.item-name` rule (one line,
clipped) that reaches every page once Search has loaded. The shared card title now wraps a
long name despite it; scoping Search's rule to its own rows is slice 5's.

**Evidence**, in section 6.7's shape: the capture script, kept outside the repository, was
run on master before the change and on the branch after it — light and dark, Cards, Ledger
and Panels, 1440×900, reduced motion: each page's loaded list, High Alch's drawer open, Shop
Deals' empty and error states, 30 screens a run, axe over the whole document, zero serious or
critical violations on every screen of both runs.

### 6.15 The item page and the market home

Slice 5 (`/search`) was built on sections 1 to 4 and on the parts of 6.9 to 6.14, as the slices
before it. Both views compose the shared parts, their stylesheets keep only layout, and every
answer belongs to one request and is shown only under it. What follows records what the slice
decided where the direction left a choice.

**One route, two views**

- **The address decides the view.** `/search` is the market home; `/search?item=<id>` is the
  item page. Before, a half-width detail sat beside the list; the item page the reference has
  needs the whole width, so a result row now opens the item's own page. The address names the
  item, so the page can be refreshed and shared, and "Search results" is one step back — to the
  same results, which the page keeps in its own state, so nothing is asked again. The button is
  offered only when there are results to go back to.
- **A result row hands over its own answer.** The row is the catalogue's answer for the item, so
  its page opens at once and is not read again until the player asks (a Retry) or comes back by
  the address (leaving the page spends the row's answer). A price table's row carries only a
  name and a price, so that item is read in full.
- **The click hands the focus to the title**, once the item is on screen, so assistive
  technology reads where the player landed; one click, one move. A page opened by the address
  (a link, a refresh, Quick find) leaves the focus where the browser put it.
- **An address that names no item** (not a whole number) keeps the market home and says so
  above its search, in the shared message plate. **An item that cannot be read** keeps the home
  too, with the red plate and its Retry.
- **The navigation keeps "Search".** The home's first job is still finding an item, the price
  tables are the second way to one, and "Market" is already the navigation group's own label.
  The page's title is "Search" and its subtitle names both: "What is it worth? Search the Grand
  Exchange for any item, or open a curated price table."

**The item page**

- **The order is the direction's**: the item header; the live prices; what to offer; the price
  history; the facts; where the item comes from; the quantity calculator. Every region starts
  its read as the page mounts, from the id in the address, so the page fills in parallel.
- **The header**: the sprite (48px; 40px in Ledger), the name as the page title (an `h2`, like
  every page title, taking the focus for the page), the description, the wiki attribution line
  and the page chip for the guide prices; at the right, "Search results" and **"View on wiki"
  as the outline button**. Members or free-to-play is **the neutral `Badge`**: a fact, not a
  meaning, as 6.11 rules for the same fact in a list. An item the catalogue's walk found
  missing from the exchange carries the warning `Badge` "Removed from the Grand Exchange".
- **The live prices keep their caption** — "Live prices — reported trades · fetched 5 min ago"
  — because it says the kind and the age of every figure under it. **A stale snapshot is the
  warning `Badge` ("May be out of date") with the Refresh beside it**, the small shared button
  and the icon set's refresh glyph; the tinted head it used to turn into is gone. Its behaviours
  are as before: one request per click, the figures stay (marked busy) until the next snapshot,
  and the focus a disappearing Refresh held is given back to the region — now in the promise's
  own callback rather than through an effect.
- **The hero row is two hero `Section`s**, Instant buy and Instant sell: each a `Money` with the
  `hero` step, and when that side last traded. The 5-minute and 1-hour block averages, which the
  old table carried, are **a strip of four `Stat`s** under a `Region` ("Trade averages",
  "reported trades"): one tile per window and side, with the volume traded on that side and when
  its block started. One read serves the row and the strip.
- **What to offer is a `Region` and a strip of four**: the margin after tax, the margin, the
  offer to buy, the offer to sell — the direction's order, the margin first. A margin is a
  signed `Money` in the colour of its sign; an offer says what it was taken from (the last
  instant trade or the 5-minute average) and how old that is. **A side with no suggestion is the
  em dash with the route's reason** ("No instant buy trade", "Instant sell trade is stale"), and
  so are both margins while either side has none. The fields are the margin change's own names,
  `margin` and `margin_after_tax`; **while the route answers without them the margins are the
  em dash with "No margin yet"**. A 404 is no data (the empty state, no Retry); a failure is the
  red plate with Retry; a stale answer wears the warning badge.
- **The price history is a `Section` holding the shared chart with `ranges`**: 7D, 1M, 3M, 6M
  and 1Y, the longest drawn first. Each chip fetches its own window (`?days=`): the route
  answers the archive's hourly rows inside 90 days and one point per day beyond, so the
  drawn line is its own answer's. **Open for the design pass**: how the hourly-to-daily
  change at the 91-day boundary reads (a note, a marking, or nothing), whether five is the
  right set, and the labelled gaps — the answer carries `range`, `gaps` and `sources` for
  it (issue #926).
- **The facts are a strip of five `Stat`s**: guide price (daily), High Alch value, Low Alch
  value, buy limit (per 4 hours) and members. The catalogue's `0` for a price or an alch value
  is an unknown and reads as the em dash with its reason, as everywhere.
- **Where it comes from is the shared `Section`**: its frame, its loading rows, its groups and
  its fold are as before, with the shared empty state (which draws no second plate inside a
  card, a panel or the Ledger sheet) and the small shared button for the fold.
- **The quantity calculator takes a quantity or a budget.** Quantity is the number field it
  always was; **"Spend (gp)" is the shared `MoneyInput`**: a budget sets the quantity it buys
  at the guide price, in the short forms every money field takes, and editing the quantity
  empties the budget. Three `Stat`s follow: the quantity (with the buy-limit windows it needs
  once it is over the limit), the total cost — the stack's value, a total the player would own,
  so it may take the sheen as the old gold total did — and the stack's High Alch value. A price
  the catalogue lacks makes each of them the em dash. **Save Item is the page's one primary
  action and sits where the quantity is**; its result is the shared status line beside it, as
  My Methods reports its own.

**The market home**

- **Two columns**: the item search and its results at the left, the price tables at the right.
  The results are **the shared picker** (`ItemPicker`), controlled by the page so they survive
  an item page, in the layout's own arrangement with the Table | Cards switch; its columns are
  the guide price (leading a card), High Alch, buy limit and members. Before any search its
  place is the empty state that teaches what the page answers.
- **The price tables are a `Panel` of chips and one select.** The curated kinds are `Chip`s with
  their counts — rares and dyes, boss drops, collections, in that order — and Jagex's Grand
  Exchange categories are one `Select`; a category the walk has not reached yet is not offered.
  The list route names a table's kind only by the shape of its id (a number, `boss:`,
  `collection:`, else a set), so that is how the page reads it.
- **The first curated table with members is open from the first visit**, so the home shows
  prices at once; its chip is the pressed one. The open table is **a `Region`** — its name, the
  kind badge ("guide price (daily)"), the age chip and the count — over **the shared `DataTable`
  in the table arrangement in every layout**: a reference list, where the results beside it
  take the layout's own. Its members come in chunks of 200 and load as the table is scrolled.
  **A failed later chunk is the list's own failure, never the page's** (6.14; #949): the rows
  on screen, the count and the sort stay, and the failure takes the loading line's place under
  the rows (`DataTable`'s `loadMoreError`) as the shared `ErrorState` with a Retry that asks
  for that chunk again at its own offset; the sentinel stays quiet until then. Only a failed
  first chunk is the page's error. A member the catalogue cannot price is listed as the em
  dash, never dropped; an Archaeology collection states each artefact's chronotes; a row opens
  the item page by its id, and a row without one presents no action (`canOpenRow`, 6.9)
  rather than a button that does nothing.
- **The catalogue walk is reported, never started.** While it runs a `Note` says so; with no
  category filled in, the `Note` teaches that it starts at launch. The page starts no harvest —
  a read never does.

**The three layouts**

- **Cards** (the default, `Search.css`): the item page is a column 16px apart — the strips sit
  bare on the page, the `Section`s are cards; the home is two columns (2fr | 1fr), the picker
  spanning both rows at the left, the tables panel and the open table stacked at the right.
- **Ledger** (`layouts/ledger/search.css`): 8px gaps; **the hero row is one band**, each figure
  beside its name at the lg step; **every strip is one band** of two-line stats (13.5rem tiles,
  the shared strip's own arrangement); the `Section`s are flat sheets.
- **Panels** (`layouts/panels/search.css`): **the item page is a dashboard** on twelve columns —
  the header, then the live prices as three panels in a row (Instant buy, Instant sell, the
  block averages, the hero panels as tall as the row with their figure centred), then what to
  offer, each taking the full width; then the history and the sources at the left (eight
  columns) with the facts and the calculator at the right (four). The home keeps its two
  columns, 8fr | 4fr, at the layout's 20px gaps.

**What the slice retired.** `Search.css`'s bare `.item-name` rule (the one 6.14 left to this
slice) went with the hand-drawn results list, search form, detail card, price rows, quantity
input and gold total; `LivePricesPanel`'s own table, refresh button and tinted stale head;
`ItemSourcesPanel`'s own frame, title tick and fold control; the chart's spinner; the picker's
landmark name, which duplicated its field's.

**Found and left open.**

- **The history route answers 1..400 days and every range chip fetches its own window**
  (issue #926); how the drawn granularity's change at the 91-day boundary is presented —
  a note, a marking, or nothing — waits for the design pass.
- **The catalogue's `0` is read as unknown on the page**, as every page reads it, until the
  routes answer `null`.
- **The quantity field cannot be emptied** (a controlled number that keeps its last value), as
  before the slice; the budget field is the way to type a quantity from nothing.
- **The home offers no harvest action**: the catalogue walk starts at launch and from its own
  route; a button for it waits for a screen that follows a harvest's progress, as Shop Deals
  does.

**Evidence**, in section 6.7's shape: the capture script, kept outside the repository, was run
on the round's base before the change and on the branch after it — light and dark, Cards, Ledger
and Panels, 1440×900, reduced motion, axe over the whole document: the item page loaded (with
the chart, and once more with an answered offer hint), its loading state, an item that cannot
be read, a page whose regions failed, an item with unknown prices; the market home with results
and the Ammo table, with no results, with a failed search, with an empty table and with a failed
tables read — 48 screens before and 72 after, zero serious or critical violations on every
screen of both runs. Two screens of the after run are labelled in the script's summary as
supplied by the script: the answered offer hint (the e2e feed's trades are two days old, so the
route answers no margin; the figures are the fixture's own) and the priced Ammo table (the e2e
catalogue prices none of its members; the figures are the recorded Jagex page's).

### 6.16 Methods and Guides

Slice 6 (`/methods`, `/guides`) was built on sections 1 to 4 and on the parts of 6.9 to 6.15,
as the slices before it. Both pages compose the shared parts, their stylesheets keep only
layout, and every answer belongs to one request and is shown only under it. What follows
records what the slice decided where the direction left a choice. It folds in what #461
asked: the after-tax economics the route already computes.

**Methods (`/methods`)**

- **The header** is the shared `PageHeader`: the title, the subtitle "Every method's profit an
  hour after tax, beside the wiki's own figure.", the wiki attribution line, and under them
  the `meta` row: the harvest's stamp as the one age chip ("Wiki methods · Live · updated
  09:41", amber when stale or failed), the page chip for the guide prices (the profits are
  computed from them, as High Alch's are), and the count ("25 methods", "N methods match the
  current filters", "Loading methods…") as a live region. "Harvest from wiki" is the header's
  action — an outline button with the refresh glyph — offered once on a screen (6.14's rule
  for Shop Deals): with nothing yet the empty state carries it, and a failed harvest is the
  red plate whose Retry is the one way. "Last harvested: …" is gone: the chip says it.
- **The harvest's states are the shared ones.** A running harvest is a `Note` with the
  shared spinner ("Harvesting wiki methods… wiki recipes (12 imported)") carrying a small
  Refresh list; a failed one is the red plate; the last run's outcome is read on mount; and
  the list is read again from its first page, once, when a harvest this page follows ends.
- **The list is the shared `DataTable`**, cards in Cards, the table in Ledger and Panels,
  with the Table | Cards switch, twenty rows to a page — a Previous / Next pager of the small
  shared button with "Showing 1–20 of 204 methods" between — that scroll with the page.
- **The columns** are Method, Source, Profit / hour after tax (gp), Profit / hour (gp), Wiki
  stated / hour (gp), Profit / iteration (gp), XP / hour and Access. Each gp header carries
  its unit and the cell the bare compact figure. A live profit is a signed `Money` in the
  colour of its sign; **the wiki's stated figure is the wiki's claim, in the plain ink** — a
  figure the page did not compute is never coloured as a gain or a loss — with its kind in
  the header, and the em dash where the wiki states none. **The after-tax figures stand
  beside the before-tax ones** (#461); in a card the after-tax profit per hour is the
  emphasis figure, and the source, both hourly figures, the stated figure, the per-iteration
  profit, XP and access follow as a receipt.
- **The name is the method's wiki link** when it cites a page, as an item row's is (6.11),
  and the link is the target, not the row; the row's own button ("Open this method",
  described by the name and its skill) opens the method. The name and the skill `Badge` sit
  in one wrapping row, so a long name keeps its line in a card and the badge drops under it.
  **The source badge is neutral** for a built-in method, a wiki recipe and a wiki guide —
  where a method comes from is a fact — **and gold for the player's own**, the one that is
  theirs (6.10's rule). Access (Members, F2P) is plain ink: a fact, not a meaning.
- **Sorting is the table's own, by one key.** The route takes one `sort` and honours
  `direction`, so the table sorts by one key (`maxSortKeys={1}`): profit per hour, profit
  per iteration, XP per hour or name — a click reverses, a third returns to the route's
  ranking. The old toolbar's Sort by select and Desc | Asc toggle went with it. **The
  after-tax columns are not sortable**: the route has no after-tax sort key, and a header
  that promised one would sort by another figure. An after-tax sort waits for the route.
- **Filters** are the Screener's (6.4): the `Field`s at the small size on `.ds-toolbar` in a
  `Panel` named Filters — Search methods, Source (All sources, Built-in, From the wiki,
  Mine), Skill (Gathering sent as the route's `category`), Members — with Clear filters.
- **Every state is the shared one**: the table's own skeleton; with filters that hide
  everything, "No methods match these filters" with Clear filters; with the wiki source
  chosen and nothing harvested, "No wiki methods yet" with Harvest from wiki; with nothing
  at all, "No methods yet" with the same; a failed read, the red plate with Retry, never
  "no methods".
- **The compare panel is a `Section` titled Compare whose open tabs are `Tabs`**
  (controlled: the page keeps the open methods, at most eight, the least recently activated
  evicted). **It pins to the foot of the window while any tab is open.** The region comes
  after the list in the flow and takes `position: sticky` at the bottom, so opening a method
  never moves the row that was clicked, and the list goes on scrolling above it — 58vh at
  most (`--methods-compare-height`). With nothing open it is an ordinary region under the
  list that teaches what it is for, and it waits until the list has something to open: an
  empty or failed list teaches once, in its own state. The side-by-side panes the page had
  were set aside: with the table's columns the list needs the whole width, and a pane that
  pushed the list down on every open would have been worse than a band over its foot.
- **One Close button, in the panel's head, for the active tab.** A close control inside a
  tab would be a control in a control — the old pane's `nested-interactive` violation — and
  the shared tabs are an underline, with no room for one. The head carries the count as a
  `Badge` ("2 open") beside it. The arrow keys, Home and End roam the tabs (the shared
  `Tabs`); Escape inside the panel closes the active tab and hands the seat, and the focus,
  to the neighbour that slides into its slot; the share dialog takes Escape first.
- **An open tab takes the list's fresh copy** each time the list answers (its prices), in
  the request's own callback; a method no longer on the current page keeps what was last
  known.
- **The detail**: the name as an `h4` (under the panel's `h3`); the skill, intensity, access
  and source as badges; **the wiki link in the header as an outline button** ("View on
  wiki", `.ds-btn` on a link, 6.9). Then the description and **a strip of six `Stat`s** —
  profit per hour after tax, the wiki's profit per hour, profit per hour before tax, tax per
  iteration, profit per iteration, XP per hour — each saying its kind: the `live-computed`
  and `wiki-stated` chips on the two headline figures, words on the rest ("after tax · +445
  gp before tax", "none: every output is exempt", "built-in rate · 250 per hour"). The live
  figures' age is the page's guide-prices chip, the wiki's the harvest chip's. Every figure
  is the route's own, never recomputed.
- **Inputs and outputs are the shared table in the page's order**, with a `tfoot` of totals
  (`DataTable`'s `footer`): the item (its wiki link), the quantity, the unit price and the
  total; the outputs add each line's **tax and total after tax**, and their total row reads
  gross / tax / after tax, so the row's three figures add up. The figures are in full: a
  player checks a line's exact price. **An exempt line's tax is a real 0** (sold under 50
  gp, or a bond); **an unpriced line's tax and after-tax total are unknown** — the route
  answers 0 there, which means "none worked out", not "none owed"; and an answer without the
  after-tax fields at all leaves every after-tax cell unknown, never the before-tax figure
  in its place. A method whose inputs are unpriced keeps the outputs' own tax (the outputs
  are priced) while its figures — the route's — stay the em dash.
- **The old arithmetic rows are gone** ("Σ outputs − Σ inputs = profit per iteration…"): the
  tiles carry the answers and the tables' totals the sums, so the sentence said what two
  other parts already said.
- **Requirements are the shared chips** (`RequirementChips`): one neutral badge per
  requirement, its type and its label, the label the requirement's wiki link when the API
  resolved one.
- **The actions** are the one button family: Duplicate to My Methods (the detail's one
  primary, with the shared spinner while it works), Share, and Edit in My Methods (a link
  shaped as a button, for the player's own methods). **Share is the shared `ShareLinkDialog`**,
  named for the method, in a field with Copy: the page's own share box, and its copy of the
  clipboard helper, went with it. The outcome of an action is said where it happened, the
  status or alert line under the detail's actions.
- **The deep link** `/methods?method=<id>` is asked once per id and opens the method as the
  active tab even off the page; an id that is not a whole positive number is "Method not
  found." without a request, and a method that cannot be read is the red plate with Retry.

**Guides (`/guides`)**

- **The header** is the shared `PageHeader`: the title, the subtitle "The RuneScape Wiki's
  money-making guides, with the profit each states an hour.", the wiki attribution line, and
  the `meta` row: the sync's stamp as the chip ("Wiki guides") and the count ("N money-making
  guides", "N guides match the current filters", "Loading guides…"). "Sync from wiki" is the
  header's action, offered once on a screen by 6.14's rule; a running sync is a `Note`
  ("Syncing guides from runescape.wiki… 120 of 240"), a failed one the red plate with Retry.
  "Last synced: …" is gone.
- **The list is the shared `DataTable`**: the guide (its wiki link, with its category badge
  beside the name), Access (Members, Free, the em dash when the wiki states neither) and
  Wiki stated / hour (gp), the emphasis figure of a card. **"modified" is the warning
  `Badge`** — the guide differs from the wiki now, and nothing contradicts the wiki without
  saying so — **and "copy" the gold one**: the player's own.
- **The order is one select in the toolbar, not the table's headers.** The route names two
  orders and takes no direction (name A to Z, the stated profit high to low): a header that
  offered "descending, then ascending" would promise a reversal the route cannot make. So
  "Order" is a `Select` (Profit (high to low), Name (A to Z)) and the table carries no sort
  controls. A reversible sort waits for the route. The shared table keeps its toolbar on
  that page for the view switch: before this slice a table that did not sort drew no toolbar
  at all.
- **The address names the open guide.** Picking a guide writes `?guide=<id>`; deleting the
  copy clears it; a refresh keeps it. This is the one change of behaviour the slice made
  beyond the look: the read of the open guide is keyed by the address, as the item page's
  is (6.15), so nothing sets it from an effect. An id that is not a whole positive number
  is "Guide not found." without a request; a guide that cannot be read is the red plate
  with Retry, and the page stands.
- **The reading pane is a `Section` beside the list** (`fill` and `scroll`), staying in view
  while the list scrolls past it, as tall as the window allows. With nothing picked it is
  the empty state that teaches the pick; it waits until the list has a guide to pick. **The
  open guide**: the name as an `h3`; its category, access and badges; **the age of its own
  wiki page as a chip** ("Wiki page · Live · updated 09:41"); **the wiki link in the header
  as an outline button**; one `Stat` — the stated profit per hour with the `wiki-stated`
  chip and "the wiki's own prices, as the page states them"; the requirement chips; the
  description; and the actions: Edit, Refresh from wiki, Reset to original (a modified wiki
  guide), Duplicate, and Delete (a copy; quiet here, the red is `ConfirmModal`'s).
- **The editor is the shared dialog** (`Modal size="lg"`, "Edit guide"), as My Methods' is
  (6.11): the name (required, said in the field), the category, members, **the stated
  profit through the shared `MoneyInput`** — `1.5m` is accepted, and the figure is sent as
  a number — the description, and the requirements as rows of the small text controls under
  a `Fieldset` whose action adds one. The one primary action, Save changes, is in the
  footer and reaches the form by its id. **A failed save is the red plate inside the
  dialog, with Retry; the edit is kept.** A saved edit replaces the guide in the pane and
  in its list card, and "Guide updated." is said in the pane.
- **Filters** are Search guides and Category (the categories seen so far), with Clear
  filters. A failed read is the red plate with Retry, never "no guides"; with nothing yet,
  "No guides yet" carries Sync from wiki, and a read never starts one.

**The three layouts**

- **Cards** (the default): the base composition of both pages — the list a card grid, the
  compare panel a card that rises a level (the raised shadow) while it is pinned, the
  reading pane a card.
- **Ledger** (`layouts/ledger/methods.css`, `layouts/ledger/guides.css`): 8px gaps; the
  pinned compare sheet settles a step from the foot, flat like every sheet; **the detail's
  six figures are one band** of two-line stats (11rem tiles, as many as fit), so the tables
  under them stay in view. The reading pane is a flat sheet.
- **Panels** (`layouts/panels/methods.css`, `layouts/panels/guides.css`): 20px gaps; **the
  compare panel's tiles lie flat on it as tinted plates**, as High Alch's rune strip does on
  its panel, and so does the stated figure's tile on the reading pane.

**What the slice retired.** `pages/Methods.js`'s own copy of the clipboard helper and its
share box (the shared `ShareLinkDialog`); the hand-drawn method rows (the source dot, "IN … →
OUT …"), the toolbar's Sort by select and Desc | Asc toggle, the tab rail with a close
control inside each tab, the hand-drawn io tables with their gold-tick eyebrows, the
arithmetic rows, the page's own badges and buttons; Guides' hand-drawn cards with their
`wiki ↗` link and badges, the hand-drawn detail with its gold hairline, and the inline edit
form (the shared dialog). With them went `styles/Guides.css`'s bare `.badge` rules, which is
why `componentStyles.test.js` keeps its guard.

**Found and left open.**

- **The methods route has no after-tax sort key** (`sort` is `profit_hr`, `profit_iter`,
  `xp_hr` or `name`, by the before-tax figures), so the after-tax columns stand beside the
  sortable ones unsorted; and the default ranking is the before-tax profit's, which a taxed
  method may not share with a neighbour after tax.
- **The guides route takes no `direction`**, so its table has no sort controls and the
  order is the toolbar's select.
- **The route's `taxPerIteration` is null whenever any price is missing**, even when every
  output is priced and its tax is worked out; the tiles show the route's figure (the em
  dash) and the outputs table the lines' own tax (26 gp). Both are true; a route that
  answered the outputs' tax whatever the inputs would let the two agree.
- **`toSharePayload` is written twice** (`pages/Methods.js` and `pages/MyMethods.js`): the
  same ten lines. Extracting it is a refactor of My Methods, which this slice does not
  touch.
- **The compare panel is not a drawer.** The page plan called it one; the shared
  `DetailDrawer` is an item's (sprite, stat rows, the chart) and closes on a click outside,
  which would have ended the compare on the second row clicked. The pinned panel keeps the
  compare.

**Evidence**, in section 6.7's shape: the capture script, kept outside the repository, was
run on the round's base before the change and on the branch after it — light and dark, Cards,
Ledger and Panels, 1440×900, reduced motion, axe over the whole document: each page's loaded
list in both arrangements, the compare panel open with two tabs, the reading pane with a
guide open, the editor dialog, and each page's empty and error states — 54 screens before and
66 after, zero serious or critical violations on every screen of the after run (the before
run's six were all the old compare pane's `nested-interactive`, and a `color-contrast` in
dark). The guide rows and the harvest and sync stamps are supplied by the script (the e2e
feed's sync answers an empty guide index), shaped as the services store them.

### 6.17 The Trades page

`/trades` (issue #236) was built on master, ahead of the stack of slices 5 to 12, from the
parts that exist there: `PageHeader`, `Section`, `Stat` on the stat strip, the `FormControls`
toolbar, `DataTable`, `Money`, `Badge`, `Note`, `Modal` / `ConfirmModal`, `ItemPicker` and the
shared states. The backend's trade log was already served (`routes/trades.js`); the page
consumes it as it is, with one additive field (below). `Trades.js` is clean under
`react-hooks/set-state-in-effect`. What follows records what the slice decided where this
document left a choice.

- **The question and the group.** The page answers "what have I bought and sold?" — the
  vision's third question — so it joins **Yours** after Collections (Saved, Frequent,
  Collections, Trades), with a new icon of the set, `SwapIcon`. The Portfolio page, when it
  comes, sits beside it.
- **The header** is the title, the subtitle "Every Grand Exchange buy and sell you record, at
  the prices you entered." (every figure on the page is the player's own, and the subtitle
  says so) and the count as a live region: "13 trades", "2 trades match the current filters",
  nothing while loading or after a failed read (an error is not "0 trades"). It carries no
  licence line: nothing on the page is wiki-derived (the item links and sprites are the
  catalogue's, as on Saved). Its actions are **Export CSV** (an outline button,
  `DownloadIcon`) and **Add trade** (the page's one primary). With no trade and no filter the
  empty state carries **Add trade** itself and the header offers neither: an export of
  nothing has nothing to take, and a view keeps one primary button.
- **The strip is two `Stat`s on `.stat-strip`**: **Bought** and **Sold**, the coins the
  loaded buys took out and the loaded sells brought in, unsigned `Money`, each with how many
  of its side ("6 buys"). Cash moved is not profit, so no figure in it wears a colour (the
  Portfolio computes profit, with the tax and the cost basis). The strip sums the rows on
  screen: when more of the log remains it says which trades it summed ("6 buys in the 200
  newest trades"). It is `SkeletonStats` until the first answer, dashes with "Not loaded"
  after a failure (the page keeps its shape through a Retry), and absent with no trade and no
  filter.
- **The filters are the API's**: an item (as `api_item_id`) and an inclusive From/To of days
  (date-only `from`/`to`; the server covers the whole `to` day). The API has no side filter,
  so the page has none. They sit in a `Section` titled Filters as the `Field`s at the small
  size on `.ds-toolbar`. The item is a read-only field with a **Choose…** action (the shared
  field-with-action pattern) that opens the shared `ItemPicker` in a dialog — the picker the
  form uses too, so choosing an item always works one way; its search field takes the focus
  when the dialog opens. From and To are the shared text control at its native date type:
  its value is the ISO day the server takes, and the browser shows it in the player's own
  format. **Clear filters** shows while a filter stands and there are rows (or after an
  error), and moves into the empty state when the filters match nothing. A To before its From
  stays in its field with "To must be on or after From." and is never sent: the list keeps
  answering the last valid filters.
- **The list is the shared `DataTable` in the log's own order**, newest first as the server
  serves it, with no sort controls (`sortable={false}`): a sort over part of a long log would
  lie. Its toolbar gained the right to exist without sorting, for its summary ("Newest
  first") and the Table | Cards switch — the one change this slice made to a shared part.
- **The columns** are Item (the sprite and the name, a link to the wiki page the server
  resolved from the catalogue, plain text when it holds no such id), Side (a neutral `Badge`:
  a buy and a sell are facts, not meaning), Quantity, Price each (gp), Total (gp) — the
  emphasis figure of a card — Traded and Note (one line in the table, the whole note under
  the pointer), then the actions. Every gp header carries its unit and the cell the bare
  compact figure. The Traded cell is the day and time in the app's one format; a day recorded
  without a time says the day alone. Each row's buttons are named for the trade ("Edit the
  buy of 2 × Abyssal whip on Dec 20, 2026, 2:30 PM"), so same-named trades are told apart.
- **Loading in chunks** follows 6.14: chunks of 200 as the sentinel comes into view, a failed
  later chunk the list's own failure under the rows with its Retry, only a failed first chunk
  the page's. After a change is saved the list is read again from its first chunk and the
  rows on screen stay, marked busy, until the new answer lands.
- **A row whose date the app cannot read** (written before the strict grammar; the server
  flags it `traded_at_iso: false`) shows the spelling it was given with a warning `Badge`,
  "Unreadable date", and a `Note` under the filters says what that means: without a date
  filter such rows sit at the end of the list and no date filter can find them — open one and
  save it to fix the date; with one they are left out of the list and of the CSV, and the
  note says how many (`non_iso_count`).
- **The form is a dialog** (`Modal size="lg"`, `SwapIcon`, "Add trade" or "Edit trade") on
  the shared controls: **Item** (required; a read-only field showing the chosen item, its
  sprite in the control's icon slot, with a **Choose… / Change** action; the picker opens
  alone in the dialog while it is open, so the dialog never holds both, and its Cancel
  returns to the form with the trade as it was), **Side** (Buy / Sell), **Quantity** and
  **Price each (gp)** (the shared `MoneyInput`: `500k`, `2.5m`, `1b`), **Traded on**
  (required, the native date control) and **Time** (optional: "Leave the time empty to record
  the day only"), and **Note** (optional). Required fields carry the asterisk for the eye
  (6.10). Under them the **Total** as one line — a `Stat` laid out as a row — with the gold
  `user-entered` chip naming its kind. A new trade starts at now on the player's clock,
  buying one.
- **The time is the player's own.** A day with a time is sent as `YYYY-MM-DDTHH:MM:00`, a
  zoneless instant the app reads as local time everywhere (the portfolio's replay,
  `Date.parse`); a day alone as `YYYY-MM-DD`. A trade therefore stays on the day the player
  chose, which is the day a date filter finds it on. Opening a trade whose stored spelling is
  older reads it the way the browser does, so saving it writes the grammar the server filters
  by.
- **Validation messages say what to do**, where the server's would only say what it refused:
  "Choose an item from the catalogue." (also for a stored id that is not a number), "Enter
  how many were traded.", "Quantity must be a whole number.", "Quantity must be 1 or more.",
  "Quantity must be at most 1,000,000,000.", "Enter the price paid for each one.", "The price
  must be more than 0 gp.", "The price must be at most 1,000,000,000 gp.", "Quantity × price
  is too large a total." (the server's own pair rule), "Choose the day the trade happened."
  Text that is not money is the control's own message (6.3). A refused save focuses the
  first field to fix. The save sends the whole record in the server's shape, with a numeric
  `api_item_id`; a failed save is an `ErrorState` inside the dialog with Retry, the edit kept.
- **Delete asks first** (6.11): `ConfirmModal`, "Delete this trade?", "Buy 4 × Iron arrow for
  10,000 gp on Jan 15, 2026, 9:30 AM. This cannot be undone.", **Delete trade** in red, the
  focus on Cancel.
- **Export CSV is the server's file**: `GET /api/trades/export` with the list's own filters,
  read as a Blob and handed to the browser as `trades.csv` (`downloadBlob`). When its
  `X-Trades-Excluded-Non-Iso` header says a date filter dropped rows, the status line says so
  rather than a quietly shorter file.
- **A success is the status line under the header** ("Recorded the buy of 4 × Iron arrow on
  Jan 15, 2026, 9:30 AM.").
- **The one backend change**: each listed trade carries `wiki_url`, resolved from the warm
  catalogue by its canonical item id as the saved, frequent and collection lists answer it
  (`getItemIndexCached`, never a fetch; null while the catalogue is cold or holds no such
  id). Goal 3 asks for the link; `tradesListLinks.test.js` pins it.
- **The three layouts.** Cards is the base composition: the strip bare, the filters a Card,
  the list a card grid, the regions a column 16px apart. Ledger sits the regions edge to edge
  at 8px gaps, each tile of the strip filling its half of the band
  (`layouts/ledger/trades.css`). Panels frames the strip as the page's one summary panel,
  its tiles lying flat on it as tinted plates, and spreads the regions at 20px gaps
  (`layouts/panels/trades.css`).

**Evidence**, in section 6.7's shape: the capture script, kept outside the repository, drove
headless Chromium at 1440×900 against the e2e backend and Vite, with reduced motion and the
wiki's sprites refused (the app's own letter tile stands in): light and dark, Cards, Ledger
and Panels, the page's loaded list, the filter's picker, the add dialog empty, with its
picker, filled and refused, the edit dialog, the delete confirmation, the filters in use,
the error and the empty states — 27 screens, axe over the whole document, zero serious or
critical violations on every one.

### 6.18 The Screener's movers, anomalies and signals

Slice 6b (`/screener`) was built on slice 6's tree, on sections 1 to 4 and the parts of 6.9 to
6.16. It folds into the page the second slice composed (6.4, 6.5) what the backend already
served and the page did not show (#462): the summary's movers and volume anomalies, and every
row's signals with the filter the route takes for them. What follows records what the slice
decided where the direction left a choice.

**Where the three lists sit**

- **A band of three `Panel`s after the pulse row** — Guide price movers, Live trade movers,
  Volume anomalies — the same DOM in every layout, between Most traded and Potential deals and
  the filters: what is trading and what is cheap, then what is moving, then the tool. *Set
  aside:* the band ahead of the pulse row (the subtitle's own order) — in Panels it would leave
  the indexes alone in a third of a row and gains nothing in height; one panel with the three
  lists as `Tabs` — it keeps a row only by hiding two lists in three; and absorbing the lists
  into the free space under the two pulse panels in Panels — the third list is then alone on
  its row, or has to flow across the width.
- **Three columns from 80rem**, on the page grid's own gaps (16px in Cards, 20px in Panels,
  8px in Ledger). **Between 60rem and 80rem two columns**, the third list taking the whole row
  with its rows in two columns (a rule above the list starts both columns on one line); one
  column below 60rem.
- **Five entries a list**, the count the pulse panels show, of the ten the summary serves:
  these lists are a glance at what is moving, and the screener beneath is the whole market. A
  way to see all ten is left open.
- **The panels of a band stretch to the tallest**, so a row of three keeps one foot; what makes
  one taller is an empty state, which has more air than five rows.

**A mover reads as a ranked row** (`RankedList`, `components/RankedList.js`)

- **Rows, not pills.** A pill names one item and one figure (6.3); a mover carries the figure
  the list ranks by and the one that explains it, and aligned columns let the eye run down a
  ranked list. The row is a link to the item's page (`/search?item=<id>`, the address naming
  it): the name at the left in the row-link language's dotted underline, the leading figure and
  the supporting one at the right in the mono face, a hairline between rows, the row's wash
  under the pointer. *Set aside:* pills with two figures — one to a line in a third of the
  width, and ragged; and the shared `DataTable` inside a panel — a header row and 35px rows do
  not fit three columns wide, and the caption under the title says what a header would.
- **What a row shows.** A guide-price mover: the move as a `Change` (`-40.0%`), then the
  window's first and latest price as `Money`, the unit once (`100 → 60 gp`). A live trade
  mover: the 5-minute against the 1-hour average as a `Change`, then the two averages. A volume
  anomaly: how many times the usual hour (`5.23×`, the plain figure in the mono face), then the
  hour's trades against the stored hourly equivalent (`47 vs 8.99 an hour`). **A caption says
  what the two figures are**, one line under the title: "First to latest stored guide price",
  "1-hour to 5-minute average", "Last hour's trades vs the usual hour" — worded to fit one line
  beside the chip, so the three heads stay level.
- **The row's tooltip is its figures in full**, with their kind and age: `Headless shaft: 100 gp
  on 14 Dec to 60 gp on 19 Dec — -40.0% over 6 stored days. Guide price (daily, stored).` The
  window's length lives here, where it is exact for the item: it does not fit a row, and a
  legend stating one window would be wrong for the item whose stored history is shorter.
- **The row's accessible name is its visible text, as words.** The parts are separated by real
  spaces (a flex row does not render them), the arrow is hidden from assistive technology and
  "to" is spoken in its place, as the Calculators' operators are (6.12): `Headless shaft -40.0%
  100 to 60 gp`. An `aria-label` sentence was built first and set aside: axe's
  `label-content-name-mismatch` (serious) — the visible text must be part of the name (WCAG
  2.5.3).
- **A panel's caption is a shared prop now** (`caption` on `Panel`, `Card` and `Section`): one
  quiet line under the title, inside the head, never part of the heading's name.

**The age chip in every list's head**

- **Every list panel carries the shared chip** (6.2): `Live · updated 13:43`, `Stale · 2
  days`, `No data yet`. The "Data since …" caption under the pulse panels is retired: it named
  the last snapshot as "since" (6.8), it said one moment in a second grammar beside the chips,
  and it could not age the live lists.
- **The chip ages the figure a list ranks by**: the stored lists by the summary's `refresh`
  (the last snapshot), a live list by the oldest of its leading figures' own times (the feed's
  block time). Each supporting figure's age is in the row's tooltip. A list with nothing to
  age carries no chip.
- **While a list loads the chip's shape holds its place** (`DataStatusPlaceholder`: the chip's
  skeleton with no status of its own, since the list's loading status already speaks), so the
  chip lands without a jump.

**Signals on every row** (`SignalBadges`, `components/SignalBadges.js`)

- **The Signals column closes the table** — a text column, and no sort key, because the route
  has none. In a card it is the receipt's last line, its badges ending at the right edge as the
  figures above them do.
- **A row's signals are neutral `Badge`s**, in the service's order. *Set aside:* tone-coded
  badges (surge green, dump red, thin a warning) — the row's own `Change`s already carry the up
  and the down in colour and a second colour would only repeat them, and which signals are
  risks and which are opportunities is a meaning the route does not state.
- **A badge is the gold `Badge` while its label is chosen in the Signal filter** — the app's
  selected state (6.10) — so every row says why it is in the list, and turns neutral again when
  the filter clears.
- **"None"**, in the muted ink, for a row with nothing flagged: a known state, not an unknown
  figure. The em dash is for an answer that carries no signals at all.
- **The badge's tooltip is the signal in full**, on its list item (the shared `Badge` takes no
  attribute beyond its variant): `Surge — +21.5% against the 7-day average, flagged from 10%.
  Stored daily history, as of 19 Dec.` **The drawer says the same**, a stat row per signal
  after the row's figures — the keyboard's way to what a tooltip tells the pointer.
- **The thresholds are the server's, and the frontend's words state none.** A chip's `title` is
  one sentence on what the signal means, without a number; the figure and the threshold that
  triggered a badge come with the row. Copy that named a threshold would go stale the day the
  service tuned one.

**The Signal filter**

- **The labels come from the server.** The screener's answer gained one additive field,
  `signal_labels`: the labels `signal=` accepts, in the service's order, on every answer with
  or without rows. It is the smallest change that lets a screen offer exactly what this server
  filters by — no new route, and no module shared by the build for a list the route already
  keeps. The frontend's `marketSignals.js` holds only the words (a label's name, a sentence on
  what it means, and what a signal says in full). A label the words have not met still renders,
  as its own name, and is asked for; an answer without the field offers no filter.
- **The chips are the shared press-`Chip` on one labelled row of the toolbar** — the small
  control's height, as the fields above them — through `Fieldset`'s `inline`: the label leads
  the row instead of standing over it, as the sort row's "Sort by" leads its chips. The label
  is "Signals (any chosen)": the route's OR, said once, with no hint line to cost height. *Set
  aside:* a dropdown multi-select, one 28px control in the row of fields — it would save the
  toolbar's second row, about 40px, and hide the seven signals this page is introducing behind
  a click, and it needs a popover part of its own (dismiss, focus, keyboard); and a native
  multiple select — a list box has no place in a dense toolbar.
- **The request** carries the chosen labels comma separated in the server's order
  (`signal=surge,dump`), however they were pressed. A chip pressed again lets go of its label;
  Clear filters clears them with the rest; and the chips stay through a re-query, so the
  control just used does not jump.
- **Loading and failure.** Until the first answer has named the labels the row shows its shape
  (four chip skeletons under the label, saying "Loading signals"); after a first load that
  failed it draws nothing until the Retry's answer names them — never a control that cannot
  work.
- **An empty result teaches its own way out.** With a signal chosen and no other filter, "No
  items carry these signals" with one Clear filters; with other limits too, the filters' own
  wording stands. The count stays the table's own ("2 items match the current filters").

**The states**

- **Loading** is the shape of five rows a list — a sprite, a name, two figures — with the
  caption and the chip's shape in place. **Empty**: each list says what it waits for and what
  unlocks it, in the wording the pulse panels use ("…a couple of days of guide prices…", "…a
  few days of snapshots. Keep the app running."), and carries no chip. **A failed summary** is
  the one error plate with Retry beside the pulse panels, as before: the band draws nothing,
  and the results table stands untouched beneath it.
- **A figure the summary lacks is the em dash** (`— → 85k gp`, `— vs — an hour`), never 0.

**The three layouts**

- **Cards** (the default, `Screener.css`): the band in three columns at the page's 16px; the
  list a card grid whose receipt closes with Signals.
- **Ledger** (`layouts/ledger/screener.css`, `ranked-list.css`, `surfaces.css`): 8px gaps;
  **a ranked row is 24px** where it is 28px elsewhere, the step the table takes; **an empty
  state in a panel takes the sheet's air** (half), as the Ledger sheet's does.
- **Panels** (`layouts/panels/screener.css`): the band is a second row of three on the page
  grid's own columns and 20px gaps, its panels lining up with the row above.

**What it costs, said plainly.** At 1440×900 the first result sits 884px down in Cards, 972 in
Ledger and 1090 in Panels with the three lists filled (622, 730 and 835 before the slice), and
about 55px lower while one list is empty: the summary now fills the first screen in every
layout, and the toolbar — the fields, the Signal chips and the sort row in Cards — is what
that screen ends on. The lists are the page's first purpose (the vision's market overview),
and five lists do not fit above a table in 900px; what would keep the table on the first
screen (tabs, a dropdown, fewer entries, a collapsible overview) each hides or shrinks
something this slice was asked to show.

**What the slice retired.** The "Data since …" caption; the filters toolbar's single row; the
table's last figure column being its last.

**The parts the slice added** (for the slices after it): `RankedList` (with `FromTo`),
`SignalBadges`, `MarketMovers` and `styles/MarketMovers.css`, `Panel` / `Card` / `Section`'s
`caption`, `Fieldset`'s `inline`, `DataStatusPlaceholder`, `formatDay` (`timeAgo.js`: a stored
UTC day in words, read on its own calendar), `BarsIcon`, `marketSignals.js`, the shared
`.rs-ranked-*` and `.rs-signals` styles, and the Ledger arrangement `ranked-list.css`.

**Found and left open.**

- **Only the first five of ten** of each list are shown; the summary serves ten, and a way to
  reach the rest (a link from a list to the screener, or a longer list) waits for a screen that
  has somewhere to put them.
- **A signal's explanation is a tooltip** (the chip's `title`), which a keyboard never sees; the
  drawer says every signal in full.
- **The overview is taller than a window** (above). A collapsible overview, or the Panels row
  rebalanced — its indexes panel stands 460px tall above two half-empty panels, which was so
  before this slice — is a later slice's.
- **The recorded e2e fixtures produce five of the seven signals on rows** (no item alches for a
  profit; no catalogue item's live quotes gap), and no live mover: the evidence shows those
  lists through what the fixtures can answer, and once with sample figures, labelled so.

The slice's files are clean under `react-hooks/set-state-in-effect`: the labels are kept from
the fetch's own callback, the chips' state is set by the press, and the drawer's rows are
derived in render. `pages/Screener.js` stays clean (6.4).

**Evidence**, in section 6.7's shape: the capture script, kept outside the repository, was run
on slice 6's tree (the round's base for this slice) before the change and on the branch after
it — light and dark, Cards, Ledger and Panels, 1440×900, reduced motion, axe over the whole
document. Stored history is seeded through the app's own database layer, so the real routes
compute the movers, the anomaly and the signals; item sprites are answered with a 404 so the
app's own letter tile shows. The screens: the page loaded (and once full-page), its loading
state, a failed summary with the results standing; after only: the Signal filter pressed on
Surge, a signal nothing carries, and the two live lists filled — 21 screens before and 39
after, zero serious or critical violations on every screen of both runs. The last scenario is
supplied by the script: the recorded feed holds no catalogue item with both 5-minute sides and
one hourly volume, so the live movers and four more anomalies are sample figures in the
route's own shape, and the file names say so (`screener-live-lists-sample-*`).

### 6.19 Saved, Frequent and the Watchlist

Slice 8 (`/saved`, `/frequent` and the new `/watchlist`, issue #459) was built on slice 6b's
tree, on sections 1 to 4 and the parts of 6.9 to 6.18, as the slices before it. The three
pages are the "Yours" pages — what the player keeps — and are built as one family: one shape
composed three times. Each composes the shared parts, its stylesheet keeps only layout, and
every answer belongs to one request and is shown only under it. No backend file changed: the
watchlist's contract answers everything the page shows. What follows records what the slice
decided where the direction left a choice.

**One shape for three siblings**

- **The shape, top to bottom**: the shared `PageHeader` (the title, a one-line subtitle
  saying what the page answers, the wiki attribution line, the guide-prices chip in the `meta`
  row, and at the right whatever action the page has — one primary at most); a summary strip
  where the page has a total; a filter bar where it has filters; then one `DataTable` in the
  layout's own arrangement with the Table | Cards switch. The same DOM in every layout.
  *Set aside*: the two hand-drawn lists Saved and Frequent had (rows of their own at 820px,
  each with its buttons), kept and restyled — three pages that answer one question should
  read as one family, and a row of the player's own is a row of the shared table like any
  other; and a richer page of its own for the Watchlist (a side pane, filters) — it has one
  job, the list, and a shape of its own would have made it the odd one among its siblings.
- **The list scrolls with the page** (`--data-table-max-height: none`, as My Methods does),
  and the page takes the content's whole width. *Set aside*: the market tables' frame with its
  inner scroll and 70vh cap, built for seven thousand rows; these are the player's short
  lists, and a frame inside the page that itself scrolls only hides rows.
- **Figures in full, the unit once in the header** (`1,600,000` under `Guide price (gp)`).
  *Set aside*: the compact figure of the market tables (`1.60m`) — it exists for narrow
  columns among many, and a player opens their own ledger to check an exact price; here the
  columns are few and none is narrow.
- **Every price says its kind**, in a Kind column, in the route's own words: `Guide price
  (latest)` for the exchange's latest figure, `Guide price (daily)` for the catalogue's, `No
  Grand Exchange price` for an item nothing prices, and `Not in the catalogue` for an id
  `GET /api/prices` leaves out altogether. The words are `frontend/src/priceKind.js`'s, so
  Saved, Frequent and the Watchlist cannot drift; a label the words have not met is written
  as it came. The Watchlist's is `Kind · age`, the Calculators' working-line grammar (`Guide
  price (latest) · 5 min ago`), because its route answers an age per row; Saved's and
  Frequent's route answers none, so their age is the page chip's, once. An unknown figure is
  the em dash in the muted ink with its reason beside it; a figure still out holds its shape
  (`PendingFigure`, saying "Loading" to assistive technology); a figure a failed read did not
  reach is the em dash too — never `Not in the catalogue`, which a failed read cannot know.
- **The sprite is read from the item's name** (`ItemIcon`'s `itemIconUrl`, as the collections
  rows do), and the letter tile shows when the wiki has no such file. *Set aside*: an additive
  `icon` field on the three routes — the contract answers everything else, five routers
  already carry their own copy of the catalogue's icon rule, and a sixth was not worth a
  backend change for a 24px sprite.
- **The row's controls are the small shared buttons at the trailing edge**: a text button for
  what changes the row (Edit, Pin, Edit note) and the trash glyph, named and with a tooltip,
  for what removes it — My Methods' language, which the Yours pages now share. In a card they
  are the card's foot (`DataTable`'s `actions` column: at the trailing edge of a table row,
  at the foot of a card with no label over them). *Set aside*: My Methods' receipt line
  labelled Actions (a label over buttons reads as a field); controls that appear on hover
  only (a keyboard and a touch never hover); and one kebab menu per row (three verbs behind a
  click, and a popover the design system does not have).
- **Each outcome is said once**, in the shared status line under the header (`role="status"`;
  an error is `role="alert"`), as My Methods says its own; the focus returns to the control
  an in-place edit replaced (`useEditFocus`).
- **Through a re-read the rows stay on screen** until the new answer lands: a change never
  flashes the list to its skeleton. The first read, and a retry after a failure, read as
  loading.

**Saved (`/saved`)**

- **The header** is the title, the subtitle "What the items you saved are worth, side by
  side, at guide prices.", the wiki attribution line and the page chip ("Guide prices", as
  High Alch's); **Export items** is its action, the outline button the page plan asked for.
  With nothing saved the header offers nothing: the empty state carries the one action.
- **The summary is a strip of three `Stat`s**: Items (the rows the filter shows, and in its
  hint the scope — "in every group", "ungrouped", "in Gear"), Priced (how many of them have a
  price, and in its hint how many do not), and the Guide price total — the sum of the priced
  rows' line totals, in the sheen (a total the player owns), in a live region so it is heard
  to move when the filter changes. *Set aside*: the total in the header row, where the page
  had it — the direction's header holds the title and the page's actions (4.2), and a figure
  belongs to the body's summary; and two tiles (Items and the total) — two stretch to half
  the width each, and the third answers the question a total alone raises: is it complete?
  An item with no price is left out of the total, and the strip says how many.
- **The group filter is a row of press-chips with their counts** (`Chip`s on the shared
  toolbar in a `Panel` named Filters, the `Fieldset` labelled "Filter by group", as the select
  it replaces was named): All, Ungrouped when there are ungrouped rows, then each group —
  every group visible at once, each with its count, one click to switch. *Set aside*: the
  select (the groups hidden behind a click, no counts); and the page plan's "the group heading
  as a panel head" — a table per group gives every group its own sort and its own switch, and
  fixes the order between groups.
- **The columns** are Item (the sprite and the name, its wiki link as before), Qty, Group
  (`None` in the muted ink for no group: a known empty, not an unknown), Guide price (gp),
  Kind, Line total (gp) and the actions. In a card the line total leads and the rest follow.
  Sorting is the table's own, in memory, opening on the route's order (by group, ungrouped
  last).
- **Edit changes the row's quantity and group in place**: its Qty and Group cells become a
  `Field` each (the small number control, and the group field with the existing groups as its
  suggestions), the actions hold Save and Cancel; Enter saves, Escape leaves, and the focus
  returns to the row's Edit button. The page plan asked for a quantity `MoneyInput`: *set
  aside* — a quantity is not money, and that control's messages and short forms speak of gp.
  Before this slice the quantity could only be set when an item was saved.
- **Delete asks first** (`ConfirmModal`, naming the item), as before.
- **The states**: the table's own skeleton while the list loads; `SkeletonStats` and each
  cell's `PendingFigure` while the prices are out; a failed price request keeps the list with
  one `ErrorState` and Retry and the strip's dashes; a failed list is the red plate with
  Retry, never "No saved items yet"; the empty state teaches "Search items".

**Frequent (`/frequent`)**

- **The header** is the title, the subtitle "The items you looked at most recently, ready to
  open again, with pinned ones first.", the wiki attribution line and the chip; **Clear
  unpinned** is its action while there are unpinned items, behind `ConfirmModal`. The route
  (`DELETE /api/frequent_items`) had answered it all along and the page plan asked for it;
  the page had no way to reach it.
- **Each row now shows its guide price with its kind**, asked once with every id. Before this
  slice the page showed no figure; the page plan called it "the same table".
- **A pinned item carries the gold `Pinned` badge** beside its name (the player's own choice:
  the colour of a selection, 6.10's rule) and stays at the top. **The order is the page's
  own** — pinned, then the most recent — so the table does not sort. *Set aside*: a Pinned
  column to serve as the default sort key — it would spend a column on a glyph so that a sort
  chip could read, for a list nobody sorts.
- **"Last viewed" is the shared clock** (`14:35` today, `16 Dec, 09:05` before) with the full
  moment as its tooltip, and the stored time is read as the UTC it is (`dateTime.js`'s
  `fromStoredUtc`): SQLite's `CURRENT_TIMESTAMP` carries no zone, and `new Date` read it as
  the player's local time, which had the moment off by the zone's offset. This is a
  correctness fix, not a look.
- **Pin and Unpin keep their names** and the button says which it will do; it carries no
  pressed state ("Unpin, pressed" would say it two ways). A change is written into the list
  on screen. The empty state teaches "Search items".

**The Watchlist (`/watchlist`)**

- **The contract is `routes/watchlist.js`'s, unchanged**: `GET /api/watchlist` answers the
  rows in the player's order with a note each, a wiki URL and a price carrying its kind and
  its age (null with kind `unknown` when nothing prices the item); `POST` adds (409 for an
  item already watched, 404 for one the catalogue lacks); `PATCH /:id` sets the note or the
  position; `DELETE /:id` removes.
- **Add item is the header's one primary action**, and it opens the shared `ItemPicker` in
  the shared `Modal` ("Add to watchlist", the wide frame): search, then a row picks. It is
  offered once on a screen (6.14's rule): with nothing watched the empty state carries it and
  the header offers no second. *Set aside*: the picker always open on the page, as the market
  home's is — it pushes the list, the thing the player came for, below a search and a table
  of answers; and an inline search field above the list whose results drop down — a popover
  part the design system does not have, with a dismiss, a focus and a keyboard of its own.
- **A 409 is a friendly inline line**, the shared `Note` with a check: "Abyssal whip is
  already on your watchlist.", a status, not an error, and the search stays open. **The
  catalogue's 404 is the API's own answer** ("Item not found"), the red line inside the
  dialog; any other failure is the `ErrorState` with Retry inside it. *Set aside*: the red
  plate for a duplicate — a thing the player already has is a fact, not a failure, and red is
  for what went wrong; and a toast — it would outlive the dialog and name no item.
- **The columns** are Order, Item, Note, Price (gp), `Kind · age`, Added and the actions. The
  **name opens the item's own page** (`/search?item=<id>`) and **the wiki page is the glyph
  beside it**, an icon-only `WikiLink` through the shared guard (named for the item, padded
  to a 24px target), so the wiki is still reached at the name, where every item row reaches
  it. A href that is not a runescape.wiki page renders no glyph. This is the one place the
  siblings differ: Saved's and Frequent's names are their wiki links, as they were before
  the slice (what a row links to was kept), and their rows do not open the item page.
- **Reorder is two buttons, Move up and Move down**, the chevrons at the row's leading edge
  beside its number, disabled at the ends — a control like any other, reachable by keyboard
  and by touch, its name saying what it does ("Move Abyssal whip up"). A move swaps the row
  with its neighbour and writes positions 1 to n in the new order (only the rows whose number
  changed; the route's index on position is not unique, so no step can clash, and a list left
  half-moved by a failure is numbered whole by the next move); the list is read again after
  it, success or failure, so the screen never disagrees with the store; and the move is said
  in the status line, since a row that changes place is silent to a screen reader.
  *Set aside*: drag — HTML5 drag has no keyboard path, so the buttons were needed anyway; a
  pointer-driven drag needs a part of its own and moves rows without a control being used;
  and a drag handle beside the buttons — two ways to do one thing.
- **The note is edited in place**: the row's Edit note (Add note on a row without one) turns
  the Note cell into a `Field` labelled Note, the actions hold Save and Cancel; Enter saves,
  Escape leaves, and the focus returns to the row's button. A note the backend refuses (422)
  is said in the field and the edit is kept; a note that did not change is not sent; an
  emptied note is saved as none. A row without a note reads `No note` in the muted ink.
  *Set aside*: the note cell itself as the edit control — it would have needed a text button
  the design system does not have, and its name would have had to hold the note's own text.
- **A card of a tracked item reads in this order**: the order controls and the wiki glyph on
  one quiet line; the item (sprite and name) across the whole card; the price, its label
  above it, as the figure the card leads with; then the receipt — Note, Kind · age, Added —
  and the row's buttons at the foot. *Set aside*: the order controls at the start of the
  title's own line — the first capture showed the name squeezed to a sliver beside them
  ("Abyss / al / whip"); and the controls at the foot with the other buttons — four controls
  do not fit the narrowest card on one line. The `Kind · age` label keeps to one line (its
  spaces do not break), where the figure beside it is long.
- **Added** is the date in words (`Dec 20, 2026`, `dateTime.js`'s `formatDateLong`), the
  stored UTC time read as the instant it names.
- **The chip ages the page's figures by the oldest price on it** (`pricesFetchedAt`): among the
  priced rows a list is as fresh as its oldest figure, and when a priced figure carries no
  readable instant the list's freshness is unknown — the portfolio snapshot's rule — so the
  chip claims no age at all (`PageDataStatus` renders nothing) rather than an age only some
  figures hold. A row with no figure has nothing to age and contributes nothing.
- **The states**: the table's skeleton; the empty state "Nothing watched yet" teaching Add
  item; a failed read is the red plate with Retry, never "Nothing watched yet"; a failed
  move is the red plate above the list with Retry, which asks again.

**The three layouts**

- **Cards** (the default): the base composition of each page — its regions in a column 16px
  apart; the list a card grid.
- **Ledger** (`layouts/ledger/yours.css`): the three pages' regions sit edge to edge with 8px
  gaps; Saved's three tiles keep one band of two-line stats, each filling its third (the
  shared strip would wrap the third alone), and the table is the shared table's own density.
  The strip's rules are scoped under the page's root (`.saved-page .saved-summary`), as
  every page's strip rules are. *Found by the review of the first captures:* the band was
  first written on `.saved-summary` alone, which has the same weight as the shared strip's
  own column rule (`html[data-layout='ledger'] .stat-strip`), and the strip carries both
  classes — so whichever of the two stylesheets the browser loaded last won, and a layout's
  arrangement files are fetched on first use and injected in no fixed order: one capture
  showed the band, the next the third tile wrapped alone at half the width. `e2e/
  yours-arrangements.spec.js` now pins the computed track list at 1440×900 and forces each
  of the layout's other arrangement files last in turn (section 4.1).
- **Panels** (`layouts/panels/yours.css`): 20px gaps, as the Screener's and High Alch's; Saved's
  strip is the page's one summary panel (its own padding, border and shadow), its tiles lying
  flat on it as tinted plates, as High Alch's rune strip does. Its rules are scoped under the
  page's root for the same reason, though no shared rule of that layout touches the strip
  today. Frequent and the Watchlist have no summary of their own, so they arrange nothing
  beyond the gaps.

**What the slice retired.** Saved's hand-drawn rows, its filter plate and select, its own
buttons (Edit Group, Delete, Save, Cancel), its gold total in the header and its 820px page;
Frequent's hand-drawn rows, its pin indicator and its own Pin / Delete buttons, whose ink
failed contrast on six before-screens (axe `color-contrast`, serious, in every layout and
theme); `SkeletonList` on these pages (the component stays for Collections and Guides); and
the word "watchlist" for the Saved page, which is now the Watchlist's own.

**The parts the slice added** (for the slices after it): `DataTable`'s `actions` card role;
`.rs-row-actions`; `.rs-icon-link` and `WikiLink` passing attributes through;
`.rs-none` (a known empty); `PendingFigure`; `frontend/src/priceKind.js` (the kinds in words,
`cataloguePrice`, `watchlistPrice`, `pricesFetchedAt`); `useCataloguePrices` (a list's guide
prices, keyed by the ids); `useEditFocus`; `dateTime.js`'s `fromStoredUtc`; `EyeIcon`; and the
Ledger and Panels arrangement `yours.css`, its strip rules scoped under the page (4.1).

**Found and fixed by the review of the first captures.**

- **A page's arrangement rule must out-weigh the shared rule it overrides** (4.1, and the
  Ledger note above): Saved's band was first written at the shared strip's own weight, so it
  showed in one run and not the next. The rule is scoped under the page now and pinned by
  `e2e/yours-arrangements.spec.js`; the other pages' arrangement files were read for the same
  fault and already scope their strip rules under their page or region.

**Found and left open.**

- **No row shows a change.** The page plan asked for each saved row's "value and change";
  neither `GET /api/prices` nor `GET /api/watchlist` answers a change, and the stored daily
  history has one (the screener's 7-day deviation). A route that answered it would let both
  pages show the direction's signature figure; this slice changes no backend file, and the
  watchlist's contract answers everything else the page shows.
- **Saved's and Frequent's rows do not open the item page.** Their names are the wiki links
  they were (what a row links to was kept). A row action "Open this item", as the market
  home's tables have, would give them the Watchlist's way in; it waits for a decision on
  whether a row may carry two links and a button.
- **The watchlist route ages every price by the catalogue's fetch**, a `latest` one included,
  though the latest figures keep a read time of their own in their cache; the page shows the
  age the route answers.
- **A sprite read from the name misses** an item whose file name differs from its name, and
  the letter tile shows; the catalogue's own icon field would fix it (above).
- **A note is one line while it is edited**: a long note scrolls in the field and wraps once
  saved. A field that grows with its note waits for a second page that edits paragraphs in a
  row.

The slice's files are clean under `react-hooks/set-state-in-effect`: the list is fetched by an
effect that only sets state when its answer lands, the prices are one keyed request, and a
change's outcome is set in the handler that made it.

**Evidence**, in section 6.7's shape: the capture script, kept outside the repository, was run
on slice 6b's tree (the round's base for this slice) before the change and on the branch after
it — light and dark, Cards, Ledger and Panels, 1440×900, reduced motion, axe over the whole
document. Rows are seeded through the app's own API (and one the catalogue no longer knows
through the app's own database layer, in a capture scratch directory), so the real routes
answer the prices; item sprites are answered with a 404 so the app's own letter tile shows.
The screens: each page's empty state; each page loaded in every layout; and after only,
Saved's prices failing, its edit in place and its delete question, Frequent's clear question,
and the Watchlist's failed read, the add dialog with answers, the duplicate 409, the
catalogue's 404, the note edited in place, the remove question and a row moved — 19 screens
before (the Watchlist had none: one shows its route answering "Page not found") and 46 after.
The after run was taken again on the final tree after the Ledger fix above, the twelve Ledger
and Panels screens included, under the same names.
Before: the six Frequent screens each carried one serious `color-contrast` violation; after:
zero serious or critical violations on every screen. One after-screen is supplied by the
script and named so (`watchlist-add-item-not-found-404-*`): every item the picker finds is in
the catalogue, so the API's own 404 cannot be reached from the search, and the script answers
it in the route's shape.

### 6.20 The Collections pages

Slice 9 (`/collections`, `/collections/:id`) was built on slice 8's tree, on sections 1 to 4
and the parts of 6.9 to 6.19, as the slices before it. The two pages are the Yours family's
last members (6.19): the player's own lists, one shape composed twice. Each composes the
shared parts, its stylesheet keeps only layout, and every answer belongs to one request and is
shown only under it. One backend field was added, `items` on the collections list, because the
page's totals need the item ids the route did not answer. What follows records what the slice
decided where the direction left a choice.

**The list (`/collections`)**

- **The header** is the shared `PageHeader`: the title, the subtitle "Your items grouped into
  sets, each totalled at guide prices.", the wiki attribution line and the guide-prices chip
  in the `meta` row. **New collection** is its one primary action while there are
  collections; with none, the empty state carries it (6.14's rule). *Set aside:* keeping the
  old inline form under the header (a form that pushes the list down on every open, with no
  dialog frame for its error); and offering the action twice.
- **The list is the shared `DataTable`** in the layout's own arrangement with the
  Table | Cards switch: Collection (the folder glyph and the name, a link to the collection's
  page), Items, Notes, Total value (gp) and the row's own controls. *Set aside:* the
  hand-drawn plates the page had (a row of the player's own is a row of the shared table, and
  the plates painted their own ink, chips and buttons); and a whole-card link with a details
  button (a card here holds two buttons, and a clickable card would have swallowed them).
- **The strip is three `Stat`s**: Collections, Items (its hint the units in them) and Total
  value in the sheen, with the hint saying how many collections are not fully priced. The
  total is null while nothing is priced, so an unpriced set never reads as a real 0 gp.
  *Set aside:* two tiles (a total alone raises "is it complete?"); and the total in the
  header, where the page plan first put it (the header holds the title and the page's
  actions, 4.2).
- **One price request prices every collection.** The list route now answers each collection's
  items (their id and quantity, in the collection's order) beside the count it already had,
  and the page prices them all at once through `useCataloguePrices`, as Saved does. The key is
  the ids sorted, so a re-read or a rename never asks again. *Set aside:* a total computed by
  the route (it would need a second copy of the prices route's resolution rule, or a shared
  service extracted from it); reading each collection's own page for its items (one request
  per collection, each resolving wiki links for a total); and no total in the list at all
  (the page plan asks for the figure, and a player scanning sets wants it).
- **A collection's total is the priced rows' sum**, the em dash when nothing in it is priced,
  and the quiet line under it names the rows it leaves out ("1 item unpriced"). *Set aside:*
  counting an unpriced row as nothing without saying so (a total that looks whole); and
  colouring the figure as a loss (nothing about it is a change).
- **Create and Rename are dialogs** on the shared form controls, the name required and said
  in the field, each dialog's one primary action in its footer. *Set aside:* the old inline
  create form; and renaming in the row's title cell (a field inside an `h3` is invalid
  nesting, and a heading that becomes a form stops being a heading).
- **Delete asks first** (`ConfirmModal`, naming the collection), as before.
- **No filter.** A player's collections are few, and the table's sort finds one by name.
  *Set aside:* a search field, the shape Saved's group chips take; it would filter a list
  already short enough to read.
- **The states**: the table's own skeleton; a failed read is the red plate with Retry, never
  "No collections yet"; a failed price request keeps the list with one `ErrorState` and
  Retry, every total the em dash; the empty state teaches New collection.

**One collection (`/collections/:id`)**

- **The header** is the shared `PageHeader`, the collection's name as the page title (it is
  read from the address, so the page can be refreshed and shared), the subtitle, the wiki
  attribution line, the guide-prices chip, and the actions: Collections (back), Export and
  Add item (the last two only while the collection holds items; the empty state carries Add
  item otherwise).
- **The total is a hero `Section`**: the figure at the top of the scale in the sheen, and the
  line that qualifies it ("At guide prices, every item counted", "1 item unpriced · not
  counted in the total", "Reading guide prices…", "Prices could not be read", "No items to
  price yet"). It is a live region, so a total that changes is heard to change. *Set aside:*
  the old sticky gold plate at the foot of the page (a total that follows the scroll covers
  the rows it totals, and every page's summary belongs at its head); and a strip of four
  Stats (the total is one figure, and the counts are the Items region's badge and the rows).
- **The items are the shared `DataTable`** in the page's own order (`sortable={false}`: the
  order is the player's), under the shared `Region` ("Items", the count as its badge, the
  units as the table's summary): Order (Move up / Move down and the row's number), Item (the
  sprite and the wiki-linked name), Qty (edited in place), Unit price (gp), Kind, Subtotal
  (gp) and the row's controls (Edit, Remove). The unit is in each gp header and the cell
  carries the bare figure in full. *Set aside:* keeping the old row's fixed grid of five
  slots (one cell per thing, no header, so a stranger needed a legend).
- **A move writes the whole order** (positions 1 to n in the new order), the list is read
  again after it, success or failure, so the screen never disagrees with the store, and the
  move is said in the status line. *Set aside:* drag handles (no keyboard path; the page plan
  asked for keyboard-operable handles, which these buttons are); and writing only the changed
  rows (the route's index on position is not unique, and a whole numbering heals a list a
  failure left half moved).
- **Add item is the shared `ItemPicker` in a dialog** (`Modal size="lg"`): search, then a row
  picks the item; the chosen one shows with a quantity field and Add to collection.
  *Set aside:* the old inline search form with its results list; and a pick that adds at once
  with quantity 1 (a player adding a thousand runes would have to add and then edit).
- **The notes are a `Section` edited in place**: the note as it was written, Edit notes
  turning it into a `TextArea` with Save and Cancel (Escape leaves, the focus returns to the
  button). *Set aside:* a dialog for one paragraph (the family edits in place, 6.19).
- **Export** stays the header's outline button (the JSON download, unchanged).
- **The states**: `SkeletonStats` and the table's skeleton while the collection is read; a
  collection that is not there is "Collection not found" with a way back (a 404 is no data,
  not a fault, so no Retry); a failed read is the red plate with Retry; a failed price request
  keeps the rows with one `ErrorState` and Retry; a failed move is the red plate above the
  list with Retry.

**The three layouts**

- **Cards** (the default): the base composition of both pages, their regions in a column
  16px apart; the list a card grid.
- **Ledger** (`layouts/ledger/yours.css`): 8px gaps, the pages' regions edge to edge; the
  Collections strip one band of three two-line stats, as Saved's, its rules scoped under the
  page (the lesson of 6.19's first captures); the items table at the shared Ledger density.
- **Panels** (`layouts/panels/yours.css`): 20px gaps; the Collections strip framed as the
  page's summary panel, its tiles flat on it as tinted plates; a collection's page on twelve
  columns, its total (4) and notes (8) on one row and the items full width under them.

**What the slice retired.** The list's hand-drawn plates, its count stat and its delete
buttons, and its inline create form; the collection page's hand-drawn rows (the quantity chip
and its edit, the reorder chevrons' styles), its sticky total plate, and the buttons it
painted itself (Back, Export, Add Item, Save, Cancel, Remove); `SkeletonList` on the
collection page (6.19 expected it to stay here; the table's own skeleton is the right shape,
and Guides keeps the component).

**The parts the slice added**: `GET /api/collections`'s `items` (the only backend change:
each collection's item ids and quantities in one read, and `item_count` from the same rows).
No new shared part: the pages compose `PageHeader`, `Section` (`hero`), `Region`,
`DataTable` (its `actions` card role), `Modal`, `ConfirmModal`, `ItemPicker`, `Field`,
`TextInput`, `TextArea`, `Money`, `PendingFigure`, `UnknownFigure`, `Stat`, `SkeletonStats`,
`priceKind.js`'s `cataloguePrice`, `useCataloguePrices`, `useEditFocus`, and the Ledger and
Panels arrangement `yours.css`.

**Found and left open.**

- **The rows' prices carry no age of their own**: `GET /api/prices` answers none, so the
  guide-prices chip ages the page once, as on Saved (6.19).
- **A collection's total in the list is the priced rows' sum**: a row nothing prices is named
  but cannot be valued until the catalogue prices it, and the collection's own page is where
  the reason per row is read.
- **The list route sends every collection's items** to the page, which reads a slim
  projection (ids and quantities). A player with very large collections sends more than a
  total needs; a route that answered the totals itself would send less, at the cost noted
  above.

**What it costs, said plainly.** At 1440×900 the first collection sits 295px down the list in
Cards (293 in Ledger, 370 in Panels, where the strip takes its panel frame), and a
collection's first item row 484px down its page in Cards (453 in Ledger, 416 in Panels,
where the total and the notes share a row). The strip above the list costs about a hundred
pixels; in exchange the page says what the sets are worth before one is opened, and every row
carries its own total.

**Evidence**, in section 6.7's shape: the capture script, kept outside the repository, was run
on the merged base before the change and on the branch after it — light and dark, Cards,
Ledger and Panels, 1440×900, reduced motion, axe over the whole document. Collections are
seeded through the app's own API, so the real routes answer the prices; item sprites are not
loaded (the app draws its own letter tile). The screens: the list's empty state and its rows,
a collection with priced, unpriced and unknown rows, the add dialog with answers, a collection
that is not there, and after only the rename dialog and the notes edited in place. The figures
are the end-to-end fixtures' values (test data), not live prices: 30 screens before, six of
them with one serious `color-contrast` violation on the old list, and 42 after, zero serious or
critical violations on every screen.

### 6.21 The Settings page

Slice 11 (`/settings`) was built on slice 9's tree, on sections 1 to 4 and the parts of 6.9 to
6.20, as the slices before it. It is not a Yours page — it holds nothing of the player's — but
it joins that family in spirit: the shared `PageHeader`, its regions as `Section`s in the
layout's own container, the shared figures, and every answer belonging to one request and
shown only under it. Its stylesheet keeps only layout. One backend read was added, because the
page's backup note needs a fact no route answered: `GET /api/storage`, the folder the database
lives in. What follows records what the slice decided where the direction left a choice.

**The shape: the controls first, then what the page knows**

- **Four regions, in this order: Appearance, Prices, Your data, Sources.** Appearance is the
  only one with anything to set; the other three say what the app knows about itself — how
  fresh each kind of price is, where everything is kept, where the numbers come from.
  *Set aside*: the page plan's three groups (Appearance, Prices, Data). Its "Prices" held two
  controls the backend does not have, and its "Data" mixed two different questions — is the
  app's price data fresh, and where is my own data kept — that a player asks at different
  moments; four regions answer four questions, each under its own name.
- **The page is a twelve-column grid**, as a collection's page is in Panels, and the same DOM
  fills it in every layout. *Set aside*: the old page's single 960px column — a column that
  narrow leaves two thirds of a 1440px window empty beside three small options, which is what
  the before-screens showed.
- **Appearance comes first.** Every other page opens on its summary; a player who opens
  Settings came to change something, and the first thing under the header is the first control
  (222px down in Cards). The status is not lost: it is the header's chip.
  *Set aside*: the family's order (summary strip, then the content) — it would put three status
  tiles between the player and the theme switch.

**The header**

- **The title, a one-line subtitle and the app's own status chip, labelled "Prices".** The
  subtitle is "How the app looks, how fresh its prices are, and where your data lives." — the
  three questions, in the page's order. The chip is the one the sidebar's footer shows, the
  age of the app's prices as a whole (6.2: the newer of the last snapshot and the last live
  fetch, with a failed refresh), so a player who looked from the footer to the page reads the
  same words twice. *Set aside*: no chip, because the footer already has one — the footer's
  sits at the bottom of the sidebar, and a page's own facts belong in its header.
- **No action.** The page plan named "Refresh now" as the one primary action; no route
  refreshes the prices on demand (the poller, the live feed and the catalogue refresh on their
  own schedules, and each area's harvest lives on its own page), and a button that changed
  nothing would be a lie. The header offers nothing until that route exists (below).
- **No wiki attribution line in the header.** Nothing on the page is wiki-derived: it shows
  the player's own choices and the app's own facts, and names its sources. The line belongs
  where the wiki is credited, once, under the wiki's entry in Sources (6.11's rule: the
  header's line says "the figures below are the wiki's").
  *Set aside*: the header line that every page showing the wiki's figures carries — here it
  would say so about a page whose only figures are the ages of those figures.

**Appearance**

- **The theme is two press-chips**, Light and Dark, the current one pressed (`Chip`, the
  app's selected state, said with `aria-pressed`), under the hint "The sidebar's switch does
  the same." Setting one is immediate, everywhere, and saved by `ThemeContext`'s new
  `setTheme(name)`; the sidebar's toggle stays as it was. *Set aside*: a `Select` of two
  options (two clicks for a one-click choice); a checkbox "Dark theme" (a theme has a name,
  and "unchecked means light" makes the player work it out); and two choice cards like the
  layout's, which a picture would not help — a theme's picture is its colours, and the tokens
  hold one theme at a time, so a swatch of the other theme cannot be drawn without a second
  set of tokens.
- **The layout is three choice cards**, each a preview of a page in that layout over its name
  and one line, with the gold `Default` badge on Cards. The names and lines are
  `LayoutContext`'s `LAYOUTS`, which the page is the only reader of; the Cards line lost its
  "— the default" tail because the badge beside it says so (the hyphen in the old text is an
  em dash now, the app's punctuation).
- **`ChoiceCard` is the shared part the page needed** (`components/ChoiceCard.js`): a radio
  whose whole card is the label. The radio's accessible name is the card's text; an optional
  `figure` sits on top, hidden from assistive technology because the name says what it shows;
  an optional `badge` rides beside the `title`; a `description` closes the card. The radio is
  drawn like the checkbox's box (the one line that is 3:1, a gold fill with a dark dot when
  chosen), and the chosen card wears the selected state — a gold line, the gold wash, the
  title in gold ink — so the colour never carries the choice alone. The rows of its grid are
  placed, not left to flow: the radio comes first in the markup, and flowing gave it the
  first row on its own above the picture (found in the first captures, below). A page arranges
  the cards in its own stylesheets, per layout. *Set aside*: the old page's native radios
  with `accent-color` (each browser draws its own, and a 13px circle inside a 16px ring was
  the only sign of the choice); a `Select` (a layout is told apart by how it looks, which is
  what the preview is for); and whole-card links with a details button (a card here is one
  control).
- **The previews are drawn from the tokens**, in the page's stylesheet: the same page three
  ways — Cards a wide card over a grid of six, Ledger a band of three tiles over five rows,
  Panels a wide panel and a narrow one over three — as blocks one step quieter than a
  control's line (`color-mix` of `--border-strong` and `--bg-page`) on the page surface, in a
  2:1 frame. They hold no gold: gold marks the chosen card, never the picture inside it.
  *Set aside*: SVG drawings (a second way to draw what a grid of boxes already draws, and
  one more file to keep to the tokens by hand); and 16:9 frames (three of them outweighed the
  text under them, and cost the page a row).
- **The two groups sit on one row: the theme in three columns, the layouts in nine.** The
  theme's chips need a third of the width and the tiles want the rest.
  *Set aside*: the theme over the layouts, full width (the three tiles would then share the
  whole width, and 360px of grey blocks each is a poster, not a preview); and four and eight
  (the theme column was wider than its two chips by half).

**Prices**

- **A strip of three `Stat`s, one per kind of price the app reads**: Live prices, Guide prices,
  Price history. Each tile's figure is the shared age chip of that kind, in the chip's one
  grammar (`Live · updated 12:04`, `Stale · 3 days`), and its hint says in a few words what
  the kind is and how often the app reads it ("Instant buy and sell · every 15 minutes",
  "Daily figures for every item · read again hourly", "The app's own hourly snapshot"). The
  moments are the status route's own: the guide prices age by the catalogue's last fetch,
  falling back to the last snapshot before this run has fetched one, as every page's
  guide-prices chip does (6.2). *Set aside*: a table of the three (Source, Refreshes, Last
  read) — three rows and a switch for a list nobody sorts; and an age in words or a clock time
  as the big mono figure with the chip in the hint — it said the same age twice, and a figure
  in a Stat's value slot must be the one the player came for, which here is the chip's state.
- **An age the status cannot give is the em dash with its reason, never 0 or a made-up time**:
  the tile's figure is `UnknownFigure` and the chip beside it says `No data yet`; when the
  status itself could not be read, all three are dashes with `Status unavailable`, and the
  header says so too. While the status is being read the strip is `SkeletonStats`.
- **A failed refresh is said once, in the header's chip** (`Refresh failed · 1 hr old`, the
  amber dot), **and explained under the strip**: a warning `Badge` and one sentence — one of
  the three could not be read on its last attempt, the ages above are of the last good reads,
  the app tries again on its next refresh. No tile carries the failure: the route answers one
  flag for all of them and cannot say which one failed, so a flag on every tile would accuse
  two innocent ones. *Set aside*: the red plate with Retry (`ErrorState`) — there is no retry
  to offer, the page having no refresh; and the flag on each tile.
- **No refresh-interval control and no "price kind shown first".** The page plan's Prices
  group named both. The live feed's interval is a constant (`REFRESH_INTERVAL_MS` in
  `services/livePrices.js`), no route stores a cadence, and nothing in the app has a setting
  for which price leads; a control that changes nothing would be a lie. Both wait for their
  settings (below).

**Your data**

- **The folder is read from the app: `GET /api/storage` answers `data_dir`**, the directory
  `models/database.js` resolved its file to — a plain read of a path the process already
  holds, no upstream call, nothing written, pinned in `backend/test/storage.test.js`. It is
  the page's one backend change. *Set aside*: the default location in words
  (`%APPDATA%\runescape-calc\data`, the README's) — true on a default install and wrong for
  anyone who set `RS_CALC_DATA_DIR`, and the page would be the one place a player looks to
  find out; and a `data_dir` field on `GET /api/market/status` — that route's contract is
  four facts about market data, carefully drawn (6.2), and a folder is not one of them.
- **The folder is a read-only field with a Copy action** (`Field`, `TextInput`, the shared
  outline button with the copy glyph), its hint saying what the folder holds; the field
  selects itself when focused, so Ctrl+C works too, and carries its whole value on hover, for
  a panel narrower than the path. *Set aside*: the path in a `Note` (a long path in running
  text wraps mid-way and is a drag to select); and an "Open folder" button (it would be a new
  behaviour — a write that launches something on the player's machine — which the backend does
  not expose).
- **Its three states**: while the folder is read, the field's shape holds (`PendingFigure`,
  saying "Reading the data folder") and Copy waits; a folder that could not be read is the
  red plate with Retry (`ErrorState`) and the figure is the em dash, Copy still waiting, and
  the Retry reads it again; an answer that names no folder is the em dash too, never an empty
  field.
- **The outcome of a copy is said in the field's own lines**: "Copied" as a success `Badge`
  with `role="status"` at the end of the label row, so the hint that says what the folder
  holds stays; a clipboard that could not be reached is the field's error, never a copy that
  silently did not happen (`ShareLinkField`'s rule). *Set aside:* `ShareLinkField`'s own
  form, "Copied!" taking the hint's place — there the hint is a one-time explanation, and
  here it is the sentence a player wants to read again.
- **The backup note**: close the app, copy the folder somewhere safe, put a copy back in the
  same place to restore; and nothing in it leaves this computer — the app only reads public
  game data. Appearance's caption says the other half a player needs to know: the theme and
  the layout are kept by the app window on the machine, not in the data folder, so a backup of
  the folder does not carry them. *Set aside*: saying which file to copy (`runescape_calc.db`)
  — SQLite's side files come and go with a connection, and the folder is the safe unit.
- **The archive's coverage is a quiet line in Your data** (issue #1475): the same words the
  footer's Archive chip carries as its tooltip — "Archive covers 12 days · 3,410 items", or
  "Archive is empty" — read from the status route's `archive` object
  (`describeArchiveCoverage` in `DataStatus.js`), shown only once the status has been read
  and never on a failed read; an older backend that sends no coverage object says nothing
  rather than "empty". *Set aside*: a fourth Prices tile — the coverage is not a freshness,
  and that strip is the three kinds of price; and a region of its own — one line does not
  make one.

**Sources**

- **Three entries, one per provider**: the RuneScape Wiki (guide and live prices, the item
  catalogue, methods, guides, shop stock and drop tables), Weird Gloop (ninety days of price
  history for every item, and the six market indexes) and Jagex (the Grand Exchange's category
  list, the news feed, and a character's levels and quests when one is imported) — the three
  hosts the upstream clients in `backend/src/services/` call, each with what is read from it.
  The name is a link that opens in the system browser, as every link out of the app does. The
  region's caption says the other direction: the app reads them, and writes to none of them.
  *Set aside*: one sentence naming the wiki (Weird Gloop's history and Jagex's catalogue are
  half of what the charts and the tables show); and the sources as a fourth table (three lines
  are three lines).
- **The wiki attribution line is under the wiki's entry**, once, the shared `WikiAttribution`
  as every page shows it. No licence prose of the page's own: the credit's wording is the
  owner's (`ATTRIBUTION.md`), and the page repeats only the agreed line.

**The three layouts**

- **Cards** (the default, `Settings.css` and `layouts/cards/settings.css`): the regions in the
  twelve-column page grid, 16px apart — Appearance and Prices whole, Your data and Sources
  half each on the last row; the three choice cards in a row.
- **Ledger** (`layouts/ledger/settings.css`): the regions edge to edge with 8px gaps, as flat
  sheets; every layout choice a dense row under the last in one bordered list — a small
  preview at the left, the radio, then the name with its badge and its description on one
  line — and the chosen row carries the gold rule on its leading edge, as the app's selected
  rows do; a row has no border to turn under the keyboard's focus, as a tile does, so the
  focused row carries the ring itself, inside the list's frame; the Prices strip one band of
  three two-line stats (the shared strip would wrap the third alone, the Yours pages' lesson of
  6.19), its rules scoped under the page.
- **Panels** (`layouts/panels/settings.css`): 20px gaps; Appearance takes the first row whole,
  and Prices, Your data and Sources sit as three panels of one row on the second. In a third of
  the width the Prices strip's tiles stack, lying flat on their panel as tinted plates with no
  frame of their own — the panel is the plate, as the Screener's index tiles lie on theirs.
- **Below 72rem** the last row stacks first (Sources needs room for its lines) and the three
  Panels panels take the width; below 56rem the two Appearance groups stack (the tiles need
  theirs). The wording and the behaviour never change.

**What the slice retired.** The old page's native radios with their `layout-option` list and
the three arrangement files' rules for it; its bare `h1` title (the page is on the shared
`PageHeader` like every page now); and its 960px column.

**The parts the slice added and changed**: `ChoiceCard` (above; in the dev showcase's form
section with the other controls); `ThemeContext`'s `setTheme`, with `THEMES` and
`THEME_STORAGE_KEY` named; `LAYOUTS`' descriptions; `GET /api/storage`; and the stacked
`Fieldset`'s hint, which now sits under its controls — the field's own order, label over the
control and hint under it — where no page had put one before (inline, it still closes the
row). `e2e/layout-arrangements.js` holds the page's own pins now (`SETTINGS_ARRANGEMENTS`,
per layout at 1440×900), and `e2e/settings.spec.js` forces each of a layout's other
arrangement files last in turn, as the Yours pages' spec does.

**Found and fixed by the review of the first captures.**

- **A choice card's rows must be placed.** Left to flow, the grid gave the radio — first in
  the markup — the first row on its own above the picture, and an empty radio column beside
  the text under it. The three rows are placed now, and a card without a figure has the one.
- **The Ledger rules looked for the picture under the list**, where it sits under the card:
  the list took its frame and the cards stayed tiles a thousand pixels tall. The three
  selectors are fixed; the end-to-end arrangement pins would have caught it.
- **Panels framed the Prices strip inside its panel**, a frame within a frame, and that column
  set the whole row's height. The tiles lie flat on the panel now and the row is one line of
  three.
- **The Ledger page kept the Cards' 16px gaps** between its regions; they are the layout's 8px
  now. The measurement the pins were read from found it.
- **The previews were too heavy and too tall** (16:9, a control's line for every block):
  2:1, and one step quieter.

**Found and left open.**

- **"Refresh now".** The page plan asked for it as the page's one primary action; no route
  refreshes the prices on demand. It waits for one — a `POST` that starts the live feed's, the
  catalogue's and the snapshot's refresh together, under the politeness budget — and then the
  header takes its action and the failed-refresh line takes its Retry.
- **A refresh-interval control.** The live feed's 15 minutes is a constant; a cadence the
  player sets needs a stored setting the backend does not have.
- **"Price kind shown first"** (the page plan's): nothing in the app has such a setting.
- **No version on the page.** A player reporting a bug wants the number; the renderer can
  read none today (`app.getVersion()` needs a preload, a protected area), so no About line is
  shown rather than one that could be wrong.
- **The live-price archive has no tile of its own**: its capture shares the poller's hourly
  tick, which the Price history tile ages.
- **The wiki's home page is a plain link**, not a `WikiLink`: that part guards runescape.wiki
  *page* addresses, and the site's root is not one.

**What it costs, said plainly.** At 1440×900 the first control (the Light chip) sits 222px
down in Cards, 204 in Ledger and 226 in Panels; the Prices strip 543, 482 and 566; and the last
row (Your data beside Sources) 659 and 595 — in Panels it shares the Prices panel's row, at
482. The page is 980px tall in Cards, so its last row's foot is about 30px under the fold; in
Ledger (902) and in Panels (906) it fits the window to within its bottom padding. The before
page was one 960px-wide option list at the top of an empty window.

**Evidence**, in section 6.7's shape: the capture script, kept outside the repository, was run
on the merged base before the change and on the branch after it — light and dark, Cards, Ledger
and Panels, 1440×900, reduced motion, axe over the whole document, each screen the whole page.
The screens: the page as a player opens it, with all three kinds of price freshly read; the
last refresh failed; the status itself unreadable; the data folder unreadable; the keyboard's
focus on the chosen layout, reached by Tab; and the folder copied. The figures are the
end-to-end fixtures' values (test data), not live prices. 6 screens before and 36 after, zero
serious or critical violations on every screen of both runs. Four groups of after-screens are
supplied by the script and named so, because the fixtures' upstreams never fail: the failed
refresh (a status answered in the route's shape), the unreadable status and folder (those two
reads made to fail), and the data folder, shown as a neutral path in every screen because the
capture's real one carries a personal user name (the end-to-end spec checks the real one).

### 6.22 The replay mode

Decided ahead of its build (issue #1315; Goal 5's "a replay mode that rewinds an item for paper
trading"): the item page's price history gains a mode that rewinds the item to a stored day, and
a paper-trade strip that follows it. The decisions below are the contract its pull request
builds to — the mode's states, the paper-trade model, and how the chart draws "as of" a past
day — and this file's status line and the page plan gain their entries when it lands. The
backend needs nothing new: the ranged history read already serves everything the mode draws
(`GET /api/market/history/:itemId?days=` — points with their kinds and ages, the labelled gaps,
the overlays), and its 400-day ceiling is the replay's reach. What is left to the design pass
is said so where it comes up.

**Entering**

- **A `Chip` labelled "Replay" sits beside the range chips**, the mode's one door. It is
  offered only when the item has stored history to replay: an item whose chart is its empty
  state has nothing to rewind, so it keeps the empty state and no chip.
- **Entering asks for a start day within the stored history.** The default is 90 days back,
  clamped to the first stored day (a newer item's history is shorter than that). The bounds are
  decided — only a stored day, from the first through today — and the control that asks is the
  design pass's (*Open*: a bounded day field, or chips over the stored months).

**As of a past day**

- **The chart draws the series as of the chosen day**: every point after it hidden; the
  30/90/200-day moving averages and the 90-day median recomputed on the visible window only, so
  no overlay value on screen depends on a day after the one shown; a day with no stored point
  staying the hatched, labelled gap the chart already draws, the line and every overlay broken
  across it.
- **The state is named where the chart's name is**: `Replay · as of 14 Nov 2026` — the day with
  its year, since a replay reaches into last year — in the history `Section`'s head, calm, in
  the ordinary ink. No colour of its own and no second badge: the words carry the state, so the
  past view is never mistakable for the live chart.
- **The hero prices and What to offer above stay what they are** — live figures with their own
  kinds and ages, as labelled everywhere. The replay's own figures are all stored days'
  (below); nothing in the replayed chart quotes them.

**Stepping**

- **Four controls, all buttons in the shared toolbar's row, so the keyboard drives all of it**:
  Day back, Day forward, Play and Today. Day back and Day forward move one UTC day at a time; a
  gap day is a position like any other — the chart shows its gap and no trade is offered there.
  Day back at the first stored day and Day forward at today are off (nothing to move to). Play
  advances one day per tick toward today and stops there — the mode stays on; Today is leaving
  it. Pressing Play again pauses, and so does any step. The tick's pace is the design pass's
  (*Open*).
- **The position is the address**: `/search?item=<id>&replay=2026-11-14`, so a refresh, the
  window's back and forward, and a re-open keep it. A `replay` value the stored history cannot
  answer — not a `YYYY-MM-DD` day, or beyond what the archive holds — is ignored: the live
  chart shows. Today leaves the mode and the address loses the parameter.

**Paper trading**

- **Paper buy and Paper sell trade one unit at the shown day's own price**: the archived
  capture's figure when the hour archive holds the day, else the stored daily snapshot's — the
  price's own kind and age, read from the drawn series. The mode's only reads are history reads
  (the same `?days=` read a range chip makes, made when the drawn window does not already span
  the shown day); no live endpoint is fetched or implied anywhere in the mode.
- **A day with no stored price offers no trade**: the actions are off with their reason, the
  way a figure with no data is the em dash. A Paper sell with no open trade realizes nothing
  and says so quietly rather than inventing a loss.
- **The model is the trade log's, one unit at a time.** A Paper buy opens a trade; a Paper sell
  closes the oldest open one and realizes its P/L: the shown price less the Grand Exchange sale
  tax the backend's `geTax.js` states — 2% of the price rounded down per item, under 50 gp and
  bonds exempt — less what the trade bought at. An open trade's unrealized figure is before tax
  (nothing has been sold); the realized is after.
- **The positions strip shows the session**: the open trades with their unrealized P/L at the
  shown day, the closed ones with their realized P/L after tax, and the running total — the
  realized so far plus the open trades' unrealized at the shown day. Every figure is the shared
  `Money` or `Change`, labelled `replay` as its kind — never live-computed, never the page's
  live figures. **The trades live in memory for the session only, and a `Note` under the strip
  says so**: nothing is stored, nothing is sent anywhere, and the strip says its own empty
  words until the first paper trade. The strip's exact shape — a strip of `Stat`s, a small
  table, a ranked list — is the design pass's (*Open*); the figures, their words and their
  kinds are decided here.

**The three layouts**

- The mode lives in the item page's history `Section` in every layout: the replay controls as
  one toolbar row over the chart, the strip under it, arranged by the page's own layout files
  (`layouts/<layout>/search.css`), tokens only — the mode adds no token, no shared style and no
  page colour of its own. Below the layouts' narrow widths the controls wrap; the wording and
  the behaviour never change.

**Open for the design pass.** The start-day control's shape and place; the Play tick's pace,
and whether a progress readout rides beside it; the positions strip's exact shape; what the
Replay chip does while the mode is on (pressing it again may re-ask the start day — Today, or
an address without the parameter, is the decided way out). The wording, the figures, the
kinds, the address and the honesty rules are decided above and are not the pass's to change.

### 6.23 The Alerts page

The player-facing half of Goal 6's price alerts (issue #1314), on the backend half #1297
merged (`/api/price_alerts`, the poller's evaluation): the rules the player has armed,
listed, re-armed and deleted; and the one dialog that arms one, from the page and from the
item page. The page joins the Yours family (6.19's shape) and the backend gained exactly
two additive things the page and its end-to-end test need, recorded below. One test per
kind covers the whole flow (set, fires, listed, re-armed) on the real backend.

**The page**

- **The shape is the Watchlist's**: the shared `PageHeader` (title, one-line subtitle
  naming what checks the rules — "Each is checked against the guide price after every
  market snapshot", which is the honest answer to "when will it fire?"), the wiki
  attribution line, the guide-prices chip in `meta` (the base price is a guide price, so
  the shell's market status ages it), **Add alert** as the one primary action — offered
  once on a screen: with nothing armed the empty state carries it and the header offers no
  second — then one `DataTable`, the route's own order (newest first, `sortable={false}`,
  the list scrolls with the page as 6.19's do). No summary strip: the list's count is the
  table's own summary, and no alert figure is a total the player owns.
- **The rule reads in words with its threshold**, in the issue's own wording: `Above 150k
  gp`, `Below 2 gp`, `Moves 5% up`, `Stops falling 10%`, `On 2027-01-15`. A gp threshold is
  a `Money` figure (`compact`, unit in the words); a percent is plain text with no sign —
  the direction the words already carry; a day is the stored `YYYY-MM-DD`, the same
  locale-free form the dialog asks for and the evaluation compares. **Set aside**: dates
  in words in the rule (the Fired column says when in words already; two spellings of one
  day on a row read as two days).
- **A fired alert shows the price it crossed at beside the threshold** — `Above 150k gp ·
  fired at 160k gp` — the thing the player actually wants to know. The trigger price is a
  quiet `Money` figure after the rule, not a column: it exists only for a fired alert, and
  a column would spend its width on an em dash most days. **The state is a badge**:
  neutral `Active` (a fact: the rule is armed and waiting) and success `Triggered` (a
  meaning: it fired, which is what the player wanted). **Set aside**: gold for fired —
  gold is the selection's colour (6.10's rule), and nothing is selected.
- **The base price is the bare figure under `Base price (gp)`** (the unit in the header,
  6.19's rule), the guide price when the alert was armed — the route's own `base_price` —
  an alert armed on an item nothing prices the em dash. Its age is the page chip's, from
  the shell's market status: the route answers no per-row price meta, and the base price
  is exactly as old as the guide prices are, so a per-row age would claim a freshness the
  answer does not carry. **The Fired column** says when in the shared clock
  (`formatTimestamp`, the stored instant read as the UTC it is); a waiting alert reads
  `Not yet` in the muted ink — a known empty, not an unknown.
- **The row's controls are the small shared buttons at the trailing edge**, as the Yours
  pages share them: **Re-arm** — the family's text button for what changes a row, named
  for the row — and **Delete** (the trash glyph) behind `ConfirmModal`, which names the
  item. Re-arm is offered on every
  row, not only fired ones: it re-bases a rule on today's guide price, which is exactly
  what a percent rule armed weeks ago needs, and the route takes it the same way. Re-arm
  asks nothing — it loses nothing (the fired row's when and what-price return to null,
  which is the route's contract) — and the status line says what it did, since a row that
  changes shape is silent to a screen reader.
- **The state filter is three press-chips** on the shared `Fieldset inline` ("Filter by
  state"): All, Active, Triggered, driving the route's own `?state=`. **Set aside**: chips
  with counts (the counts would need a second read to stay right under a filter, and
  three fixed states need no discovery — the table's summary says how many the filter
  shows); a select (the states hidden behind a click, for three buttons' worth of room).
  The chips hide while nothing is armed at all — filtering an empty list is noise — and a
  filtered-empty state says what it means ("Nothing has fired yet", "No active alerts")
  while the header keeps Add alert, so the way in is never lost.
- **The states are the shared ones**: the table's skeleton; the empty state "No alerts
  yet" teaching the next action ("Set one from any item"); a failed read the red plate
  with Retry, never "No alerts yet"; each outcome (armed, re-armed, deleted, failed
  delete) said once in the shared status line. A failed re-arm is the red plate with
  Retry above the list, because the list itself did not fail.

**The dialog**

- **One dialog, two ways in.** The Alerts page's **Add alert** opens it with no item: the
  shared `ItemPicker` first, the picked row staying marked so another pick changes the
  alert's item. The item page's **Set an alert** header action opens it with the item
  prefilled: a read-only item line instead of a picker — the player is already on the
  item's page, and a second search would ask what the address already answered. The wide
  frame (`size="lg"`) is for the picker's table; the prefilled dialog carries no table and
  takes the plain form frame, per the Modal's own rule.
- **The kind is one select of the five** (the route's own), and **only the fields that
  kind needs follow**: a gp threshold through the shared `MoneyInput` (short forms:
  `500k`, `2.5m`, `1b`) for above/below; a percent and a direction for `percent_move` (the
  direction as a Rises/Falls select over the route's `up|down`); a percent for
  `stops_falling`; a date input for `on_date` (the browser's own, whose value is already
  the `YYYY-MM-DD` the route parses). **A percent is not money**: it takes a plain
  `TextInput`, by the same rule that set Saved's quantity aside from `MoneyInput` (6.19) —
  that control's messages and short forms speak of gp.
- **Validation mirrors the route's 422s inline**: the form asks the route's rules before
  the round trip (a cleared threshold, a percent at or under 0, a cleared day) and says
  each in its own field; a 422 that arrives anyway lands on the field its message names
  (`threshold` → the kind's own field, `direction`, `target_date`, `kind`, `item_id`),
  with the route's words verbatim; a message the form cannot place, and every non-422
  failure, is the `ErrorState` with Retry inside the dialog — and the dialog keeps what
  was typed. The save button waits for an item, so the item's 422 never happens here.
- **After a save from the item page, a quiet `Note` (`role="status"`) says the alert is
  active and links to the Alerts page** — said until the player leaves the item, fresh
  again on the next save. **Set aside**: navigating to the Alerts page after arming (the
  player asked for an alert, not for a change of screen) and a toast (it would outlive
  the page it belongs to).

**The backend's two additions**

- **`GET /api/price_alerts` answers `wiki_url` beside `item_name`** — by the one rule
  every route uses: the official mapping carries no page-title field, so the catalogue's
  current item name is the title and `pageUrl()` encodes it, resolved from the cached
  catalogue (a GET starts no fetch; both name null before it warms). The row needs the
  wiki glyph, and item links are never guessed client-side.
- **`POST /api/price_alerts/evaluate` runs the poller's evaluation now** — the same
  `runAlerts(getDatabase())`, with the same once-only guard, answering `{ message, fired
  }`. The end-to-end test per kind has to "run the evaluation" against the real backend,
  and the poller's next tick is an hour away; the app's own pattern for on-demand
  background work is the area's POST route (`POST /api/methods/harvest` and friends), so
  the evaluation has one. No screen calls it, and no GET reaches it — reads stay
  read-only. **Set aside**: a UI "Check now" button (the issue fixes the page's actions;
  the route is there when a screen wants it) and a snapshot-trigger route (the Settings
  page records the backend exposes no refresh — 6.21 — and that decision stands).

**The three layouts**

- Cards (the default) is the base composition — the page's regions in a column, the list
  a card grid: the item's line with its wiki glyph, the rule with the fired price beside
  it, then the receipt — State, Base price (gp), Fired — and the row's buttons at the
  foot. Ledger and Panels need nothing beyond the gaps the Yours arrangements already
  give: the page has no summary of its own and no strip to band, so no arrangement file of
  its own. The wording and the behaviour never change.

The page's files are clean under `react-hooks/set-state-in-effect`: each list answer
belongs to one attempt and one filter and is shown only under them, a change's outcome is
set in the handler that made it, and the failed re-arm's Retry re-runs the handler that
failed.

**Found by the design review** (the pass before this slice's review): the bare
`Fieldset inline` filter is now the shared toolbar in the shared `Panel label="Filters"`,
as every page's filter bar is — it first read as a stray label with a hole under it; in a
card the rule is the line under the item (the card's lead line, by the Watchlist's
move-your-controls-into-the-head pattern), not the receipt's first row, where a long
fired price orphaned its figure; and Re-arm is the family's text button for what changes
a row — a refresh glyph on a row reads as "refresh this row", and two unlabelled glyphs
side by side make the player guess. The prefilled item line's sprite is sized (it
rendered at the wiki file's own size) and the dialog's direction field keeps a floor of
its own beside the growing percent.

### 6.24 The Screener's 100 most traded

Goal 5's overview sentence names "the 100 most traded items built from own data". The backend
has served the list since the summary's build (`most_traded`, capped at 100, ranked on the
trailing mean daily volume of the stored history — deliberately not the live feed, so the
ranking stays truthful offline) and no page read it; this slice puts it on the Screener
(issue #1317). The page already fetches the summary every visit, so the change is frontend
only.

**Where it sits**

- **A fourth panel after the movers band, before the filters** — titled "100 most traded", the
  goal's own words, distinct from the pulse panel "Most traded" beside the deals (which shows
  what is busiest right now, from the live feed's volume). The goal sentence's own order: what
  is moving, then the market's standing busiest, then the tool. *Set aside:* a fourth panel in
  the movers band — the band of three is a glance at what is moving, five rows a list, and a
  100-row glance is not a glance; and folding the list into the pulse panel of pills — a pill
  carries one figure (6.3), and the ranked rows carry two.
- **The whole served list renders** — up to the route's cap of 100, not a top five: the
  sentence's number is the point, and the summary already answers every row. The list flows in
  three columns inside a scroll frame bounded to a fixed band of the page (26rem), so the full
  ranking is on screen and one scroll away without pushing the filters and the results down
  the page. The rows a column holds is the list's own (one custom property the page sets from
  the served count), so the columns balance at whatever size the store holds yet — a fresh
  install's few items spread over the three columns where a settled store's 100 fill them.
  One column below 60rem, where the page's own grid collapses to one.

**A row reads as a ranked row** (`RankedList`), as the movers' do (6.18)

- **The figure the list ranks by, then the one that explains it**: the trailing mean daily
  volume leads ("13.9m"), the window's total supports it ("1.25b"), both compact in the mono
  face; the caption "Mean daily volume, and the window's total" says what the two figures
  are, one line beside the chip as the movers' captions are. No `Change` and no colour of its
  own: a volume has no sign and no up or down here.
- **The row's tooltip is its figures in full**, with the window and their kind: `Headless
  shaft: 13,892,226.5 a day on average, 1,250,300,385 in all over 90 stored days to 19 Dec.
  Stored daily volume (mean and sum over window).` The window's length lives here, exact for
  the item, as the movers' windows do.
- **A figure the answer does not name is the em dash** (`UnknownFigure`), never 0, as
  everywhere.
- **The row opens the item's page** (`/search?item=<id>`), the ranked-row language's own
  address.

**The states**

- **The chip ages the figure the list ranks by** — the stored data by the summary's `refresh`
  (the last snapshot), as the guide movers' chip does (6.18); the placeholder holds its place
  while the summary is out; a list with nothing to show carries no chip.
- **Loading is the shape of its rows** — the ranked skeleton, five rows, the count the pulse
  panels and the movers show.
- **Empty teaches what it waits for**: "No stored history yet — the 100 most traded are
  ranked on the app's own stored daily volume; they appear after the first market snapshot, a
  few seconds after the app starts." A failed summary draws nothing here: the page says it
  once, with the Retry, beside the pulse panels.
- **The arrangement is the page stylesheet's** (`Screener.css`): the columns, the scroll
  frame's height and the frame's reach into the panel padding (so a row's hover wash is never
  clipped) — layout only, tokens only; the shared list itself is untouched, and the panel
  spans the full page row in all three layouts by the page grid's own rule.

### 6.25 The offer reader

Goal 9's offer reader as a page (issue #1355): one press on the Trades page turns an open
Grand Exchange offer into one logged trade, over the two routes the parse half's slices
shipped (`POST /api/trades/offer-reader`, then the page posts the confirm to
`/api/trades/ingest` itself). The dialog is composed of the shared parts only — `Modal`
`size="lg"`, `FormControls`, `MoneyInput`, `Money`, `Badge`, `Note`, `ErrorState`,
`PendingFigure`, `Chip`, `ItemIcon` — and what follows records what this slice decided
where the direction left a choice. The vision's hard constraints are the design's: opt-in,
the image in memory only, honest figures, no automation of the game.

- **The entry action.** **Read an offer** is the page's third header action, an outline
  button with the set's new `ScanIcon` (a crop frame over a line), between **Export CSV**
  and the primary **Add trade**. On an empty log the header offers it alone — the empty
  state keeps Add trade as the page's one primary — so the flow is reachable from the
  first minute, and a view keeps one primary button either way. All three layouts take it
  through the shared header.
- **The dialog's three steps** are one `Modal` whose title names the step ("Read an
  offer", then "Confirm the offer") and whose footer carries the step's one primary
  action (Start capture / Cancel capture, Read this offer, Log offer) beside Cancel. The
  capture and the read hold the dialog busy, so Escape and the backdrop never close it
  mid-request.
- **Capture is one press.** The first step explains what will happen in one `Note`
  ("…nothing is captured before or after; the screenshot stays in this window; only the
  crop you confirm is sent, to the app's own backend") — the privacy statement is the
  step's opening line, not fine print. The bridge path runs a three-second countdown as a
  `role="status"` line ("Capturing in 3…"), and the footer's primary becomes **Cancel
  capture** for its length: cancelling captures nothing. One capture per press, one
  preview per display; with several displays a row of press-chips switches between them.
  A bridge that is absent, answers `{ ok: false }` or throws hands the flow to the
  screenshot **file** input, with the bridge's reason standing as a `Note` — the file
  path is always offered under the capture action, so a player who prefers a file never
  needs the bridge.
- **The crop stage.** The preview hugs the screenshot at its own pixels (capped at the
  dialog's height) inside a one-border frame; the crop box is the accent's soft wash with
  a hard edge — the one colour on the step, and it means selection. Three ways to draw
  it, of equal standing: a pointer drag; two clicks (the first click anchors — the box
  follows the pointer — the second completes, Escape cancels the anchor); and the
  keyboard alone, the stage a focusable group whose arrow keys move the box and Shift
  with an arrow resizes it, 8 native pixels a press, the first press placing a default
  box a third across and a quarter down near the centre. The crop's state is always
  text: a mono line names the box's size and position in native pixels (`aria-live`,
  so a keyboard move is announced), and while the two-click anchor is armed the line says
  so instead. The box overlay is `aria-hidden` — it is the pointer's shadow of the text
  line, never the state itself. The crop is cut at the capture's own pixels through the
  one browser-image seam (`frontend/src/offerCapture.js`), never at the preview's size,
  so the OCR reads clean text.
- **The read is a skeleton, the read's failure keeps the crop.** **Read this offer**
  posts the crop and holds the form area as `PendingFigure` lines with a `Note`
  ("Reading the offer…"). `{ ok: false }` — the confidence floor, a failed digit
  grammar, a total that disagrees, an unknown item — draws **Could not read this offer**
  with the backend's reason verbatim and leaves the crop step standing, box intact, the
  read again the footer's primary: the player adjusts the box rather than starting over.
  A route refusal (413/415) reads the same way.
- **The confirm form is the read, nothing more.** The opening `Note` states the whole
  rule ("Every figure below was read from your screenshot…nothing the reader did not
  read is filled in"); each read field wears a neutral **read** badge in its label row,
  the item read-only with its sprite (a wrong read is a reason, not an item to re-pick),
  the side a `Select`, the quantity the shared numeric control, the price the shared
  `MoneyInput` (`500k`, `2.5m`, `1b` — the player's corrections are money text). The
  panel's own total, when the answer carries it, stands as a quiet second `Note` — a
  cross-check said in words ("matches quantity × price"), never a computed figure of the
  page's own. **Placed on** and **Time** — the player's one input, `offer_placed_at` —
  wear the gold **your entry** badge and a hint saying what it is for; they default to
  the instant the screenshot was taken or chosen, frozen for the dialog session so a
  re-read of the same open offer lands on the same dedupe key, and the player's to
  correct. There is no total line of the app's own: the form computes nothing.
- **The outcomes are the page's status line.** A logged offer closes the dialog and the
  page says so in its own notice ("Recorded the sell of 5 × Abyssal whip … from your
  screen."), the list read again beneath it; a `duplicate: true` closes it with "That
  offer was already logged — nothing added." The dialog never shows its own success
  screen: one press, one trade, one line.
- **Memory only, and it says so.** The captures, the decoded bitmaps and the crop live
  in the dialog's state and refs; the unmount cleanup revokes every object URL and
  closes every bitmap, and an alive guard checked after every await closes the deal: a
  capture or a decode that lands after the dialog closed is released on arrival — the
  bitmap closed where it lands, the URL never created — and nothing is set. The capture
  and the read hold the dialog busy, so Escape and the backdrop never close it
  mid-request. Nothing writes storage, nothing saves a file, no log line carries
  bytes — pinned by tests, not by comment.

**Evidence**, in section 6.7's shape: the capture script drove headless Chromium at
1280×1000 against the e2e backend with reduced motion and the wiki's sprites refused —
light and dark, Cards, Ledger and Panels: the Trades header with the entry action, the
capture step, the crop step with its box, the reading skeleton, the confirm form, the
could-not-read state — axe over the whole document, zero serious or critical violations
on every one (the spec's own scans cover the crop and confirm dialogs).

### 6.26 The Settings page's Nicknames

Issue #533 brought the item nicknames' UI home to this page (the API half — `POST`/`GET`/
`DELETE /api/item_nicknames` — shipped with search nicknames part 1; this slice added
`PUT /api/item_nicknames/:id`, the rename). The player's own short names are the page's first
region with anything of the player's in it, and the page's story grew a fourth question: the
header's subtitle now reads "How the app looks, how fresh its prices are, **the names you
search by,** and where your data lives." (6.21's three, in their order, with the new one
between Prices and Your data — the region sits there, the questions in the page's order.)
*Set aside*: leaving the subtitle at three (a header that omits a region would be the lie the
direction keeps declining to tell) and a fifth question for Sources (the sources are the
app's facts, not the page's story).

- **The region is a `Section` of its own — Nicknames** — between Prices and Your data: the
  player's content sits with what it belongs to (its rows live in the data folder Your data
  introduces next), and Appearance keeps its place as the page's first control. The caption
  says what the names do and where they are kept ("The short names item search and Ctrl+K
  match beside an item's own name. Yours are kept in your data folder."). The head's action is
  **Add nickname**, the shared primary button with the set's `PlusIcon` — the one action that
  adds a row. *Set aside*: a fifth Prices-style tile or a note (nicknames are not a freshness
  fact); a row of its own under Appearance (a region named for its content reads beside the
  page's facts, not the looks).
- **The list is the shared `DataTable`**, sortable by one key (the nickname), in the table
  arrangement on every layout — a personal list of a few rows needs no arrangement switch —
  with the count in the toolbar's summary and the region `busy` while a mutation's refetch is
  out, the old rows staying on screen. Three columns: **Nickname** (the title cell, the word
  the player types), **Item** (sprite and name, resolved from the catalogue through
  `useCataloguePrices`, the Saved and Frequent seam — `GET /api/prices` now carries
  `wiki_url` beside `name`, so the row's item links the wiki the way every item mentioned
  anywhere does; an id the catalogue no longer knows is its muted id, a failed read the em
  dash) and **Added** (the stored UTC day in words, `fromStoredUtc` + `formatDateLong`).
  The row's own actions are **Rename** and **Remove** in the shared `.rs-row-actions`.
  *Set aside*: a plain list (`ul`) — the list is a table of rows with per-row actions and a
  sort, which is what the shared table is for; a fourth column of guide prices (a nickname
  row is not a price view).
- **Adding is the collection add dialog's composition**: **Add nickname** opens the shared
  `Modal` `size="lg"` titled **Add a nickname**, the shared `ItemPicker` inside it ("Find the
  item"), and a picked item marks its row, names itself under the picker with its sprite, and
  asks for the **Nickname** in a `Field` whose hint says what the name is for ("The short
  name you will type to find Abyssal whip."), with **Save nickname** the block's primary —
  off until an item is picked and the name is not blank. A refused save keeps the dialog open
  with the backend's reason in the field's error line; a saved one closes it, and the page
  says so in its own notice ("Saved speed whip."), the list read again beneath. Enter in the
  name field saves. *Set aside*: a nickname field above the picker (a name needs its item
  first); a second dialog for the name (one dialog, one flow).
- **Renaming is in place**: the row's **Rename** turns the nickname cell into the shared
  field (the label row of a table edit, as Saved's quantity is), Enter saves, Escape ends the
  edit, the focus returns to the row's Rename button when the edit ends (`useEditFocus`), and
  a refused rename — a bad name, or a name another row of the same item already holds, the
  backend's 422 — stays open with the reason in the field. The page says "Renamed to …" once
  the list has been read again.
- **Removing is the shared danger dialog**: **Remove** opens `ConfirmModal` ("Remove
  nickname?") whose message says the consequence in the flow's own words ("Search will no
  longer match speed stick. The item keeps its own name, and you can add the short name
  again."), focus lands on Cancel, and a confirmed removal closes it, says "Removed …", and
  reads the list again; a failed removal closes the dialog and the page's notice carries the
  error (the collections' rule).
- **The empty state teaches the next action**: "No nicknames yet — Pick an item and give it a
  short name to find it in search and Ctrl+K", with **Add a nickname** opening the same
  dialog; the list read is the table's own skeleton, and a failed one its red plate with
  Retry, keeping the region's shape. The list's answers belong to one attempt (the data
  folder's rule): a refetch never shows an older answer, and a failed read never empties the
  rows.
- **The palette's half of the issue is one badge**: the Ctrl+K items group reads each item's
  `matched_by`, and a match by a nickname — community or the player's own — wears the neutral
  **Nickname** badge beside the name, the badge part of the option's accessible name (its
  visible text, as words, the Ranked list's rule); a name match says nothing, the ordinary
  case. *Set aside*: a gold badge (nothing is selected); a badge on name matches too (the
  default needs no label); hiding the badge from assistive technology (how an item matched is
  information, not decoration).

**Evidence**, in section 6.7's shape: the end-to-end flow spec drives the whole round trip
through the UI alone — add, palette find with the badge (an axe scan over the open palette at
that moment, zero blocking violations), rename, find by the new name, remove, no match again
— with the list captured light and dark in Cards; the Settings page's own accessibility spec
scans the page with the new region in every layout and both themes as before.
