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

**Not done yet** (each is a slice in section 3): the shell's data status (it needs a
read-only status endpoint first); every page's own slice; the lint gate of section 4.3.

**Done in slices 7 and 10**: `/my-methods`, `/share` and `/calculators`, with the shared parts
they needed. Their decisions, and the parts they added to the design system for the slices
after them, are in section 6.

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
   Methods), **Yours** (Saved, Frequent, Collections). They are the vision's three questions
   in order: what is it worth, how do I make money, how am I doing. In development builds a
   fourth group, Dev, holds the mockups and the component showcase.
4. The footer: Settings, then the theme toggle, both shaped as navigation items.

States: hover lifts the item to the secondary surface with a short gold rule on its leading
edge; the current item is gold ink on the gold wash with an 18px rule. Exactly one item in the
whole shell is active, the footer's included. Below 1025px the column becomes a drawer behind
a top bar, as before.

**Skip link**: the first tab stop, out of sight until focused, handing focus to
`#main-content`, which then carries the global gold ring like any focused element.

**Page frame** (every page renders into it): a 22px semibold title with no rule under it; the
"Data from the RuneScape Wiki" line directly under it as the page's source (11px, muted);
then the page. A page with actions wraps its title in `.page-header` (title left, actions
right, one row).

**Page header pattern for page slices**: title, an optional one-line subtitle (13px,
secondary) that says what the page answers, and on the right the page's actions as `.ds-btn`
(one primary at most). Under the title, the page's data-status chip ("Status of data" above).

**Search**: Quick find in the shell (above) opens the palette (`GlobalSearch`), a field on the
elevated surface with grouped results (Items, Methods, Guides) and a footer of key chips.

**Status of data** (to build; the slot is reserved): a quiet chip that says how old the
prices are — "Live · updated 12:04" or "Stale · 3 days" — with a neutral dot that turns amber
past 48 hours. It needs a read-only `GET /api/market/status` (last snapshot, last live-price
fetch, whether the last refresh failed); a read must never start a refresh (vision: reads stay
read-only). It goes in the shell's footer above Settings, so every page carries it, and a page
whose figures are older than the global status shows its own chip in its header.

### 2.3 The language of surfaces

**Tables** (`DataTable`): a bordered, rounded frame on the primary surface; a sticky header on
the page's own glass (11px, uppercase, tracked, muted; 600 weight when sorted); rows 35px
(28px in Ledger); figures right-aligned in the mono face at 0.92em; the sorted column carries
a 2px gold rule in the header and a 5–7% gold wash down the body. Hover: a 2px gold rule on the
row's leading edge and a 6% wash; the open row: a 3px rule and 12%. Item names are links that
keep the row's ink with a dotted underline. A sort state is a row of gold pills (name, arrow,
rank when several columns sort); the Table | Cards switch is a two-segment control.

**Change and profit** (the reference's signature; a shared `Change` chip is slice 1): always a
sign and a percent — `+12.27 (+1.2%)` — in the mono face, green or red, or the neutral grey
with `0.0%` when flat; a chip form puts the same text on the soft tint of its colour
(`--trend-positive-soft`, `--trend-negative-soft`). Never an arrow without the number, never a
colour without the sign.

**Money** (a shared `Money` figure is slice 1): the mono face, tabular, `money.js`'s format
(`1,042,371 gp` in a ledger column, `13.9m` where a column is narrow, the unit once in the
column header otherwise). A total the player owns (a collection, a portfolio) may take the
gold sheen; a price never does.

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

### Slice 1 — The shared figures: `Change`, `Money`, `DataStatus` (no page)

Components only: `Change` (sign + percent chip, section 2.3), `Money` (the mono figure with
`money.js`'s formats), `DataStatus` (the age chip) with the backend's read-only
`GET /api/market/status`, shown once in the shell's footer. Also makes the shell's own
components clean under the lint rule: `GlobalSearch.js` (3 sites), `ItemIcon.js` (1),
`MarketIndexes.js` (1), `PriceChart.js` (1).

### Family: market tables

| Page | Slice | What it does |
|------|-------|--------------|
| `/screener` | 2 | Market indexes become a strip of `Stat`s with `Change`; Most traded and Potential deals become panels of pills; the filters toolbar uses `FormControls` at `ds-sm`; the results table is the shared `DataTable` (item, price, volume, 7d/30d deviation as `Change`); the drawer keeps the chart. `Screener.js` (2 sites). |
| `/alch` | 3 | The rune strip becomes stats with `MoneyInput` steppers; the table is the shared `DataTable` (after #203 or with it); profit and profit % as `Money` and `Change`; the drawer's chart. `HighAlch.js` (2 sites). |
| `/shops` | 4 | Already on the table: the page header with its subtitle and count, the harvest status as a chip in the header, the toolbar on `FormControls`, profit columns as `Money` / `Change`. `ShopDeals.js` (1 site). |

### Family: item detail

| Page | Slice | What it does |
|------|-------|--------------|
| `/search?item=<id>` (and the Search list) | 5 | The item page the reference has: an item header (sprite, name, members badge, "View on wiki ↗"), a hero row of two cards — Instant buy and Instant sell, each a `Money` figure with its trade age — then the margin after tax and a what-to-offer hint; the price chart with range chips; the facts grid (guide price, high alch, low alch, buy limit, members); "Where it comes from"; the quantity calculator on `MoneyInput`. The Search list becomes the market home with curated price tables (rares, dyes, per-boss drops: vision, Goal 5). `Search.js` (1), `LivePricesPanel.js` (1), `ItemSourcesPanel.js` (1). |

### Family: methods and guides

| Page | Slice | What it does |
|------|-------|--------------|
| `/methods`, `/guides` | 6 | The list is the shared `DataTable` (name, skill, profit per hour as `Money`, the wiki's stated figure beside it, a source badge); the compare panel is a `Panel` whose open tabs are `Tabs`; the detail drawer's header carries the wiki link; harvest status as a chip. `Methods.js` (3), `Guides.js` (2). |
| `/my-methods`, `/share` | 7 | The editor is a dialog of `Field`s on `FormControls` with the item picker as a `DataTable`; the share box is a field with a Copy action; the import page is the same form read-only with one primary action. `MyMethods.js` (1), `ShareImport.js` (1). **Done** (section 6.3). |

### Family: personal tools

| Page | Slice | What it does |
|------|-------|--------------|
| `/saved` | 8 | The watchlist: the shared `DataTable` with a cards arrangement on the default layout, each row's value and change as `Money` and `Change`, the group heading as a panel head, a quantity `MoneyInput`, export as an outline button. `SavedItems.js` (1). |
| `/frequent` | 8 | The same table with "last viewed" and a pin toggle; the clear action behind `ConfirmModal`. `FrequentItems.js` (1). |
| `/collections`, `/collections/:id` | 9 | The list of collections as cards (name, item count, total value in the gold sheen); the detail page as a ledger with the total in a hero card and reorder handles that are keyboard-operable. `Collections.js` (1), `CollectionDetail.js` (2). |

### Family: calculators

| Page | Slice | What it does |
|------|-------|--------------|
| `/calculators` | 10 | Each machine is a `Panel` with a form on `FormControls` at the left and a result strip of `Stat`s at the right; assumptions are labelled with their kind (wiki-stated, user-entered); the per-item table is the shared `DataTable`. `Calculators.js` (1). **Done** (section 6.4). |

### Family: settings

| Page | Slice | What it does |
|------|-------|--------------|
| `/settings` | 11 | Sections as panels: Appearance (theme, layout with its three previews), Prices (refresh interval, price kind shown first), Data (the data status chip, "Refresh now" as the one primary action, the backup note). Already clean under the lint rule. |

### Slice 12 — The lint gate

When every file above is clean: switch `react-hooks/set-state-in-effect` on in
`eslint.config.js` and make warnings fail (`--max-warnings=0`), in one small pull request
that changes no component. It supersedes #105, which reworked 25 sites across 16 files in one
change.

## 4. Rules for later sessions

### 4.1 What a page may and may not do

A page may:

- compose `Dashboard`'s frame, `Card`, `Panel`, `Stat`, `Badge`, `Tabs`, `DataTable`,
  `PriceChart`, `FormControls`, `Modal` / `ConfirmModal`, `EmptyState`, `ErrorState`,
  `SkeletonList`, and the figures of slice 1 (`Money`, `Change`, `DataStatus`);
- set `--data-table-max-height` on its own root, and nothing else that another file reads;
- keep a stylesheet for its own layout (grid, columns, the order of its panels) built from
  `--space-*`, `--font-size-*`, `--line-height-*`, `--radius-*` and the tokens of section 2.1.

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

The rule is off in `eslint.config.js` today. PR #105 would turn it on after reworking every
site at once. This direction takes the other road: **each slice makes its own files clean, and
the rule is switched on globally in the last slice (12), when nothing is left to rework.** No
slice may add a site, and no slice may close while one of its files still has one.

The sites today (27, in 19 files; counted with the rule at `error` on the tree the first slice
started from):

| File | Sites | Slice |
|------|-------|-------|
| `components/GlobalSearch.js` | 3 | 1 |
| `components/ItemIcon.js` | 1 | 1 |
| `components/MarketIndexes.js` | 1 | 1 |
| `components/PriceChart.js` | 1 | 1 |
| `pages/Screener.js` | 2 | 2 |
| `pages/HighAlch.js` | 2 | 3 |
| `pages/ShopDeals.js` | 1 | 4 |
| `pages/Search.js` | 1 | 5 |
| `components/LivePricesPanel.js` | 1 | 5 |
| `components/ItemSourcesPanel.js` | 1 | 5 |
| `pages/Methods.js` | 3 | 6 |
| `pages/Guides.js` | 2 | 6 |
| `pages/MyMethods.js` | 0, clean since slice 7 | 7 |
| `pages/ShareImport.js` | 0, clean since slice 7 | 7 |
| `pages/SavedItems.js` | 1 | 8 |
| `pages/FrequentItems.js` | 1 | 8 |
| `pages/Collections.js` | 1 | 9 |
| `pages/CollectionDetail.js` | 2 | 9 |
| `pages/Calculators.js` | 0, clean since slice 10 | 10 |

Slices 7 and 10 closed their three sites: the list is fetched by an effect that only sets state
when its answer lands, the share fragment is read once as a state initialiser, and a calculation
is keyed by what it asks for, its loading state derived from the key rather than set.

`Dashboard.js`, `DataTable.js`, `Settings.js` and every other component are already clean.
The patterns are React's "You Might Not Need an Effect": request state keyed by the request
(loading, error and data reset during render when the key changes), setters in the callback
that owns the event (a promise chain, an observer, a handler), and prop-owned state adjusted
during render. A slice that must keep an effect for a subscription keeps the subscription and
moves the setter into its callback.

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
  Closed for `/my-methods`, `/share` and `/calculators`: their controls are `FormControls`
  now (section 6.2), and their page stylesheets no longer paint a card or a control.
- **Money figures on these three pages** go through one seam, `frontend/src/gpFigure.js`
  (`money.js`'s format in the mono face), so the shared `Money` of slice 1 replaces them by
  changing one import. The seam retires with that change.
- **The production build loses the shared UMD globals** (found while taking evidence, not
  fixed here: it is a build matter outside this slice). In `frontend/dist` as built today
  the whole app chunk is wrapped as one CommonJS module, so `shared/methodCodec.js` and
  `shared/wikiUrl.js` see a truthy `module` and never set `self.MethodCodec` or
  `self.WikiUrl`: in the packaged app a share link does not decode and no `WikiLink` renders.
  The Vite dev server, where the end-to-end suite runs, is unaffected, so CI cannot see it.
  Reproduce with `npm run build --prefix frontend`, serve `dist` from the backend and read
  `typeof self.WikiUrl` in the console.
- **Naming.** The navigation keeps the pages' current names (Search, Screener, High Alch…).
  Renaming a page is wording, which a layout never touches and a slice changes only with its
  tests; "Search" becoming "Items" or "Market" is a slice-5 decision inside the direction.

## 6. Decisions of slices 7 and 10

Slices 7 (`/my-methods`, `/share`) and 10 (`/calculators`) were built on sections 1 to 4. This
section records what they decided where the direction left a choice, and the parts they added to
the design system for the slices after them. A later slice composes these before it draws.

### 6.1 The parts they added

| Part | Where | What it is for |
|------|-------|----------------|
| `PageHeader` | `components/PageHeader.js`, `styles/PageHeader.css` | The page header of section 2.2 as one component: the title, a one-line subtitle (`.page-lede`) saying what the page answers, the licence line under it, and the page's actions at the right (`.page-actions`, one primary at most). A link inside the subtitle is underlined: axe's `link-in-text-block` is serious. |
| `Section` | `components/Section.js`, `styles/Section.css` | One region of a page in its layout's own container: a `Card` in Cards, a `Panel` in Panels, a flat sheet (`.section--ledger`, no shadow, half the air) in Ledger. The content never changes between layouts. |
| `Field` (changed), `TextArea`, `Fieldset` | `components/FormControls.js`, `styles/components.css` | See 6.2. |
| `ItemPicker` | `components/ItemPicker.js`, `styles/ItemPicker.css` | An item picker: a labelled search field with Search (and Cancel when it opens inside something) and the catalogue's answers as the shared `DataTable`. A row, or its pick button, picks the item. `columns` add a picker's own figures, each with `value(row)` to sort by. Enter searches and never submits a form around it. |
| `MethodForm` | `components/MethodForm.js`, `styles/MethodForm.css` | A method's fields, drawn once for the editor (with `onChange`) and the import page (`readOnly`). |
| `ShareLinkField`, `ShareLinkDialog` | `components/MethodShare.js` | A share link as a field with a Copy action. |
| `SkeletonStats` | `components/SkeletonStats.js`, `styles/SkeletonStats.css` | Loading shaped like a strip of `Stat`s: one block per figure, a label bar, a tall figure bar, a short hint bar, on the shared shimmer. |
| `sortRows` | `frontend/src/sortRows.js` | In-memory sorting by a `DataTable` sort stack; a missing figure stays last either way. |
| `copyText`, `isWikiPage` | `frontend/src/clipboard.js`, `frontend/src/isWikiPage.js` | The one clipboard helper and the frontend's one read of the shared wiki guard. (`pages/Methods.js` still carries its own copy of the clipboard helper; slice 6 retires it.) |
| `GpFigure` | `frontend/src/gpFigure.js`, `styles/gpFigure.css` | The money seam of section 5: it retires when the shared `Money` lands. |
| `DataTable` props | `components/DataTable.js` | `sortable={false}`: a table whose order is the page's (a sum, a list being edited) shows no sort controls and no header buttons. `rowActionLabel` and `rowActionHeader`: what a row's button does and names its column when it is not "View details" (a picker's "Pick this item"). |
| `Modal` prop | `components/Modal.js` | `size="lg"`: the wide frame (`--dialog-width-lg`, 44rem) for a form with tables in it. |
| Icons | `components/icons.js` | `PlusIcon`, `CopyIcon`, `LinkIcon`. |

### 6.2 The form controls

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

### 6.3 My Methods and Share

- **The list is the shared `DataTable`**: cards in Cards, the table in Ledger and Panels, with
  the Table | Cards switch. It opens on profit per hour, best first; a method whose profit is
  unknown stays last on every profit key and shows an em dash, with a line under the table
  saying why — never 0.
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

### 6.4 The Calculators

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

### 6.5 What these slices retired

The page stylesheets of the three pages keep only layout: the cards they painted on the page
background, the controls they drew with `--border-strong` or `--border-color`, their own
badges, their own stat tiles and their own picker rows are gone, replaced by the shared parts.
`styles/layouts/cards/calculators.css` and `styles/layouts/panels/calculators.css` were
deleted: they arranged classes that no longer exist, and the base composition serves both.
