# RuneScape Calc — Complete App Documentation

> Generated 2026-10-06 by a full-codebase analysis (7 parallel agents: backend, frontend,
> docs/data inventory, live end-to-end testing, code review, API ecosystem research, UI audit).
> Every claim carries a `file:line` reference where possible. This is the working reference
> for the refactor into a money-making calculator.

---

# PART A — v2.0 REBUILD (2026-10-06, same day)

The v1 analysis below drove a full rebuild into **RuneScape Money Calc 2.0** — an RS3
desktop money-making calculator. Baseline tag: `baseline-pre-rebuild`. Build commits:
`d266f6f` (foundation+Vite) → `537b14b` (Electron+market engine) → `f1ea3bb`
(methods+guides+codec) → `ebbe4af` (all UI pages) → final (UI overhaul + exe).

## What changed vs v1 (every critical/important issue from §7 fixed)

| v1 issue | v2 fix |
|---|---|
| sql.js whole-file non-atomic persistence in OneDrive (Critical #1) | better-sqlite3, WAL, `PRAGMA foreign_keys=ON`; DB at `%APPDATA%\runescape-calc\data` (out of OneDrive); one-time legacy migration |
| No input validation (#2) | `backend/src/middleware/validate.js` — 422s everywhere; transactional reorder |
| Open CORS + 0.0.0.0 (#3) | 127.0.0.1 bind, origin allow-list |
| Error leaks / wrong upstream codes (#5) | Sanitized 500s, 502/504 classification |
| Reorder partial-write (#6) | Validate-all-then-transaction |
| No tests / dirty tree (#7) | **Jest + Supertest tests**, git baseline tagged |
| N+1 price fan-out (#4) | `GET /api/prices?ids=` batch endpoint; CollectionDetail uses it |
| Dead api.js / proxy / port drift | Single `frontend/src/api.js` client; CRA→Vite 7 (also fixes the dev-server/Tailscale machine bug) |
| Frequent-items tracked first match | Tracks the item actually viewed |

## New product (user's locked direction: RS3-only, desktop .exe, tray, skilling-first)

- **Desktop app**: Electron (`desktop/main.js`) — in-process Express backend, ephemeral-port
  fallback, single-instance, **close-to-tray** (data keeps collecting; balloon hint on first
  hide), Quit only from tray. Packaging via electron-builder: portable exe + NSIS installer
  in `dist-desktop/` (~121 MB, better-sqlite3 asar-unpacked, backend prod-deps pruned,
  gold-coin app icon). Build: `npm run build:desktop`.
- **Market data engine** (`backend/src/services/marketStore.js` + `poller.js`, schema
  `002_market.sql`): hourly full-market snapshots of all traded RS3 items (7.3k) written in
  bounded batches (250 rows per transaction) with an event-loop yield between them
  (`services/boundedWrite.js`), so the hourly tick never blocks a request past the vision's
  100 ms budget; per-item 90-day backfill (the 6h rate-limit marker is written only after a
  successful pull, so a failed fetch keeps its retry window; a pass that leaves items sparse
  retries them and ends `incomplete` with the remaining count in `backfill_sparse`, never
  `done`); deviation stats treat a stored non-positive price as unknown — snapshotMarket
  stores price 0 for a day the catalogue had volume but no price (a price-module outage) and
  the per-item backfill never overwrites it, so `statsFromSeries` reads the averages, 30d
  range, median and window-end prices from priced rows only — each end price carrying the
  day its quote was stored on (`firstPriceDay`/`lastPriceDay`, which the summary's guide
  movers date their figures by, while their `window` stays the stored window) — while
  volume and day counts keep every row, and a stored 0 can never drag a baseline into a
  fake surge/dump. The 90-day
  stats map behind the screener and summary is computed
  once per data change and cached in `marketStore` behind a cheap invalidation marker (UTC
  day + a write epoch bumped by every `price_history` write through the module + a
  `COUNT(*)` row check), so the full-window scan is not paid per view. A changed
  marker keeps serving the previous map and schedules one coalesced rebuild on the next
  event-loop turn (`setImmediate`), never running the scan on the request's stack;
  `startServer` also warms the map at boot (`warmStatsMap`, the same
  off-request-path shape), so the first view after a restart or a fresh install joins the
  warm scan instead of starting a cold one, concurrent views share one in-flight scan, and
  only a view that finds no map at all (before the warm-up starts, or after a failed one)
  starts the scan itself. The scan reads the window in keyset-paginated chunks of a few
  thousand rows with an event-loop yield between chunks (issue #925), so no single
  synchronous block grows with the catalogue — a view that joins a scan waits for its map
  in bounded hops instead of holding the loop for the whole window, and the rebuild holds
  its coalescing flag until it finishes so calls arriving mid-rebuild neither pay a scan
  nor queue a second one. Endpoints under
  `/api/market`: `screener` (sortable deviation/volume/alch-spread ranking + filters,
  per-item `signals` from `services/marketSignals.js` (surge, dump, accumulation, wide
  spread, thin, alch, overpriced, each with the triggering figure, its kind and age),
  a `signal=` filter composing with the sorts, and `signal_labels` — the labels that filter
  accepts, in the service's order, on every answer, so a screen offers exactly what this
  server filters by),
  `alch` (profit = highalch − price − rune cost; nature 562 / fire 554 prices cached; a rune
  with no exchange price makes the rune cost and profit null, never 0),
  `history/:id` (the last 90 priced stored points, read across the store's whole depth — a stored 0-price day is an unknown-price day, not a quote, so the window reaches past it — plus `days_stored`, the true stored-day count for the item, not the chart window, and `overlays` with 30/90/200-day moving averages and the 90-day median, computed over priced points only), `summary` (the dashboard digest: `most_active` and `potential_deals` unchanged, plus `most_traded` (up to 100 items by the stored trailing mean daily volume, with its window), `movers_guide` (largest absolute guide-price percentage change across the stored daily window, signed pct and window per row), `movers_live` (largest 5m-vs-1h reported-average mid move, aged by the feed's block times) and `volume_anomalies` (live 1h volume at least twice the stored daily average converted to an hour, with both figures and the ratio; fewer than three stored days is never flagged). Every figure carries its kind and age, and the lists are ranked as lightweight records with views built only for returned rows), the live-price archive read in its own router: `GET /api/market/archive/:id?from=&to=` (one item's captured live-price series from `services/liveArchive.js`, mounted at `/api/market/archive` in `src/index.js`: the hourly **change-only** capture of the reported-trade feed's /latest instant buy/sell prices into `live_price_archive` (schema 013) — a row only when a side's price changed, so idle items never write; 400-day retention, beyond the wiki's longest series; every point carries its kind and the per-side ages the feed reported; optional ISO `from`/`to` bounds the window (a date-only `to` covers that whole UTC day), `limit` caps the count). Both market-history reads answer local-first: the stored rows serve whether or not the catalogue is reachable — a fresh boot with upstream trouble included — the display name resolves from the warm catalogue when it happens to be available and stays null otherwise, and the 404 keeps only its healthy-catalogue shape (an id the app holds nothing for and the warm catalogue does not know); the ranged read of the same history path: `GET /api/market/history/:id?days=N` (1..400, the archive's retention; without `days` the legacy last-90 answer is unchanged) serves the last N UTC days from the app's own stores through `services/marketHistory.js` — the archive read is bounded (issue #573): ranges up to the default 90-day window serve every hourly archived row (`liveArchive.getSeries`, guarded at the capture's worst case of one row per hourly tick, 90 × 24) and longer ranges answer one point per UTC day, that day's newest capture (`liveArchive.getSeriesPerDay`), so a densely captured item's served point count is a documented constant with fewer, coarser points as the only visible difference; per UTC day the archive's rows answer when it has any (verbatim buy/buyTime/sell/sellTime plus `capturedAt`, `at`, a chart `price` (the midpoint of the stored priced sides; a stored 0 side is an unknown side, never a quote) and its age), else that day's daily `price_history` row (kind `daily`, with `at` and age; inside the wiki's 90-day window the existing backfill can fill these from upstream), else nothing; days with no stored point — and stored days whose price is unknown (missing or 0, the rule #921 gave the Screener's stats) — are grouped in `gaps` as `{from, to, days, kind: 'no stored data'}` and never become interpolated, 0-filled or 0-quoted points; `overlays` are counted in stored UTC days, never in served points (issue #1237): they are `chartStats.buildOverlays` over one point per stored day — the long ranges' own downsampling (`liveArchive.getSeriesPerDay` + the daily rows over the same merge) — over a span warmed 199 days before the window's start (`marketHistory.OVERLAY_WARMUP_DAYS`, the 200-day average's window minus its own day) so the 30/90/200-day moving averages and the 90-day median fill at the window's first point when stored history reaches back that far, mapped onto the served points by UTC day so every capture of a day carries its day's overlay value and the arrays stay index-aligned with `points` (each window still reads its priced points only: a window with no priced data answers null rather than averaging 0s in), and `sources` says what answered the range; it does not cover archive retention or pruning, the replay mode or any UI, `indexes` (the six wiki Grand Exchange market
  indexes with their day change, from `services/marketIndexes.js`: one `/latest` request
  for all six plus each index's cached `/last90d` series, refreshed on the same hourly
  poller tick; each served index carries `series_fetched_at`, the moment its own series
  was last fetched (null when never fetched), because a run whose series failed and backed
  off still moves the response's `fetched_at` and a stale day change must carry its own
  age. A read refreshes only what is due (a cold cache, a price the feed has not answered —
  a fetched-null price (the 0-priced-index shape) holds for the 5-minute refresh interval
  and is probed once per interval, never per read (#1238) — a series
  past its 30-minute TTL or failure back-off), so one unavailable series is marked stale
  instead of re-running the whole refresh on every read; only an empty cache turns an
  upstream failure into a 502/504), and `tables` (the curated price tables over Jagex's GE
  catalogue categories: `tables` lists the 51 documented categories with their stored
  counts, `tables/:categoryId` serves a category's members priced live from the item
  catalogue — see Curated price tables below). The `screener` and `alch` ranked lists are cached per query
  (every parameter plus the catalogue/stats/live epochs in the key, never `limit`/`offset`),
  so a later scroll chunk slices the same ranking instead of repeating the whole-catalogue
  pass (issue #876); the stats epoch is the map `marketStore.buildStatsMap` serves, so a
  stored-history change re-ranks the list when its serve-stale out-of-band rebuild replaces
  the map (issue #874). The `screener`, `alch` and `summary` item
  views (and the search routes' item views) carry the additive `exchange_status` field —
  items Jagex removes from the exchange, labelled from the GE catalogue membership walk;
  see Curated price tables below. `GET /api/market/offer_hint?itemId=` (its own
  `routes/offerHint.js`, mounted at `/api/market/offer_hint`) reads only the reported-trade
  feed the app already holds: suggested buy = the lower of the instant-buy price and the
  5-minute buy average, suggested sell = the higher of the instant-sell price and the
  5-minute sell average, so neither crosses its block average. Every figure carries its
  kind and age; a stale or missing side answers null with a stated reason, never a guessed
  price. It also answers `margin` (suggested sell minus suggested buy) and
  `margin_after_tax` (the margin less the one-unit Grand Exchange sale tax on the
  suggested sell, from `services/geTax.js`), each labelled `profit_kind: live-computed`
  with the older of the two sides' ages, and both null while either side is.
  `GET /api/market/flips` is the flip finder (Goal 6, part 1, `services/
  flipFinder.js`): it ranks the catalogue by after-tax profit per 4-hour buy-limit window —
  buy at the instant-sell price, sell at the instant-buy price, the Grand Exchange sale tax
  (services/geTax.js) off the sale, quantity = the item's wiki-stated buy limit, window
  profit = margin × limit — with a fill-time estimate per side from the reported-trade
  5m/1h per-side volumes and `thin`/`erratic`/`stale` risk labels at pinned thresholds
  (fill over 4 hours or unknown; a block average over 20% off the instant quote; a side
  older than 15 minutes). Items without a stored buy limit, a quote side or a positive
  price are excluded with a labelled reason (`no_limit`, `no_buy_quote`, `no_sell_quote`,
  `no_known_price`; exact counts, the list capped at 50 names). `sort=`
  window_profit|margin|margin_pct, `direction`, `members` and `limit`/`offset`; the
  response carries the snapshots' `fetchedAt`/`stale` and both block times. Backend only:
  no screen yet.

- **Seasonal patterns** (`src/data/seasonal-events.json`, `services/seasonalPatterns.js`,
  `services/seasonalHarvest.js`, `routes/marketSeasonal.js`, mounted at
  `/api/market/seasonal`): the Double XP and holiday event calendar - event type id/name,
  wiki link, and occurrences with announcement, start and end UTC days plus notes,
  carrying the wiki attribution line (Double XP read 2026-12-20; the pre-2019 holiday
  occurrences added from each year's page, the year lists from the Events navbox
  `https://runescape.wiki/w/Template:Events`, read 2026-12-21). The holiday history
  reaches back to each family's first dated event (Halloween 2001, Christmas and Easter
  2005); a year whose page states no end date is skipped rather than guessed, and years
  with no event (Halloween 2004/2013/2019, Easter 2013/2014/2018, Christmas 2003) are
  absent. `GET /api/market/seasonal`
  answers `current` and `upcoming` windows with their wiki links from the curated file
  merged with the harvested windows (`seasonal_occurrences`, schema 025), so it works
  before any history exists and never starts wiki work. `POST /api/market/seasonal/refresh`
  is the on-demand refresh path, and the startup refresh (`services/wikiRefresh.js`) runs the
  same harvest when `harvest_meta.seasonal_last_harvest` is missing or older than
  `REFRESH_MAX_AGE_MS`, so the calendar keeps extending itself.
  `GET /api/market/seasonal/harvest-status` serves the latest run's lifecycle
  (`status`, `failed_at`, `last_success`) and starts no wiki work. `last_success` is the
  last successful run's own record (`status`, `harvested_at`, `occurrences`, `event_types`,
  `empty_types`, `rows_by_type`) or null, so its figures are never read as a later run's:
  `idle` before any run, `running` while one runs, `done` when every listing parsed,
  `partial` when at least one type yielded rows but another came back empty, and `error`
  for a failed or crashed one, with `failed_at` as its own stamp when one was recorded (a
  stored `running` with no live run reads `error` and has none).
  A refresh reads each event
  type's `wiki_url` listing through the shared
  wiki client (one page at a time, under the same politeness budget and identifying
  User-Agent as every upstream call), parses the dated table rows into the same
  occurrence shape (announcement, start, end, notes, `wiki_url` of the yearly event page
  when the row names one) and upserts them by (type, start, end). Halloween's and
  Easter's listing pages carry no dates, so for those two types it reads the `Events`
  page (`https://runescape.wiki/w/Events`) once per refresh, takes the newest year page
  named in the type's column and uses that page's `{{Infobox Event}}` release and end
  dates as one window - at most one year page per type, and an unreadable index or one
  naming no year page leaves the type without rows for that run. It never sweeps, so a
  failed, empty or shrunken payload leaves the stored calendar intact. A run where some
  types yield rows and others come back empty upserts what it has, stamps the harvest and
  answers `partial`, naming the empty types in `empty_types` and carrying each type's
  dated-row count in `rows_by_type`; only a run where every listing is empty fails. A
  fetch failure answers 502 (504 on a timeout) through the shared handler. `accessed` is
  the last harvest's UTC day once one has run, else the file's access date.
  `?api_item_id=<id>` adds that item's track record per event type from the live-price
  archive above: for each observed occurrence the 7-day pre-window run-up, the
  during-window move and the 7-day post-window drift, each figure `{value, kind, age}`;
  occurrences the archive does not cover list as unobserved with null figures, never 0;
  the archive read is bounded (issue #621) the way the ranged history read is: the recent
  90 days serve every hourly row (guarded at the capture's hourly worst case) and older
  days answer one point per UTC day, so the multi-year window costs a documented constant
  of rows instead of the whole retained archive;
  a type needs `MIN_OBSERVATIONS` (3) observed occurrences before it is labelled
  `holding` or `broken` by `HOLD_RATE` (0.6, `holding` at or above it), and `broken` is
  never recommended. A malformed data entry fails the shape test, not startup. No UI yet.

- **Methods engine** (schema `003_methods.sql`, `routes/methods.js`, seeds in
  `src/data/seed-methods.json` + `services/methodsSeed.js`): 25 built-in seed skilling methods (plus wiki-harvested guides), every
  item id verified against the live item catalogue (`npm run verify:seeds`); live profit/iteration,
  profit/hr, xp/hr — every figure on the **price basis** (`services/priceBasis.js`, the owner's
  decision of 2026-12-29, issue #1513): real-time prices are what every money figure is computed
  from and the guide price the daily reference shown beside. An input is priced at its
  **instant-buy** price (what a buyer paid) and an output at its **instant-sell** price (what a
  seller received); an item with no trade on that side within 15 minutes (`FRESH_WINDOW_MS`, the
  item page's offer-hint window, pinned equal to `livePrices.REFRESH_INTERVAL_MS`) falls back to
  the guide price and says so; a wiki fixed cost overrides both and says so; with neither the
  price is null (never 0). The seam is pure (no I/O, no clock of its own: the route hands in
  `now`); `priceFor({ side, id, items, guide, fixedCost, now, guideTime })` answers
  `{ price, price_kind, price_time, price_age_seconds, guide_price }` with `price_kind` one of
  `instant-buy` / `instant-sell` / `guide` / `fixed-cost` / null, and `createPriceBasis({ latest,
  guideTime, now })` is one request's basis: a `price(entry)` function over its entries, a
  `child()` whose tally is one method's own, and `summary()` — the response's `price_basis`
  object: `{ basis: 'realtime' | 'guide' }` (`realtime` when any entry priced from a trade),
  the one-sentence `assumptions`, the live snapshot's `fetched_at` (null when the feed was
  unavailable) and the guide prices' `guide_fetched_at`, and `counts` of the entries on each kind
  (`instant-buy`, `instant-sell`, `guide`, `fixed-cost`, `unknown`) over everything the request
  priced (the filtered set, since the sort prices it all — not only the page). Every decorated
  input and output carries `price` (the basis price), `price_kind`, `price_time` (ISO),
  `price_age_seconds` and `guide_price`, `total = price × quantity`, and the tax is worked on
  that price; every method carries its own `price_basis` (its entries' counts). The routes
  (`loadPriceBasis()` in `services/methodView.js`) read the live quote **once per request** —
  `livePrices.getLatest()`, the item page's own cached bulk read under the shared politeness
  budget, never per item — in `GET /api/methods`, `GET /api/methods/:id`, `POST /api/methods`,
  `PUT /api/methods/:id` and `POST /api/methods/:id/duplicate`, each answering `price_basis` at
  the top level; an unavailable feed answers a guide-only basis (`basis: 'guide'`,
  `fetched_at: null`, every entry `price_kind: 'guide'`) instead of failing, and the service's
  failure hold-off keeps an outage from becoming a request per attempt. Every calculator route
  is on the same basis (issue #1514, the **Calculators** entry below); a caller that hands
  `decorateMethod` no basis at all prices on the guide prices alone through the same seam.
  A method with any unpriced entry (item missing from the catalogue or no live
  price, and no wiki fixed cost) answers `prices_known: false` with null profit figures instead of
  folding the unknown in as 0, and sorts last on the profit keys; seeds read-only (403), custom
  CRUD (422-validated), duplication (the copy's name through
  `services/copyName.js`, the one shared `'<name> (copy)'` builder that
  reserves the suffix and truncates on a code-point boundary so a surrogate
  pair is never split, issue #1185). An entry that neither the catalogue nor a wiki value can
  price — a value-0 untradeable like Sign of the porter V — no longer drops its whole
  money-making-guide variant (#1448): the variant stores with the entry carried price-unknown on
  a stable pseudo id (no price of any kind is stored; the wiki's 0 is its "no value" encoding),
  so decoration answers `prices_known: false` through the same rule, while a structurally
  unusable entry (no name, quantity ≤ 0) still skips its row. The recipes path keeps its
  stricter rule: a recipe row whose entries are not all catalogue-priced is skipped. Wiki rows
  upsert by their stable identity — source, wiki page and variant key (for a money-making guide
  the wiki's version label, else a hash of the entries, an unpriceable one entering the hash on
  its pseudo id); when one page's rows repeat a version label, the first keeps the bare label and
  a repeat gets a deterministic ` #2`-style occurrence suffix (never stealing a key another row
  owns bare); on a later harvest a row whose label and figures (inputs/outputs) are unchanged
  keeps its stored key even when a sibling's relabel, removal or reorder would have moved the
  suffix (#1255), and only rows the stored set cannot pin fall back to the occurrence rule,
  suffixing past the pinned keys — so every variant row stores on its own, the counter reports
  what is stored, and re-harvests keep row ids and slugs. Duplicate bucket rows (the Cargo
  cache repeating a row) dedupe on that identity — page, version label and figures together,
  so two same-figure variants of one page whose labels differ never collapse (#1419); recipe
  rows dedupe on figures alone, which there is the identity (a recipe's variant key is a hash
  of its priced entries).
- **Wiki guides** (schema `004_guides.sql`, `services/wiki.js`, `services/guideSync.js`,
  `routes/guides.js`): discovers 590 structured money-making guide pages on runescape.wiki
  via template `embeddedin`, parses wikitext+HTML (requirements/category/members/stated
  profit) with graceful degradation; background full pass in index order, resumable after
  interruption; modify-with-snapshot,
  refresh (keeps edits), reset-to-original, duplicate-as-copy (the copy's
  name through the same `services/copyName.js` builder). **The stated-profit cross-check**
  (issue #1513): a guide is one wiki page, and the methods harvest stores that page's
  money-making setups as `wiki-mmg` methods (one per variant), so `GET /api/guides` and
  `GET /api/guides/:id` decorate those methods on the request's one price basis
  (`attachCrossCheck`: the live quote read once per request, never per guide) and answer
  `cross_check` on each guide — `{ variants: [{ method_id, name, version, stated_profit,
  profit_per_hour, profit_per_hour_after_tax, prices_known, price_basis }] }` for the page's
  visible setups in id order, or `null` for a page with none (or a player's copy) — and the
  list body carries `price_basis` over every variant it priced (`null` when it priced
  none). A guide and a method are the same page when their wiki page ids agree, or while
  either has none, when their titles do (the review ledger's rule); the methods' runtime
  identity columns are ensured first, so a database that never ran the methods seed
  answers too.
- **Wiki content is on-demand, never per page view** (`routes/methods.js`, `routes/guides.js`):
  the list reads serve what is on disk — `GET /api/methods` starts no harvest and `GET /api/guides`
  starts no sync and reports no `syncing` field, so a plain cross-site GET cannot drive wiki work
  past the local API guard. (The price basis each list prices on reads the live quote through
  the cached `livePrices.getLatest()` — at most one bulk request per endpoint per in-use
  interval, the item page's own read — which is the market feed, never wiki work.) First import is the startup refresh below; later runs are the pages'
  own buttons (`Harvest from wiki` on Methods, `Sync from wiki` on Guides), which POST
  `/api/methods/harvest` and `/api/guides/sync` and then poll their status endpoints.
- **Method review ledger** (`src/data/method-reviews.json` plus the batch folder
  `src/data/method-reviews/`, `services/reviewLedger.js`,
  migration record `026_method_reviews.sql` (column `wiki_revision_id` recorded by
  `027_method_review_source_state.sql` — whose column comment ("the wiki revision id a
  guide was fetched at") predates issues #1308 and #1334 and is kept only because an
  applied migration is immutable; the column holds the reviewed-content fingerprint
  described below — `wiki_page_id` by
  `028_wiki_page_identity.sql`): the repository file that gives every
  wiki-sourced method, variant, guide and recipe one status — `verified` (reviewer, date and
  the recorded source state checked), `outdated` (with the reason), `duplicate` (with the identity
  key of the entry it duplicates) or `unreviewed` (the default). Since issue #1274 the
  ledger is the main file plus the batch folder beside it: `loadLedger` reads
  `method-reviews.json`, then every `*.json` in `method-reviews/` in file-name order
  (the full audit's `batch-<n>.json` files, zero-padded to three digits, one audit pull
  request per file — a batch file is an object with an `entries` array of the main file's
  entry shape, its other fields ignored), and concatenates their entries after the main
  file's. `validateLedger` runs on the combined ledger, so the rule is unchanged: a
  duplicate identity that spans two files fails exactly as it would inside one file, one
  bad batch file (unreadable, or without an `entries` array) fails the whole ledger, and
  nothing is applied while the problems are logged. An entry's identity is the
  game plus the canonical wiki page title the rows store (`methods.wiki_page` /
  `guides.wiki_key`), the wiki version label of a folded variant (null for a whole page),
  an optional positive page id (`{seed: '<slug>'}` for a built-in seed) and an optional
  `variantKey` naming one stored occurrence (`methods.variant_key`); `duplicateOf`
  stores `reviewLedger.identityKey`. Matching prefers the page id: when both the entry and
  the stored row carry one, the id decides (a renamed page keeps its id), and the title
  only matches a row with no id (or an entry with none) — a known id mismatch is never
  papered over by the title. A method entry names exactly one occurrence — the row whose
  stored variant key equals the entry's `variantKey`, or else the version label, which the
  label's first occurrence on the page owns bare; a page that repeats a version label
  stores its later rows under ` #2`-style occurrence keys (see the methods bullet above),
  which no version string names and which stay unreviewed until an entry carries their
  `variantKey`. A page-wide entry (version null, no `variantKey`) matches every variant of
  its page, and entries are applied page-wide first and occurrence-specific after, so an
  occurrence's own status wins regardless of the entries' order in the file.
  `validateLedger` reports every problem with the
  entry's path (unknown kind or status, a `verified` entry without reviewer/date/revision,
  `outdated` without a reason, `duplicate` without a target or with an unknown one, a
  repeated identity, a non-positive page id, a history that ends on another status), and an
  invalid ledger is logged and never applied. The ledger is applied after every methods
  harvest and guides sync, after the built-in seeds are inserted and on the startup
  refresh: matching rows get their entry's status, every other wiki-sourced row is
  `unreviewed`, and applying twice changes nothing. Only a `verified` wiki entry is
  gated by the recorded source state: it is written only when the row's
  `wiki_revision_id` matches the entry's `wikiRevisionId`, a row with no recorded state
  is left `unreviewed`, and a mismatch leaves it `unreviewed` with `review_reason`
  'source changed since review'. An `outdated` or `duplicate` entry applies whatever the
  row records: neither claims the current source was reviewed (`outdated` says the source
  has moved on, `duplicate` that another entry supersedes it), so there is no review of
  the current revision for a mismatch to invalidate. Matching trims the entry's page title
  the way `identityKey` does, and an entry that matches no stored row is named in the
  result's `unmatched` list and logged once per application as one summary line — the
  count plus the first five identity keys, never one log line per entry (issue #1449:
  on a database with no harvested rows every shipped entry is unmatched, and the
  per-entry logging alone — 4,768 lines per application on the completed audit's
  ledger — spent enough reporter wall time to push the backend test suite past CI's
  15-minute job timeout) — so a stale entry is visible instead of silently
  reported as applied. Methods and guides expose
  `review_status`, `reviewed_at`, `review_reason` and `duplicate_of`; a custom method or a
  guide copy answers null for all four. The recorded source state (`wiki_revision_id`) and
  the stable page identity (`wiki_page_id`, written by the methods harvest from the
  `wiki_titles` resolution and by the guides sync from the parsed page) are stored on the
  row for the ledger's use and read directly from the database; neither is part of the API
  view. The recorded source state is always the live page's reviewed-content fingerprint
  (issue #1334): every guides sync and every methods harvest rewrites it, for new and
  existing rows alike, so one page records one value on every install — an install that
  synced under an older convention (a page revid, or a fingerprint that included the
  stated profit) converges on its next sync or harvest, and an entry recorded under that
  older convention no longer matches its row until the reviewer re-records it. It is a
  fingerprint of the row's reviewed content only (issue
  #1308): for a method or recipe, the harvested name, skill, category, members flag,
  requirements, inputs/outputs with quantities, description and the method's own shape
  (base XP, iterations per hour, intensity, version, version label, variant label and
  variant key) — the fields `wikiHarvest.js` `reviewedContent` collects, hashed page-grain
  by `pageSourceRevisionId` so any variant of the page moves it for the whole page; for a
  guide, the name, category, members flag, requirements and
  description (`guideSync.js` `guideContentFingerprint`). The wiki's stated profit and
  hourly rate are its live Grand Exchange snapshot, not reviewed content, so they are
  excluded and a refresh that moves only them moves no recorded state — a verified entry
  stays verified with its review date; a change to a reviewed-content field still returns
  the entry to `unreviewed`. The columns are added by an idempotent
  PRAGMA-guarded step (SQLite has no `ADD COLUMN IF NOT EXISTS`; the migration file records
  it the way `006_wiki_identity.sql` and `020_offer_reader_ingest.sql` do). Nothing is
  hidden, ranked or labelled by the status yet.
  The **full audit's tooling** is `backend/scripts/review-batch.js` (issue #1253), which
  reads the data directory `RS_CALC_DATA_DIR` names and never writes the live one. `list`
  prints one JSON line per wiki-sourced row still needing review — `review_status`
  'unreviewed', or `review_reason` 'source changed since review' — as `kind`, the ledger's
  own `identityKey` (through `reviewLedger.identityKey`; a repeated label's later row and a
  label-less row spell their `variant_key` occurrence in the key's tail, the way #1265's
  matching addresses them), `page`, `version`,
  `wiki_page_id`, the recorded `wikiRevisionId` fingerprint, the canonical wiki address and
  the title; seeds, custom methods and guide copies are never listed. Batch ownership is
  pinned to identityKeys rather than row indices (issue #1439): batch `n` owns every list
  row whose identityKey sorts strictly after the end boundary of the previous merged batch
  — the greatest batch number below `n` in the shipped folder — through the boundary batch
  `n`'s own file records (`lastIdentityKey`, the value the worksheet stamps; a file
  without the field derives it from its entries' greatest `identityKey`), so a row a
  harvest adds or removes mid-audit shifts no merged batch's rows — a row added inside a
  merged batch's range is that batch's unfinished work, reported in its own validation,
  and the next cut begins where the last merged batch ended. `batch <n>` prints batch
  `n`'s worksheet — when the folder holds `batch-<n>.json`, exactly that file's own range
  (a re-key reproduces the batch's rows even though the list moved); otherwise the first
  `--size` rows after the previous merged batch's boundary — as the document
  `{ batch, size, total, count, afterIdentityKey, lastIdentityKey, rows }`. `validate
  [<file>] --batch <n>
  [--size 30] [--shipped]` copies the data directory into a fresh temp folder, applies a
  ledger to the copy only (its own `better-sqlite3` handle, so the cached opener — and the
  live database — are never touched), and reports as one JSON document the batch rows
  still `unreviewed`, the batch's `outdated` and `duplicate` rows (honest review results,
  reported separately and never a failure), the entries that matched no row, the entries
  whose `wikiRevisionId` no longer equals the row's recorded fingerprint (the rows left
  'source changed since review', each with the fingerprint to copy), and the duplicate
  count among the rows the app serves (seeds included), plus the two boundaries the batch
  was validated between (`afterIdentityKey`, `lastIdentityKey`). A batch is complete when
  every
  row is reviewed; `outdated` and `duplicate` are review results, not failures. It exits
  1 when a batch row is still unreviewed, an entry matched nothing, or the ledger itself
  does not hold together, 0 on a complete batch, 2 on a usage error — an unreadable ledger
  file, no database in the data directory, or a `--shipped` batch with no `batch-<n>.json`
  in the folder and none named (a batch validates only as its own written file; `batch
  <n>` is how an uncut batch's worksheet is seen). Without `--shipped`,
  `<file>` is the whole ledger to
  apply and batch `n` stays the n-th `--size` slice of the list — the legacy form, where
  no batch files exist to pin boundaries to. With `--shipped`, the ledger is the shipped
  one the app loads — the main file
  (`RS_CALC_REVIEW_LEDGER` overrides it) plus every `*.json` in the batch folder beside
  it, in file-name order — and `<file>` is the batch file under review, appended after the
  folder's files; a file that already sits in the folder is not added twice, so the
  command validates the batch as merged. The audit procedure is in README.md, Development,
  "The wiki content audit": run the methods harvest and the guides sync by hand against a
  scratch `RS_CALC_DATA_DIR` (a single server start runs both through the startup
  refresh), then `list` for the count, `batch <n>` for the worksheet to paste into the
  batch's issue, the batch written as `src/data/method-reviews/batch-<n>.json` (one entry
  per line, in the worksheet's order, with the worksheet's `lastIdentityKey`), and
  `validate --shipped` on it before opening the
  pull request — one pull request per batch of about 30 entries, adding exactly one batch
  file and touching nothing else under `backend/`; batch `n` is cut only after batch
  `n-1` has merged, since a new batch begins where the last merged one ended.
  The audit's **one-pass sweep** is `backend/scripts/review-sweep.js` (issue #1444): it
  scans the same rows `review-batch.js list` prints — every wiki-sourced method, variant,
  recipe and guide in the data directory, whatever its review state — against its live
  wiki page through `services/wiki.js` under the shared politeness budget (one
  resolveTitles pass in batches of 50, one raw-wikitext read per page, the live
  Category:Obsolete money making guides membership, the rendered stated profit of the
  listed pages) and applies the audit's own rules: a page tagged with a maintenance flag
  ({{Obsolete}}, {{Outdated}}, {{Cleanup}}, {{Under construction}}, {{Incomplete}},
  {{Rfd}}, plus a byte-level backstop over the same words) files its rows outdated with
  the flag quoted, an {{Mmgtable}} block carrying `Exclude = Yes` files every row of its
  page outdated (the batch-006 rule), a page listed in the obsolete category with no
  Exclude whose every rendered table states a profit above zero is an unexplained listing
  (outdated), and a page the wiki answers as missing is outdated; an
  invocation that never closes is skipped and recorded in the scan and check
  reports (page, position, the bounded opening; the census continues past
  it, issue #1459) — emitting the
  wrapper-shaped `batch-<n>.json` files that finish the audit, chained from the last
  merged batch's boundary with the in-flight batches' identityKeys excluded; every
  emitted entry carries `reviewer: "review-sweep"` (issue #1456), the field the check
  identifies the sweep's own verdicts by (the batches the scanner wrote before the
  field existed, 045–162, were back-filled by `scripts/mark-sweep-entries.js`, a
  rewrite through the scanner's own file renderer).
  `node backend/scripts/review-sweep.js check [--cache <file>]` is the acceptance re-run
  over the combined shipped ledger: it validates the ledger holds together and re-checks
  every `verified` entry against the page census under the same rules, exiting 1
  with each violation named. A page that is gone or unreadable violates whatever status
  wrote the entry, a hand review included (issue #1455) — the hand review was of a page
  that no longer describes anything. Over a readable `--cache` file the re-run is
  offline: the scan's recorded page states are the only evidence, so it costs no second
  read of the pages, and a `verified` entry whose page the cache does not hold is named
  in the report's `unchecked` list with the same non-zero exit — never fetched live,
  never passed silently. A status a hand batch wrote outranks the
  scanner (issue #1449): the census still runs over the entry's page, but a mechanical
  disagreement with a hand-written review — the scanner cannot weigh a flag's placement
  the way the hand review did — is named in the check report's `handReviewStanding`
  list, never a violation and never a flip; the hand review stands until a hand review
  changes it, and only a status the sweep itself wrote is re-judged mechanically. The
  sweep's entries are the ones whose entry-level `reviewer` field reads "review-sweep"
  (issue #1456): `check` reads that field alone, never the history notes' text — a hand
  note that opens the same way is still hand, a sweep entry whose note is edited is
  still the sweep's, and a hand review that re-reviews a sweep-written entry writes its
  own reviewer into the field, handing the row back to the standing rule.
  `node backend/scripts/review-sweep.js compare [--report <file>] [--cache <file>]` (issue
  #1458) is the field-by-field re-read the sweep's page census narrowed away: for every
  sweep-verified **method** entry in the combined ledger it matches the stored row through
  the review ledger's own matching, re-reads the page through the Bucket client the
  methods harvest itself reads (one request per page, a previous run's rows reused from
  the `--cache` file), and compares page id, name, category, members flag, stated profit
  and requirements — the page side re-derived through `services/wikiHarvest.js`'s own
  pure parsers — reporting drifted rows (identity, field, stored vs page) for a hand
  review; recipes, guides, hand-written reviews and sweep-written `outdated` entries are
  never requested, no status is ever changed and no ledger file is written (exit 0 when
  the run completed, 2 on a usage or load error).
- **Startup wiki refresh** (`services/wikiRefresh.js`): after the market poller/backfill,
  every server start re-runs the methods harvest (`services/wikiHarvest.js`) and the guides
  sync in the background when their stored timestamps (`harvest_meta.methods_last_harvest`,
  `guides_sync.last_sync`) are missing or older than `REFRESH_MAX_AGE_MS` (7 days); it never
  blocks server readiness and never crashes the process on failure. The seasonal calendar
  harvest is kicked by the same pass when its stamp is stale (see Seasonal patterns). An
  interrupted pass
  repairs itself: a stored `syncing`/`running` with no live in-process run is reported as
  `error` by the status endpoints, and the next sync resumes from the stored cursor instead
  of restarting — the cursor is only trusted when the freshly fetched index still has the
  anchor entry (`guides_sync.sync_cursor_anchor`) at the cursor position, so a wiki index
  that changed between passes restarts the pass rather than skipping a page.
  Every harvest-status read answers the shared shape (`services/harvestStatus.js`): the
  latest run's `status` and, for a failure, its own `failed_at`; the running run's
  `progress` while it runs; and the last success's stamp and counters under `last_success`
  (a snapshot written only by a successful run), never at the top level, so a failed run is
  never read as having produced the previous success's figures. The flat
  `harvest_meta.<area>_last_harvest` stamp stays beside the snapshot for the readers that
  age a store by it.
- **Shop prices** (`services/shopHarvest.js`): the wiki's `storeline` bucket is harvested
  into `shop_lines` on the same startup refresh when `harvest_meta.shops_last_harvest` is
  missing or older than `REFRESH_MAX_AGE_MS`, and on demand via `POST /api/shops/harvest`;
  `GET /api/shops/deals` only serves what is on disk and never starts a harvest. The
  screener's profit, margin and profit-per-stock figures (and so its `min_profit` filter and
  sort keys) are computed on the Grand Exchange sale after the sale tax
  (`services/geTax.js`), and each row carries the per-unit tax as `tax_per_unit`. The
  catalogue is joined per request, so a stored line whose item the live catalogue no longer
  prices (a delisting, or a dump glitch the catalogue answers as null) is skipped like a
  line whose item vanished — never served with figures derived from a 0 gp price — and
  returns on its own when the catalogue prices the item again.
- **Drop tables** (`services/dropHarvest.js`): the wiki's `dropsline` and
  `infobox_monster` buckets are harvested into `monster_drops` and `monsters` on the same
  startup refresh when `harvest_meta.drops_last_harvest` is missing or older than
  `REFRESH_MAX_AGE_MS`, and on demand via `POST /api/drops/harvest`; the status read is
  `GET /api/drops/harvest-status`. Each drop line is parsed out of its `drop_json`
  (quantity range, rolls, the rarity text and its exact fraction when the text is one,
  `N/M` integers included, else the first exact statement in `Alt Rarities`) and
  joined to the item catalogue by normalized name; an item the catalogue does not know
  keeps a null `item_id` and is counted in `drops_unresolved`. The store is only replaced
  after both buckets have downloaded whole, and rows keep their identity
  (`page_name` + a hash of the raw line) across harvests. `drop_json`'s wiki-stated
  `Drop Value` is stored per line in `monster_drops.drop_value`, a PRAGMA-guarded column
  (`ensureDropValueColumn`, recorded by `015_drop_values.sql` because SQLite has no
  `ADD COLUMN IF NOT EXISTS`). `GET /api/calculators/drops` serves the store (see
  Calculators below).
- **Archaeology collections** (`services/archaeologyHarvest.js`, schema `017_archaeology.sql`):
  the wiki's `infobox_collection`, `infobox_collection_artefacts`, `recipe` and
  `infobox_artefact` buckets are harvested into `archaeology_collections`,
  `archaeology_collection_artefacts`, `archaeology_artefacts` and
  `archaeology_artefact_materials` on the same startup refresh when
  `harvest_meta.archaeology_last_harvest` is missing or older than `REFRESH_MAX_AGE_MS`,
  and on demand via `POST /api/archaeology/harvest`; the status read is
  `GET /api/archaeology/harvest-status`. It mirrors the wiki's own collection-cost
  module: `Museum - Training Weapons` and pages in `Category:Recurring content` are
  excluded, each artefact's damaged input is not counted as a material, and chronotes
  join on the recipe's page name. Artefact and material names resolve to catalogue item
  ids where possible (an unresolved name keeps a null id and is counted); collection
  names stay wiki page names. The store is only replaced after every bucket and the
  catalogue have downloaded whole, and rows keep their identity (page names) across
  harvests. The market tables routes serve the store as curated price tables — one per
  collection, its artefacts priced live from the item catalogue with their wiki-stated
  chronotes (see Curated price tables above); the collection calculator is the next part
  of Goal 7.
- **Invention disassembly** (`services/disassemblyHarvest.js`, schema `018_disassembly.sql`):
  the wiki's `disassembly` bucket is harvested into `disassembly_items` on the same startup
  refresh when `harvest_meta.disassembly_last_harvest` is missing or older than
  `REFRESH_MAX_AGE_MS`, and on demand via `POST /api/disassembly/harvest`; the status read
  is `GET /api/disassembly/harvest-status`. A bucket row's identity is its item name, its
  Invention level and a content hash of the whole row (`profile_key`): one item can carry
  several profiles (level tiers, a jewellery and an unstrung-jewellery profile of the Onyx
  amulet), while the bucket repeats some byte-identical rows, which the hash collapses.
  Names resolve to catalogue item ids by normalized name (an unresolved name keeps a null
  id and is counted). The repeated material fields are kept as JSON arrays,
  `estimated_cost`/`recurring_cost` stay the wiki's own text, and the bucket's `json`
  column is kept verbatim in `raw_json` — it holds the item's resolved weights, the wiki's
  own master modifier and its junk-chance array. The wiki's per-category chance table
  (`Module:Disassembly material calculator/data` + the rarity map
  `Module:Disassemble/matinfo`) is repository data beside the store,
  `backend/src/data/disassembly-chances.json`, derived by the pure
  `services/disassemblyChances.js`; tests pin its derived totals and master modifiers to
  the `mastermod` values the harvested rows state. The store is only replaced after the
  bucket and the catalogue have downloaded whole. No route serves this data yet: the
  cost-per-component calculator is the next part of Goal 7.
- **Equipment stats** (`services/bonusesHarvest.js`, schema `016_equipment_stats.sql`): the
  wiki's `infobox_bonuses` bucket is harvested into `equipment_bonuses` on the same startup
  refresh when `harvest_meta.bonuses_last_harvest` is missing or older than
  `REFRESH_MAX_AGE_MS`, and on demand via `POST /api/bonuses/harvest`; the status read is
  `GET /api/bonuses/harvest-status`. Each row keeps the bucket's identity
  (`page_name` + `page_name_sub`, which distinguishes charged or degraded versions), the
  equipment fields it states (slot, type, combat class, weapon damage/accuracy/style/speed
  and range, armour, life points, style bonuses, tier, degradation charges, invention tier,
  PvM/PvP damage reduction) parsed to numbers, and the raw `json` verbatim. `api_item_id` is
  the RS3 catalogue id resolved from `page_name` by normalized name; a page the catalogue
  does not know keeps a null id and is counted in `bonuses_unresolved`. The store is only
  replaced after the bucket has downloaded whole, and rows keep their identity across
  harvests. `GET /api/items/:itemId/bonuses` serves one item's rows (see below); item-page
  stats and comparisons come with later parts of Goal 5.
- **Farming seed data** (`services/farmingSeedHarvest.js`, schema `014_farming_seeds.sql`):
  the wiki's `infobox_seed` bucket is harvested into `farming_seeds` on the same startup
  refresh when `harvest_meta.farming_seeds_last_harvest` is missing or older than
  `REFRESH_MAX_AGE_MS`, and on demand via `POST /api/farming/harvest`; the status read is
  `GET /api/farming/harvest-status`. One row per seed page (`page_name` is the identity):
  the seed name, Farming level, patch list (a JSON array, the bucket repeats the field), seed
  amount, growth cycles and their length in minutes, the wiki-stated yield text, the plant,
  check, harvest and patch experience, and the raw `protections_json` and `crop_json`
  verbatim (payments carry their gemw price marker, flower protections and the harvested
  crops). `crop_names_json` and `crop_item_ids_json` are aligned arrays: each crop name
  resolves to an RS3 catalogue id by normalized name where possible, and an unresolved crop
  keeps a null id and is counted in `farming_seeds_unresolved_crops` instead of being
  dropped. A row whose JSON column is malformed is skipped with a count
  (`farming_seeds_skipped`), never fatal to the sweep. The store is only replaced after the
  bucket and the catalogue have downloaded whole and every row is parsed, so a failed or
  unreadable upstream leaves the previous store untouched. `GET /api/calculators/farming`
  serves it read-only (it never starts a harvest). Data from the RuneScape Wiki.
- **Curated price tables** (`services/geCatalogue.js`, `services/geCatalogueHarvest.js`,
  schema `021_ge_catalogue.sql`, category constants (frozen at load) in `src/data/geCatalogueCategories.js`):
  Jagex's documented Grand Exchange catalogue is walked category by category on the same
  startup refresh when `harvest_meta.ge_catalogue_last_harvest` is missing or older than its
  configurable threshold (`RS_CALC_GE_CATALOGUE_MAX_AGE_MS`, default 7 days; invalid values
  fall back to the default), and on demand via `POST /api/market/tables/harvest`; the status
  read is `GET /api/market/tables/harvest-status`. `catalogue/category.json` supplies each
  category's per-letter item counts, and only non-empty letters' 12-item pages are fetched —
  one request at a time through the shared politeness budget, roughly 3.4k page requests for
  the full catalogue — reading only the numeric game id (the app's `api_item_id`), name and
  members flag per item: the endpoint's echoed `type` is ignored (the GEDB reports
  "Miscellaneous" for categories 42-50) and its prices are ignored (the read route prices
  from the item catalogue). The store lands only after a full successful sweep: rows are
  collected whole, then one transaction deletes every stored `(category_id, item_id)` absent
  from the sweep and upserts the rest, keeping row ids stable; a malformed-but-200 body
  rejects into the error path instead of reading as empty, so the store never clears.
  `GET /api/market/tables` lists the 51 documented categories plus rares, dyes, one table
  per boss in the drop store and one per Archaeology collection in the collection store,
  each with its stored count, and the harvest lifecycle; the boss and collection lists and
  the per-category membership counts are built once and reused across requests — rebuilt
  when their source stores' row counts or their harvest's `harvest_meta` stamp
  (`drops_last_harvest` / `archaeology_last_harvest` / `ge_catalogue_last_harvest`)
  changes — so no read rescans `monsters`, `monster_drops`, the archaeology store or
  `ge_category_items` per request;
  `GET /api/market/tables/:slug` serves the members priced live from the item catalogue per
  request — one shared `price_meta` object on the response (`guide price (daily)` with the
  catalogue snapshot's `fetched_at` and `age_seconds`; `price_meta`, not `price`, because
  each item's `price` is a bare number), each item carrying `price`/
  `prices_known` (an unpriced member answers `prices_known: false` with a null price), the
  `members` filter, pagination and name ordering, 404 on an unknown slug. Bosses and
  collections are matched on the slugified request key — the key is run through the same
  slugify as the ids and page names it is compared against (the one shared builder,
  `services/slugify.js`: lowercase, non-alphanumeric runs collapsed to one dash, capped at
  64 characters, `'method'` as the never-empty fallback — the same slug the stored data
  uses, so a served id always agrees with the stored slug space; issue #606), so a space-,
  underscore- or dash-spelled multi-word name (`Giant mole`, `Giant_mole`, `giant-mole`,
  case-insensitive, with or without the `boss:`/`collection:` prefix) resolves without
  pre-slugifying. Because the cap can collapse two distinct page names onto one slug, the
  boss and collection ids are made unique per list: the first name in page-name order keeps
  the plain capped slug and each later one appends a short hash of the full page name, so
  the list never repeats an id and each id opens its own table (issue #685); the exact
  id/name/page name and the full uncapped slug are matched before the capped fallback.
  Rares and
  dyes are static named sets shipped as `src/data/rares.json` / `src/data/dyes.json`: each file
  is an attributed envelope (`source`, `sourceUrl`, `accessed`, `licence`, `attribution`,
  `items`) whose `items` are `{item_id, name}` pairs hand-transcribed from the wiki's
  discontinued-items and dyes pages (the "Data from the RuneScape Wiki" line is the
  `attribution` field), with the ids being the game's own item ids; per-boss tables are
  derived at request time from the `monster_drops` store;
  per-collection tables join the harvest's membership (`archaeology_collection_artefacts.item_id`)
  to the catalogue and carry each artefact's wiki-stated `chronotes`, a member whose item id
  never resolved or whose catalogue row is unpriced staying listed with `prices_known: false` —
  all with no new upstream calls. The market home shows the tables beside the item search (the
  design direction's slice 5): rares, dyes, boss drops and collections as chips with their
  counts, Jagex's categories as one select, and the open table as the shared table priced at
  the guide price. The
  same harvest labels items Jagex removes from the exchange (`services/exchangeStatus.js`,
  schema `022_exchange_status.sql`): after each full successful sweep the app's wiki catalogue
  is diffed against the fresh membership — a catalogue item the walk lacked is stored 'removed'
  with the stated reason ("absent from Jagex's catalogue walk of <sweep timestamp>") and the
  sweep timestamp as the label's age, a present item 'active'. Only a full successful sweep
  writes (a failed sweep writes nothing, so old rows keep their original ages), the table is
  rewritten whole each sweep, and an item no successful sweep ever covered has no row at all —
  never a guess. The search (`GET /api/search`, `GET /api/search/:itemId`) and market
  (`screener`, `alch`, `summary`) item views carry the status as the additive `exchange_status`
  field (`{status, reason, sweep_at}` or null; `/api/search/all` previews and the tables'
  members stay without it — the latter are membership rows, active by construction). The label
  says the item left the EXCHANGE, not the game: removal from the exchange is not proof of
  removal from the game, and items can return — a later sweep containing the item flips it
  back to 'active' at the new sweep's age. No UI badge yet: it waits for the design lead.
- **Jagex news feed** (`services/newsHarvest.js`, schema `019_news.sql`, `routes/news.js`):
  Jagex's official RuneScape news RSS
  (`https://secure.runescape.com/m=news/latest_news.rss`, RSS 2.0) is harvested into
  `news_items`, keyed by the item's `guid` (the feed sets it equal to the canonical news page
  link). Each row keeps the title, category, summary, link, the RFC-822 `pubDate` as an ISO
  `pub_date`, the enclosure image URL and `created_at`, the store's own fetched-at stamp. The
  harvest runs on the startup refresh when `harvest_meta.news_last_harvest` is missing or
  older than the feed's own `<ttl>` (default 30 minutes) and on demand via
  `POST /api/news/harvest`; `GET /api/news/harvest-status` serves the shared status shape
  (`news_status`, `news_failed_at`, the last success's snapshot with `news_imported` and
  `news_progress`, and the feed's `news_ttl` in `harvest_meta`).
  `GET /api/news` serves the store newest first with `category`, `from`/`to` date filters
  (ISO 8601 dates or timestamps, normalized to UTC; a date-only `to` covers that whole
  UTC day; junk answers 400, as does a `from` after `to`) and `limit`/`offset`
  pagination, and starts no upstream call. The store only accumulates
  (upsert by `guid`, no deletion sweep), so an announcement that drops off the feed's recent
  window keeps its row. A malformed 200 body is a failed run: nothing is written and
  `news_status` records the error. No UI yet.
- **Update impact** (`services/updateImpact.js`, `GET /api/news/:id/impact` on `routes/news.js`):
  for one stored announcement, the app's own price history is scanned in two named windows
  around its `pub_date` - `PRE_WINDOW_DAYS = 7` before (the run-up and speculation) and
  `POST_WINDOW_DAYS = 7` after (the actual move). The history is the union of the live-price
  archive (`services/liveArchive.js`, priced through `marketHistory.archivePrice`) and the
  daily `price_history` store, read in bulk (four queries, never one per item); each item's
  pre- and post-window moves are the last stored price at each boundary, so an unpriced or
  unarchived item is omitted, never reported as a 0 move. Items whose absolute post-window
  move reaches `MOVE_THRESHOLD_PCT = 5` are ranked by that absolute move and then item id,
  each carrying the figure with its `kind` and `age`, the window and the direction; the
  list is capped by `limit` (default 20, max 100) while `total` counts every mover. The
  answer is one of three states: `ok`, `impact_unavailable` (no publication date, an
  announcement not published yet, or a post window that has not elapsed - a Future Update)
  with the stated reason, or `insufficient_coverage` with the stored `coverage` range named
  when the announcement's window falls outside it. It is read-only and starts no upstream
  work. No UI yet.
- **Wiki Update index and update warnings** (`services/updateHarvest.js`, the pure matcher
  `services/updateMatcher.js`, schema `024_wiki_updates.sql`, routes beside the news feed's in
  `routes/news.js`): the wiki's Update namespace index — the `update` Bucket that
  `Module:Update` fills with every page's `page_name`, unix date, type and year/month/day,
  about 5,145 rows back to 2004 — is harvested into `wiki_updates` through
  `wikiBucket.fetchAllRows` under the shared politeness budget. Rows upsert by `page_name` (the
  page's own stable identity) carrying the title (the page name minus its `Update:` prefix), the
  type verbatim (the wiki's list is open-ended — Game update, Website update, Support,
  Technical, Behind the Scenes, Community, Feedback, Developer blog and more — so it is stored,
  never validated against a closed list), the unix date and the wiki page link, with the wiki
  attribution line. The store only accumulates (no deletion sweep), an index sweep never
  touches what the join cached, and a sweep that rejects (a malformed-but-200 bucket body)
  writes nothing. Wiki work starts only on `POST /api/news/updates/harvest` (202/409), the
  startup refresh (`refreshUpdates`, same 7-day threshold, run before the news refresh) and the
  tail of a clean news harvest — never on a GET.
  Each stored announcement joins to its wiki Update page by exact match on the official news
  post address, never keyword scoring: the wiki's `Update:` pages copy Jagex's posts verbatim
  and embed the post's canonical address, and the official RSS feed spells the same address on
  the other host (`https://rs.runescape.com/news/<id>-<slug>` vs
  `https://secure.runescape.com/m=news/<slug>` — live-verified 2026-12-20), so both sides are
  canonicalised to the post's slug (the numeric post id is stripped from the rs form alone; an
  `m=news` slug may legitimately begin with digits). The bucket carries no URL, so candidates
  are the index rows dated the announcement's own UTC day and the join fetches each candidate's
  rendered page (action=parse, shape-validated, through the house wiki client's politeness
  slots), caching its plain text, its embedded official post URLs and `text_fetched_at` in
  `wiki_updates`; a page whose URLs contain the announcement's slug joins it
  (`announcement_updates`, one row per announcement, with the matched URL). Announcements with
  no joined Update page surface as unjoined and are retried by the next pass — page texts
  cache, so retries fetch nothing new.
  The matcher (`updateMatcher.js`, pure) answers, for a joined announcement, the player's
  watched items (`watchlist`) and held items (`services/portfolioSnapshot.js`'s
  `listHeldItems`: the trades replay's positions with `quantity_held > 0`, read with no
  catalogue or price call) whose names the cached page text mentions: case-, punctuation- and
  possessive-normalised whole-phrase containment with word boundaries and one tolerated
  trailing plural `s`/`es` (irregular plurals are never guessed). Each target's name resolves
  by id from the cached catalogue (`getItemMappingCached`, which never fetches): the
  catalogue's current name is the identity for a resolved id (#948's rule) and the stored
  trade name only the fallback, so a holding logged under a stale name still matches a page
  titled with the item's current name — the stored name may additionally match (both
  spellings are the same item by id), and the served name carries the resolved identity
  name. The warning's `wiki_url` agrees with that name: the catalogue name's page for a
  resolved id, and for the stored fallback only when it is a page title — a name made only
  of digits is the bare id the offer-reader ingest stored while the catalogue was cold
  (`routes/trades.js`), and answers null rather than a wiki page that does not exist
  (#1004's rule, #1040). Each warning is labelled
  `match` or `candidate`: a name shorter than 8 normalised characters, or one every word of
  which is in the shipped `COMMON_WORDS` list (rune names and stack-generic words), is a
  `candidate`, never asserted; the warning takes the strongest label the page actually
  backs across the target's names. An item watched and held yields one warning with `kinds`
  `["held","watched"]`.
  `GET /api/news/warnings` reads the stores only (no upstream call and no price read - the
  held set is the trades replay, and the names resolve from the cached catalogue alone,
  a cold cache falling back to the stored names): joined announcements
  within a 90-day window, newest first, each warning carrying the item (id, name, wiki link),
  its kinds and match label, the announcement (title, category, `published_at` with its age,
  canonical link) and the wiki Update page (title, link, matched URL, cached-text age); it also
  answers `unjoined` (the window's announcements with no joined page, never guessed into
  warnings), `announcements_checked` and `checked_at`. A watchlist and portfolio with no
  matches answer `{ warnings: [], ... }` honestly. No UI yet: the warnings view waits for the
  design lead.
- **Share links** (`shared/methodCodec.js`): isomorphic base64url codec; methods encode
  into `…/share#RS3M1.<payload>` URLs (versioned, validated, utf8-safe) — zero server
  involvement; `/share` page decodes and saves. Import holds the codec's own caps:
  `frontend/src/shareCodeLimits.js` refuses a fragment or pasted text over 200 000
  characters before decoding (the longest code the encoder writes from ordinary text —
  multi-byte text at every field cap — is about 172 000 characters), a decoded
  description (5000), skill (100), intensity (50) or wiki_url (500) past its cap, and a
  decoded base_xp (finite, at least 0, rounded to 2 decimals) or iterations_per_hour
  (integer 0..1 000 000) past the encoder's bounds; the `/share` page and My Methods'
  import both use it. Encode holds the same contract: every share action (Methods, My
  Methods, the import page's Share onward) builds its link with
  `buildShareLink` in that module, which strips the text characters JSON.stringify
  escapes past the 3-bytes-per-unit budget (control characters without a short escape,
  lone surrogates — ordinary text, newlines included, is untouched) and refuses with a
  clear message before a link is shown or copied if the built link is still past the
  import's limit. The codec suite is `backend/test/codec.test.js`, run by
  `npm test --prefix backend`.
- **Experience curve** (`shared/xpCurve.js`): the one implementation of the RuneScape
  XP curve (`levelForXp`, `xpForLevel`, `xpBetween`), pure and isomorphic with no I/O;
  levels 1-99 and the virtual continuation above, summed exactly with BigInt. The wiki
  table and the exact remainders are pinned by `backend/test/xpCurve.test.js`, and
  `frontend/src/__tests__/xpCurve.test.js` loads the same module through Vite.
- **UI overhaul** (audit top-10 all fixed; its gold-on-navy identity with serif titles was
  replaced on 2026-12-19 by the design direction below, its parts remain): gold-on-navy
  RuneScape identity (OSRS gold
  #C8A24B accent, mono tabular numerals for all money, serif titles), hand-rolled SVG
  icon set (no emoji), hamburger drawer sidebar ≤1024px with aria-labels, shared
  ConfirmModal (danger-styled) in all 6 delete flows, EmptyState component on 10 pages,
  SkeletonList loading, ItemIcon with pixelated rendering + letter-tile fallback (16 sites),
   shared components Badge, Stat, Card, Panel, Tabs (WAI-ARIA) and ErrorState (one
   shape each, no alias props), FormControls (Field, TextInput, Select, Checkbox;
   `size="sm"` for dense toolbars), the one button family `.ds-btn` and the shared
   Modal (ConfirmModal is its danger wrapper) - a dialog renders into `<body>`, so it
   covers the whole window whatever page opened it, the page behind it stays
   still and focus stays inside it (pulled back when it leaves, and when a busy
   action disables the control that had it); with two dialogs open - a confirm
   over a form - the topmost one alone enforces those guards and takes the
   keys, and closing it restores the opener and the guards of the dialog
   beneath; dev-only showcase at /components
   and /dev/components, whose form sections take part in the layout setting;
   control sizes, dialog widths and the status
   tints are tokens (`--control-h`, `--control-h-sm`, `--dialog-width`,
   `--success-soft`, `--warning-soft`, `--error-soft`),
  elevated gold ledger totals on collections, favicon, light-mode contrast retune.
  Redesign judged 7.5-8/10 vs 5.5/10 baseline.
- **Layouts** (`frontend/src/context/LayoutContext.js`): Cards (the default), Ledger and
  Panels, chosen on `/settings` and saved in `localStorage` (`runescape-calc-layout`). The
  inline script in `frontend/index.html` sets `data-layout` before the first paint, and the
  arrangement CSS lives in `frontend/src/styles/layouts/<layout>/`: the default is in the
  initial bundle, the other two load on demand through `import.meta.glob`.
- **Design direction** (`docs/design/direction.md`, 2026-12-19): the look takes after
  pricecheck.gg — a warm charcoal surface ladder in dark (`--bg-canvas`, `--bg-page`,
  `--bg-primary`, `--bg-secondary`, `--bg-tertiary`, `--bg-elevated`) and the same ladder in
  warm paper in light; system sans for reading and headings (`--font-body`, `--font-display`),
  `Cascadia Mono` for every figure (`--font-mono`); 12px panels, 8px controls, pill chips;
  flat shadows with no bevels (the old `--edge-highlight` and glow tokens are kept at zero so
  page styles still compute); green and red only for change and profit; one gold accent. All
  of it is in `frontend/src/styles/tokens.css`, the only file that defines a colour
  (`designTokens.test.js`), and every text token reaches 4.5:1 on every surface
  (`contrast.test.js`). The shell (`Dashboard.js`) groups the navigation by the vision's three
  questions — Market (Search, Screener, High Alch, Shop Deals), Money making (Methods, Guides,
  Calculators, My Methods), Yours (Saved, Watchlist, Frequent, Collections, Trades) - under a field-shaped Quick
  find, and offers a skip link as the first tab stop; `e2e/shell.spec.js` scans the whole
  document with axe (the other specs scan one page root each) and walks the skip link. The
  shared `DataTable` runs at 35px rows (28px in Ledger) with mono figures and pill sort chips;
  the chart's overlay chips each carry a dash of their line's colour and its legend is a row
  of readout pills. Pages move to the look through the tokens and shared parts; each page's
  own slice is listed in the direction's page plan.
- **Data status and the shared figures** (2026-12-19, the direction's second slice;
  `docs/design/direction.md`, section 6): `GET /api/market/status` answers, read-only,
  `last_snapshot` (from `market_meta`), `last_live_prices`, `last_guide_prices` (the item
  catalogue's last successful fetch), the live-price archive capture's
  `last_archive_capture_attempt`, `last_archive_capture` and `archive_capture_failed_at`
  (cleared by the capture's next success), and `last_refresh_failed`, which also covers a
  failed archive capture, through accessors that never
  fetch (`livePrices.getStatus()`, `weirdgloop.getCatalogueState()`, `poller.getStatus()` —
  the poller now records the outcome of its last tick — `liveArchive.getStatus()` and
  `marketStore.getLastSnapshot()`,
  which also replaced `/summary`'s inline query), so a read never starts a refresh however
  cold or expired the caches are. It also answers `archive` (issue #1475), the
  live-price archive's coverage — `{ rows, items, first_captured_at, last_captured_at,
  span_days }` from `liveArchive.getCoverage()`, four reads each answered from a covering
  index of `live_price_archive` (the counts walk the indexes, never the table; MIN and MAX
  are two statements so each is a single index search — the plans are pinned in
  `liveArchive.test.js`), with nulls and `rows: 0` for an empty archive — so Goal 9's
  "the archive covers at least the wiki's window after a month of use" can be read off
  the app. The shell reads it once, every five minutes, when the
  window becomes visible and when a page reports fresh figures (`MarketStatusProvider` in
  `components/DataStatus.js`), and shows the chip in the footer above Settings: "Live ·
  updated 12:04", "Stale · 3 days" from 48 hours, "Refresh failed · 2 hr old", "No data
  yet" or "Status unavailable", with a dot that turns amber for stale and failed. It ages
  by the newest of `last_snapshot`, `last_live_prices` and `last_guide_prices`, so it is
  never older than an open price table's own age chip, which ages the same catalogue fetch.
  The footer stacks a second chip for the live-price archive capture once it has an outcome:
  the same grammar and states, aged by `last_archive_capture` and warning when
  `archive_capture_failed_at` is newer than the last success (the failure's moment is the
  age when there never was one), with the coverage in words as its tooltip ("Archive
  covers 12 days · 3,410 items", or "Archive is empty"). The archive is deliberately not
  folded into the price chip's moment, which keeps meaning how fresh the prices are;
  before the first capture (the outcome is this process's memory) and against an older
  backend that sends no archive fields, the chip is absent. The Settings page's Your data
  section carries the same words as a quiet line (`describeArchiveCoverage` in
  `DataStatus.js`, shown only once the status has been read), and says nothing — never
  "empty" — when the coverage object is missing. A page
  whose own figures are older than the shell's shows the same chip in its header with a label
  naming them. The shared figures are `Change` (a sign and a percent, in the mono face, in
  the colour of its sign; a part that rounds to zero is flat and has neither),
  `Money` (`money.js`'s formats; the unit in the column header when the column is narrow)
  and `Note`, with the stat strip, the pill and the toolbar in `components.css`, a `summary`
  slot on the shared `DataTable`, and the Screener rebuilt from them (`e2e/screener.spec.js`).
- **High Alch and Shop Deals in the design direction** (slices 3 and 4 of
  `docs/design/direction.md`; its section 6.14 holds every decision): both pages are composed
  from the shared parts and their stylesheets keep only layout; `styles/MarketLegacy.css` is
  deleted. **High Alch** is the page header over a strip of three `Stat`s — the nature rune
  and fire rune prices as `Money`, and the fire-runes-per-cast assumption as a stepper of the
  small shared button and text control — then the shared filters toolbar and the shared
  `DataTable` (every gp header carries its unit; the profit is a signed `Money` in the colour
  of its sign, the margin a `Change`), with the drawer and its chart. The strip appears with
  the first answer and stays through later queries, so the stepper keeps its place; a rune
  price the catalogue lacks is the em dash and makes the rune cost, profit and margin of every
  row unknown rather than the figures the route works out from a missing price. The page
  carries the guide-prices age chip and its files are clean under
  `react-hooks/set-state-in-effect`. **Shop Deals** is the shared `PageHeader` whose `meta`
  row holds the harvest's stamp as the one age chip ("Shop prices · Live · updated 09:41",
  amber when stale or failed) and the deal count as a live region, with "Harvest shop prices"
  as the header's one action — offered once on a screen: the empty state carries it when there
  is nothing yet, and a failed harvest is the red plate whose Retry is the way. The columns
  are the shared figures; a line sold for another currency names it (`90k tokkul`).
   Both lists load in chunks of 200 as the table's sentinel comes into view. A failed
   later chunk is the list's own failure, never the page's: the rows, the count and the
   loaded count stay, and the shared `ErrorState` takes the loading line's place under the
   rows (`DataTable`'s `loadMoreError`) with a Retry that asks for that chunk again at its
   own offset; the sentinel stays quiet until then. Only a failed first chunk is the page's
   error (#698). The machine behind every chunked list - the query key, the revision of a
   re-read and the attempt, the offset the next chunk asks for, the fresh-vs-append answer,
   the failed-chunk split and the sentinel guard - is one shared hook,
   `frontend/src/useChunkedList.js`, which the pages (these two, Trades, the
   market home's price tables, the Screener and My Methods) feed their own request builder,
   failure wording and answer side effects. Its `refresh()` re-reads the same
   query from its first chunk after a change is saved, the rows staying on
   screen marked busy, and it keeps the answer's own data beside the rows so a
   page's extra figures (Trades' unreadable-date count, a price table's name
   and price meta, the Screener's history coverage) live exactly as long as
   the answer they came from.
- **The item page and the market home in the design direction** (slice 5 of
  `docs/design/direction.md`; its section 6.15 holds every decision): `/search` is two views on
  one route. **`/search?item=<id>` is the item page**: the item header (sprite, the name as the
  page title, the neutral members badge, "View on wiki" as an outline button), the live prices
  as a caption, a hero row of two tiles (Instant buy, Instant sell, each a `Money` with its
  trade age) and the block averages as a strip of `Stat`s; **What to offer** as a strip of four
  (`components/OfferHint.js`: the margin after tax, the margin, the two offers — a side with no
  suggestion is the em dash with the route's reason, and so are both margins until the route
  answers `margin` / `margin_after_tax`); the price history in a `Section` with range
  chips, each fetching its own `?days=` window (7D, 1M, 3M, 6M, 1Y — the longest drawn
  first; a ranged answer draws whole, and an ask in flight or failed leaves the previous
  range drawn with a quiet note or the shared error state), a ranged answer's `gaps`
  drawn as hatched, labelled unknown stretches, the price line and every moving-average
  overlay broken across them, their spans named in the chart's accessible description
  and listed in a visible note under it (a gap is narrowed to the answer's `range` —
  the answer already being the pressed window, its own days whether the stored points
  are denser or sparser than the window's — an answer carrying no `range` (the drawer's
  legacy read, which asks no window) has its gaps cut to the drawn days (#1145); and
  one at the window's edge keeps its days as slots at the plot's edge, so a range whose
  data stops early never reads as if it reached the end; a band too narrow for its span
  shows the length alone; a day with no stored price is a gap, not a point, so a volume
  stored for it has no bar — the chart reads a price per point and its overlays are
  index-aligned to the points); **Replay** (issue #1315): a `Chip` beside the range chips
  rewinds the chart to a stored day for paper trading — the start day within the stored
  history (the app's own archive keeps 400 days), default 90 days back clamped to the first
  stored day, the position riding the address as `&replay=YYYY-MM-DD` so a refresh keeps it.
  The chart draws the series as of that day: every point after it hidden, the moving averages
  and the 90-day median recomputed on the visible window, a day with no stored point still
  the hatched gap — and the state named `Replay · as of 14 Nov 2026` in the `Section`'s head,
  so it is never mistakable for the live chart. Day back / Day forward / Play (one day per
  tick, stopping at today) / Today (leaves) drive it, every control a button the keyboard
  reaches. Paper buy / Paper sell at any priced day trade one unit at that day's own stored
  price (the archive capture when the hour archive holds the day, else the daily snapshot's,
  with its kind and age — never a live fetch; a gap day offers no trade), a sell closing the
  oldest open trade with the Grand Exchange tax of `backend/src/services/geTax.js` off it;
  the positions strip shows the open trades' unrealized P/L at the shown day, the closed
  ones' realized P/L after tax and the session's running total, every figure the shared
  `Money`/`Change` labelled `replay` as its kind, held in memory for the session only (a
  `Note` says so; nothing is stored). The chip is offered only when the item has stored
  history to replay; the mode's decisions are the direction's section 6.22, and the mode
  lands with issue #1315's build.
  the facts as a strip; "Where it comes from" as a shared `Section`; and a quantity calculator
  whose "Spend (gp)" field is the shared `MoneyInput` (a budget sets the quantity it buys).
  **`/search` is the market home**: the item search (the shared `ItemPicker`, controlled by the
  page so its results survive an item page) and, beside it, the curated price tables of
  `GET /api/market/tables` — rares, dyes, boss drops and collections as chips, Jagex's
  categories as one select — each one the shared `DataTable` over `GET /api/market/tables/:id`,
  loaded in chunks of 200. A row opens the item page by its id; a row without one (a drop the
  catalogue never resolved) is listed unpriced and presents no action (`canOpenRow`). A
  failed later chunk is the list's own failure, never the page's: the rows, the count, the
  loaded count and the sort stay, and the shared `ErrorState` takes the loading line's place
  under the rows (`DataTable`'s `loadMoreError`) with a Retry that asks for that chunk again
  at its own offset; the sentinel stays quiet until then. Only a failed first chunk is the
  page's error (#698, #949). The parts the slice added to the design system are in the
  direction's section 6.9 (`Chip`, `Region`, the hero `Section` and `Money`, the chart's
  ranges). A result row opens the item's own page and the address names it; the page's three
  files are clean under `react-hooks/set-state-in-effect`.
- **Trades in the design direction** (issue #236; `docs/design/direction.md`, section 6.17
   holds every decision): `/trades`, the trade log, sits in **Yours** and consumes
   `routes/trades.js` as it is — the list in chunks of 200, the filters the API has (an
   item picked from the catalogue as `api_item_id`, and a date-only `from`/`to`), the
   CSV export with the same filters read as a Blob and handed to the browser as
   `trades.csv`, and create, update and delete through a dialog on the shared form
   controls and a `ConfirmModal` that names the trade. Every figure is the player's own
   (the strip's Bought and Sold are unsigned and uncoloured: cash moved is not profit), the
   list is the shared `DataTable` in the log's own order (`sortable={false}`, whose toolbar
   now still carries a summary and the Table | Cards switch), and a row the server flags
   `traded_at_iso: false` shows its stored spelling with an "Unreadable date" badge and a
   note saying what that means. Its edit dialog never guesses that date: the day and time
   open empty (the day required), the stored spelling is the field's hint, and a save is
   refused until a day is chosen, the refusal naming the stored spelling. The one backend
   change: each listed trade now carries
   `wiki_url`, resolved from the warm catalogue by its canonical item id (never a fetch;
   null while the catalogue is cold or holds no such id), as the saved, frequent and
   collection lists do. `Trades.js` is clean under `react-hooks/set-state-in-effect`;
   `Trades.test.js` and `e2e/trades-page.spec.js` cover it.
- **Archaeology collection costs** (backend only; the screen waits for the design lead):
  `GET /api/calculators/archaeology` transcribes the wiki's `Module:Archaeology collection
  costs` (the cost table on the Chronotes page) over the harvested `archaeology_*` store
  (schema 017): per collection the materials cost, the total chronotes and its live value,
  the profit/loss, the XP with the archaeologist's outfit, the cost per XP and the profit
  per XP, ranked by profit per XP, with an optional `?collection=` filter (an unknown name
  answers 400). The arithmetic is the wiki module's own, in `services/archaeologyCost.js` —
  `floor(experience * 10 * 1.06) / 10` per artefact, the recurring pylon-battery and
  rex-skeleton-fragments lamp XP with the quantity multipliers (x1.2 at 100 or more, x1.1 at
  10 or more), materials aggregated by name across the collection and priced once — and the
  lamp XP table it reads is transcribed with its attribution in
  `backend/src/data/archaeology-lamp-xp.json`. Prices ride the drops calculator's path
  (cached /latest, then the catalogue price, then the item's value, then an honest unknown
  with kind and the age of the source that answered it — a latest price with no feed
  instant answers no instant at all, never the catalogue's — never a 0), and the
  collection's live-computed totals (`materials_cost`, `chronotes_value`, `profit`,
  `cost_per_xp`, `profit_per_xp`) age by the stalest instant among the priced inputs that
  entered them — unknown (`fetched_at`/`age_seconds` null) when the total has no figure or
  one of its inputs carries no instant — never the catalogue's unconditionally. A read
  serves stored rows only and never starts the harvest. It states what it does not cover: disassembly is
  a separate money-maker on its own route, no money-maker duplicates a Methods row, the
  Grand Exchange sale tax and the donation bin's 40% are not subtracted, and only the
  outfit's flat XP buff is modelled. With `?profile=` every collection gains its
  verdict from its stored Archaeology level (the shared requirement matcher's
  `can_do`/`missing_requirements`/`uncheckable_requirements`); `can_do=1` keeps only
  the can-do collections, with `count` and `prices_known` recomputed over the
  survivors, and an unknown profile answers 404 before the store is read.
  The response's `wiki` block carries the wiki attribution line's source (page, module and
  access date); the licence line "Data from the RuneScape Wiki" renders on the screen when
  the design lead builds it.
- **Archaeology disassembly money-maker** (backend only; the screen waits for the design
  lead): `GET /api/calculators/archaeology/disassembly` composes the two harvested
  stores into the wiki's Calculator:Archaeology/Disassembly profit — for each
  collection the collection-cost route prices, every artefact excavated, restored and
  disassembled. The guaranteed ancient components (Historic, Classic, Timeworn,
  Vintage) are expected from the disassembly profile's stored `special` chances and
  quantities and priced the way the wiki prices them, through their tradeable material
  crates: per component family, selling small crates nets (crate price − 25 Padded
  parts − 1 Protective components) per small-crate size and selling large crates
  (crate price − 100 Padded parts − 2 Protective components) per large-crate size,
  with the better of the two as the profit basis and the band's value rounded once at
  the end (`floor(x + 0.5)`) — the module's own arithmetic, transcribed in
  `services/archaeologyDisassembly.js` over
  `backend/src/data/archaeology-crate-components.json`. The normal Invention
  components are expected at the profile's per-category chances (the shipped
  disassembly chance table, reached through the compound-category rule — the bucket's
  "dagger 6" answers from the "dagger" row, "magic 24" from the profile's own stored
  weights — in `services/disassemblyCost.js`) with the artefact's junk chance at
  `?invention_level=` (default 1), the master modifier served beside each chance. The
  restoration materials cost is the artefact's stored recipe at live prices, and
  profit per artefact subtracts it; `?artefacts_per_hour=` multiplies the collection's
  mean by the player's own assumption for profit per hour. The collections rank by
  profit per artefact (nulls last, name tie-break). Prices ride the drops calculator's
  path (/latest first, then the catalogue price, then an honest unknown with kind and
  the age of the source that answered it — never a 0), and each live-computed total
  ages by the stalest instant among the priced inputs that entered it. The wiki's own
  figures ride beside the live ones: `wiki_basis_profit_per_artefact` (the
  calculator's profit basis — ancient components at the better crate, materials cost
  subtracted) and `wiki_stated_materials_cost` (the profile's stored recipe cost, the
  bucket's `calcvalue`); `profit_per_xp` uses the calculator's own ceil-to-two-decimals
  rounding over the artefact's restoration XP. An artefact with no disassembly profile
  in the store, or a profile granting no ancient components (the wiki's own
  exclusions), is listed with its reason and kept out of the mean; a collection whose
  artefacts cannot all be priced answers a null mean with `prices_known: false`. A
  read serves stored rows only and never starts either harvest. It states what it does
  not cover: chronotes (the collection-cost calculator's figure; chronotes per hour
  the wiki's separate Chronotes calculator), damaged artefacts, the wiki's curated
  "Components value" column (RS:Material prices — the route prices components through
  their crates only), excavation-speed mechanics (the artefacts-per-hour assumption
  stands in for all of them), Invention disassembly XP, an unpriceable input (null,
  never 0 — the wiki's own table prices one at 0), the Grand Exchange sale tax, and
  Methods: it complements the ledger's verified guide and method "Money making
  guide/Excavating saurthen debris and disassembling artefacts" (page id 1142362) —
  the same activity — without duplicating its row, which prices one excavation spot at
  the wiki's stated hourly rate while this route prices every harvested collection at
  live prices with the player's own artefacts-per-hour assumption. The
  recorded pins quote the calculator at revision 37207467 in
  `backend/test/archaeologyDisassemblyCalculator.test.js` — component yield, the three
  disassembly values, materials cost, profit and profit/XP per artefact — with the
  normal-component pins red when a weight in the chance table's dagger row moves by one
  point (the ancient-component pins depend on crate prices alone;
  `backend/test/archaeologyDisassemblyChances.test.js` probes the file dependence).
- **Methods and Guides in the design direction** (round 2, slice 6 of
  `docs/design/direction.md`; its section 6.16 holds every decision): both pages are composed
  from the shared parts and their stylesheets keep only layout; the Methods page's own copy of
  the clipboard helper is retired for `frontend/src/clipboard.js`. **Methods**: the shared
  `PageHeader` with the harvest's stamp as the "Wiki methods" chip (amber when stale or
  failed), the guide-prices page chip and the count, "Harvest from wiki" as the header's one
  action (offered once on a screen: the empty state carries it when there is nothing yet, and
  a failed harvest is the red plate whose Retry is the way), the filters on the shared
  toolbar (search, source, skill, members, Clear filters), and the list as the shared
  `DataTable` in the layout's own arrangement: the method (its wiki link and its skill
  badge), its source badge, **profit per hour after tax beside the before-tax figure and the
  figure the wiki states** (each with its unit in the header; the wiki's is the wiki's claim
  in plain ink, the em dash where it states none), profit per iteration, XP per hour and
  access. The route sorts by one key and honours a direction, so the table sorts by one key
  (`maxSortKeys={1}`): profit per hour, profit per iteration, XP per hour or name, each
  reversible. Open methods become tabs of the **Compare** panel (up to eight, the least
  recently activated evicted), which pins to the foot of the window while any is open — it
  comes after the list in the flow, so opening a method never moves the row clicked — and
  whose one Close button closes the active tab (never a control inside a tab: the old pane's
  nested-interactive violation is gone). The detail carries the wiki link as an outline
  button in its header, six `Stat`s each saying its kind (`live-computed` chips on the live
  figures, `wiki-stated` on the wiki's: profit per hour after tax, the wiki's profit per
  hour, profit per hour before tax, tax per iteration, profit per iteration with the
  before-tax figure in its hint, XP per hour), the inputs and outputs as the shared table
  with a `tfoot` of totals (the outputs show each line's tax and total after it; an exempt
  line's tax is a real 0; an unpriced line's is unknown), requirements as the shared
  `RequirementChips`, and Duplicate (the one primary), Share (the shared `ShareLinkDialog`)
  and Edit in My Methods. An answer without the after-tax fields shows the em dash for them,
  never the before-tax figure. **Guides**: the header with the sync's stamp as the "Wiki
  guides" chip and the count, "Sync from wiki" offered once on a screen as above, the list
  as the shared `DataTable` (the guide's name as its wiki link with its category badge, the
  warning `modified` and gold `copy` badges, access, the stated profit per hour as the
  emphasis figure). The guides route names two orders and takes no direction, so the order
  is one select in the toolbar (profit high to low, name A to Z) and the table carries no
  sort controls; the shared table now keeps its toolbar for the view switch on a table that
  does not sort. **The address names the open guide** (`/guides?guide=<id>`): picking a
  guide writes it, deleting the copy clears it, a refresh keeps it, and an id that is not a
  whole number is "Guide not found." without a request. The reading pane beside the list is
  a `Section` that stays in view (`fill` + `scroll`), showing the wiki link as an outline
  button, the age of the guide's own page as a chip, the stated figure with its kind, the
  requirement chips, the description and the actions. The editor is the shared `Modal` over
  the form controls (the stated profit through `MoneyInput`, so `1.5m` is accepted;
  requirements added and removed in place; a failed save is the red plate inside the dialog
  with Retry, the edit kept). Both pages' files are clean under
  `react-hooks/set-state-in-effect`, and the shared parts the slice added are in the
  direction's section 6.9 (`DataTable`'s `footer` and `maxSortKeys`, `Section`'s `fill` and
  `scroll`, `Tabs`' `fill`, `RequirementChips`, `ArrowRightIcon`).

- **The Screener's movers, anomalies and signals in the design direction** (round 2, slice
  6b of `docs/design/direction.md`; its section 6.18 holds every decision): the page now
  shows the whole of `GET /api/market/summary`. **Three list panels** stand after Most
  traded and Potential deals — Guide price movers, Live trade movers, Volume anomalies —
  each five ranked rows (`components/RankedList.js`), a row a link to the item page with its
  leading figure a `Change` (a volume anomaly's, its ratio) and its supporting one the two
  prices or volumes it was taken from, through `Money`; a caption says what the two figures
  are, the shared age chip in each panel's head ages the figure the list ranks by (the
  "Data since …" caption is retired), and the row's tooltip carries every figure with its
  kind and age. **Every results row carries its signals** as neutral badges in a Signals
  column (a card's last receipt line), the gold badge for a label chosen in the filter; the
  tooltip and the row's drawer say each signal's figure, the threshold it was flagged from,
  its source and its age, and the frontend's own words state no threshold. **A Signal
  filter** sits in the toolbar: the route's labels as press-chips on one labelled row
  (`Fieldset`'s `inline`), an item showing when it carries any chosen, sent as the
  comma-separated `signal=`; a signal nothing carries has its own empty state with one
  Clear filters. The route gained one additive field for it, **`GET /api/market/screener`
  answers `signal_labels`**. The shared parts the slice added are in the direction's section
  6.18 (`RankedList`, `SignalBadges`, `MarketMovers`, `Panel` / `Card` / `Section`'s
  `caption`, `Fieldset`'s `inline`, `DataStatusPlaceholder`, `formatDay`, `BarsIcon`), and
  its files are clean under `react-hooks/set-state-in-effect`.
- **Wiki links & attribution**: item names in tables, lists and chips (screener rows and
  pulse chips, high alch, shop deals, saved items, frequent items, collections and the
  collection picker) render through `ItemName`, which turns the name into the shared
  `WikiLink` when the API supplies a `wiki_url` and stops the click from opening the row's
  drawer. The URL is built with the wiki client's `pageUrl()` from the official mapping's
  exact item name (the mapping has no page-title field); saved/frequent/collection rows get
  theirs from a shared backend helper that resolves `api_item_id` against the catalogue,
  answering `null` when the id is unknown or the catalogue is offline. Method detail
  input/output entries also carry a `wiki_url` built from the catalogue's name (never the
  stored text), and method and guide requirement chips link when the API carries a resolved
  `wiki` field. `WikiLink` renders `target="_blank"` and `rel="noopener noreferrer"`,
  nothing without a URL, and the Guides card uses it too; `WikiAttribution` renders the
  licence line "Data from the RuneScape Wiki" on every view that shows wiki-derived data.
  A custom method's Wiki URL field accepts runescape.wiki page addresses only; a share link
  carrying any other address is dropped on import.
- **Requirement wiki links** (`services/wikiTitles.js`, schema `007_wiki_titles.sql`): methods
  and guides store requirements as `{type,label}`; a candidate title per type (skill strips
  its level, quest/other = label, item = exact catalogue name) is resolved through the
  MediaWiki API (`action=query`, `redirects=1`) in batches of 50 and cached in
  `wiki_titles`, so the read path (`GET /api/methods`, `/api/methods/:id`,
  `/api/guides/:id`) attaches `wiki: {title, page_id, url}` (or `null` on a cold cache)
  without any upstream call. A background pass in `services/wikiRefresh.js` resolves every
  uncached label at startup, and every write that lands requirement rows — a methods
  harvest (`wikiHarvest`), a guides sync (`guideSync`) and a custom-method save or
  update (`routes/methods.js`) — triggers the same pass debounced and fire-and-forget,
  so labels resolve within the first session without a restart.
- **Item nicknames** (schema `012_item_nicknames.sql`, `services/itemNicknames.js`,
  `routes/itemNicknames.js`): search resolves the community's short names (`sgs`, `fsoa`,
  `ezk`, …) and the player's own. Community nicknames ship in `src/data/item-nicknames.json`
  (attributed entries: item id, exact catalogue name, canonical lowercase nicknames, wiki
  page address), checked against the live catalogue by `npm run verify:nicknames` so a wiki
  rename cannot silently strand one; the player's own live in the `item_nicknames` table
  (`POST /api/item_nicknames`, 422-validated, 404 for unknown items, duplicate pair
  idempotent, `GET`/`DELETE` like saved items). `GET /api/search` and the Ctrl+K palette
  (`GET /api/search/all`) rank exact nickname matches first, nickname prefixes next, then
  catalogue-name matches, deduped, and every item carries `matched_by`
  (`'nickname' | 'name'`) so the answer says how it matched. No UI affordance yet — the API
  makes it possible, a later issue makes it visible.
- **Money formatting** (`frontend/src/money.js`): one set of rules on every page
  instead of 13 local copies. Anything that is not a finite number shows `—`
  (never `0` or `NaN`), zero is a value (`0 gp`), gp is whole, full form has
  thousands separators and compact form uses `k`/`m`/`b` with three significant
  figures (`2.5m gp`); once the rounded value reaches 1e12 the compact form falls back to the full form with thousands separators (no unit beyond `b`). `parseGp` reads `500k`, `2.5m`, `1b` and the shared
  `MoneyInput` uses it for price filters and the alchemiser's charge-cost assumption, so the API
  always receives a plain number and never a truncated `parseInt`; an amount rounds to whole gp
  unless the caller passes `decimals` (a rate or an assumption keeps the fraction it typed,
  `19.5` stays `19.5`).
- **Date & time formatting** (`frontend/src/dateTime.js`): one set of rules on
  every page instead of seven hand-rolled formatters. The locale is pinned to
  `en-US` for the same reason money is — the game and the wiki are English, so
  a timestamp never changes shape between machines; the timezone is the
  player's clock, while the chart day/month helpers keep `timeZone: 'UTC'`
  because a chart's day boundaries are data. Missing input renders nothing (the
  caller decides whether to show a dash) and an unparseable value falls back to
  the raw string. `moneyGuard` fails any page, component or mockup whose
  `toLocale*` calls omit or `undefined` the locale, so the formatters stay in
  the one module.
- **Shared data table** (`frontend/src/components/DataTable.js`,
  `frontend/src/styles/DataTable.css`): one table for every list page, built on
  `useMultiSort`'s multi-key sort (header buttons and the chips row) but never
  sorting rows itself — it reports each change through
  `onSortChange(sortKeys, serialized)` so the page can sort on the server or in
  memory as it does today. Columns declare their table cell (`render`, `numeric`,
  `sortable`, `className(row)`) and their card role (`title`, `emphasis`, `line`
  or `none`), so `arrangement="table"` (the default) renders a sticky-header
  table and `arrangement="cards"` the same rows as a card grid (title, the
  emphasis figure under its label, the rest as label/value lines) with the same
  sort controls. With `onArrangementChange` the table shows a Table | Cards
  switch and reports the player's choice; `arrangementForLayout(layout)` is the
  arrangement a page opens on in each app layout (Cards: the grid; Ledger and
  Panels: the table). It owns row click and the open row (`selectedKey`,
  `aria-current`) and gives every row and card a details button — the keyboard's
  way in, described by the row's title — so a title may hold a link. It owns the
  loading skeleton (`loadingLabel`; shaped like the arrangement), the caller's
  empty node, the caller's `error` node (shown with its Retry instead of rows,
  skeleton or empty state) and, when `onEndReached` is given, the scroll
  container and sentinel for infinite scroll: `loadingMore` is the status line
  while a chunk is out, and `loadMoreError` is the caller's node in the same
  place, under the rows (which stay), when that chunk failed instead. It also
  takes `scrollToRow`, one request (`{ key }`) to bring one row into view: the
  row is found by its `data-row-key` under whatever sort is active and scrolled
  to with `scrollIntoView` (block nearest), one scroll per request object, so
  the list's later refreshes never yank the view back; a row the slice window
  has not mounted moves the frame near it first, and the run that follows
  finishes the scroll (MyMethods' save-chase hands the row it chased the pages
  for over here, #1245). A list
  past 400 rows is windowed: the table mounts only the rows around its scroll
  viewport (8 rows of overscan) between two spacer rows that reserve the
  height of the rest, and the cards — only when the component owns their
  scroll, i.e. with `onEndReached` — mount the grid rows around theirs, with
  the grid's padding reserving the rest, so the scrollbar and the sentinel
  still measure the whole list and an appended chunk re-renders only the
  window. The scroll frame opts out of the browser's scroll anchoring
  (`overflow-anchor: none`), which would otherwise anchor on a spacer the
  window is about to swap and move the position the player chose. Mounted
  rows keep their whole-list index: `aria-rowcount`/`aria-rowindex` (table)
  and `aria-setsize`/`aria-posinset` (cards) place them in the full list, and
  the title ids stay paired with the row they name. Its scroll container is
  the one
  thing a page tunes: override the `--data-table-max-height` CSS variable on an
  ancestor to change its maximum height (default `70vh`). The sort controls and
  the switch show only over rows (they stay through a re-query so the control
  just used does not jump). A table wider than the page scrolls inside its own
  frame. Shop deals (`/shops`) is the first page on it. The dev showcase is
  `/components/data-table`.
- **Saved, Frequent and the Watchlist in the design direction** (round 2, slice 8 of
  `docs/design/direction.md`; its section 6.19 holds every decision): the three "Yours"
  pages are built as one family — the shared `PageHeader`, a summary where the page has a
  total, a filter bar where it has filters, and the shared `DataTable` in the layout's own
  arrangement with the Table | Cards switch; the list scrolls with the page. Every price
  says its kind in the route's own words (`frontend/src/priceKind.js`: `Guide price
  (latest)`, `Guide price (daily)`, `No Grand Exchange price`, `Not in the catalogue`), and
  an unknown or unread figure is the em dash, never 0. **Saved**: a strip of three `Stat`s
  (the items the filter shows, how many are priced, the guide price total of the priced
  ones), the group filter as press-chips with their counts, and Edit changing a row's
  quantity and group in place. **Frequent**: the guide price with its kind on each row, the
  gold `Pinned` badge, and Clear unpinned behind `ConfirmModal` (the route had answered it
  all along). **The Watchlist** (new, `GET /api/watchlist`, in the Yours group after
  Saved): Add item through the shared `ItemPicker` in the shared dialog (a 409 is a friendly
  inline line, the catalogue's 404 the API's own answer), Move up / Move down on each row
  (positions written 1 to n in the new order, the list read again after), the note edited in
  place, Remove behind `ConfirmModal`; the name opens the item's page and the glyph beside
  it the wiki page. A stored time (`CURRENT_TIMESTAMP`) is read as the UTC it is
  (`dateTime.js`'s `fromStoredUtc`). The shared parts the slice added are in the direction's
  section 6.19 (`DataTable`'s `actions` card role, `PendingFigure`, `.rs-row-actions`,
  `.rs-icon-link`, `useCataloguePrices`, `useEditFocus`), and its files are clean under
  `react-hooks/set-state-in-effect`. `e2e/yours-arrangements.spec.js` pins the three pages'
  Ledger and Panels arrangement (the gaps, and Saved's summary strip: one band of three tiles
  in Ledger, the framed summary panel in Panels) by computed style at 1440×900, and forces
  each of the layout's other arrangement stylesheets last in turn, because those files land
  in no fixed order and a page's rule at a shared rule's own weight is won by whichever
  loaded last.
- **The Collections pages in the design direction** (round 2, slice 9 of
  `docs/design/direction.md`; its section 6.20 holds every decision): the two pages join the
  Yours family (slice 8). **The list** is the shared page header with New collection as its one
  primary action, a strip of three `Stat`s (the collections, their item rows, and the guide
  price total in the sheen with how many sets are not fully priced), and the collections as
  the shared `DataTable` in the layout's own arrangement: each row's item count, notes and
  total, with Rename and Delete. Rename and New collection are dialogs on the shared form
  controls; Delete asks through `ConfirmModal`. **A collection's page** reads its name from the
  address, leads with its total in a hero region, edits its notes and each row's quantity in
  place, reorders a row with Move up / Move down (the whole order renumbered 1 to n, the list
  read again after), adds items through the shared `ItemPicker` in a dialog with a quantity,
  exports the set as JSON, and asks before removing an item. Every price says its kind
  (`priceKind.js`'s words) and the page's guide-prices chip ages them; an unknown figure is the
  em dash with its reason, never 0. `GET /api/collections` now also answers each collection's
  items (their id and quantity), so one `GET /api/prices` request prices every set on the list.
  The files are clean under `react-hooks/set-state-in-effect`, and
  `e2e/yours-arrangements.spec.js` pins the two pages' Ledger and Panels arrangement with the
  other Yours pages'.
- **The Settings page in the design direction** (round 2, slice 11 of
  `docs/design/direction.md`; its section 6.21 holds every decision): `/settings` on the shared
  parts, in all three layouts — the shared `PageHeader` with the app's own status chip
  (labelled Prices, the sidebar footer's chip aged by the newer of the last snapshot and the
  last live-price fetch, with a failed refresh), then four `Section`s. **Appearance**: the
  theme as two press-chips (`ThemeContext` gained `setTheme(name)`; the sidebar's toggle is
  unchanged) and the layout as three `ChoiceCard`s, each with a preview of a page in that
  layout drawn from the tokens; **Prices**: a strip of three `Stat`s, one per kind of price
  (live, guide, the app's own hourly snapshot), each aged by the shared `DataStatus` chip with
  what the kind is and how often it is read — an age the status cannot give is the em dash
  with its reason, a failed refresh is said once in the header and explained under the strip;
  **Your data**: the data folder from the new read-only `GET /api/storage`
  (`backend/src/routes/storage.js`: `{ data_dir }`, the directory `models/database.js`
  resolved, no upstream call and nothing written; `backend/test/storage.test.js`) as a
  read-only field with a Copy action, its three states (a pending figure while read, the red
  plate with Retry and the em dash when it could not be read), and the backup note;
  **Sources**: the three upstream providers with what is read from each, the wiki
  attribution line under the wiki's entry, and no refresh action and no interval control,
  because no route refreshes the prices on demand and the live feed's cadence is a constant.
  The shared parts the slice added: `ChoiceCard` (`components/ChoiceCard.js`: a radio whose
  whole card is the label, with an optional figure, badge and description, its rows placed so
  the radio never takes a row of its own; in the dev showcase's form section) and the stacked
  `Fieldset`'s hint, now under its controls (the field's own order; inline, it still closes the
  row). The page's files are clean under `react-hooks/set-state-in-effect`.
  `Settings.test.js` renders the page in each layout's container and pins the clock for every
  chip; `e2e/settings.spec.js` follows the page (the theme set and persisted, the chip's words
  under a fixed clock, the folder copied to the clipboard, the sources' links, an axe scan of
  the whole document in every layout and both themes) and pins the page's arrangement in every
  layout (`SETTINGS_ARRANGEMENTS` in `e2e/layout-arrangements.js`, computed from the
  arrangement files and the shell's widths), forcing each of a layout's other arrangement
  stylesheets last in turn.
- **Saved items and frequent items prices**: the Saved and Frequent pages price every row
  from the batch `GET /api/prices` endpoint (chunks of 100 ids, all chunks at once, once per
  visit, keyed by the ids — `frontend/src/useCataloguePrices.js`). Each row names its
  figure's kind in words — `Guide price (latest)`, `Guide price (daily)` — beside its figure
  (on Saved, the line total: price × quantity), and Saved's summary strip shows how many
  items are priced and the guide-price total of the rows the group filter currently shows,
  recomputed from the loaded prices. An id the catalogue no longer knows is labelled "Not in
  the catalogue" and counts nothing toward the total; an item the catalogue knows but prices
  nowhere (`price: null`, `source: 'unknown'`) renders the em dash with "No Grand Exchange
  price" beside it, never a fabricated 0 gp; a failed price request keeps the list with one
  `ErrorState` and a Retry, every unread figure the em dash. The collections pages share
  the pattern: a failed load (Collections, Frequent Items, Collection Detail's own load)
  renders its error with a Retry, a load error is kept apart from mutation feedback so the
  Retry never attaches to a failed create, pin or delete, and a failed prices request keeps
  the rows with one `ErrorState` and a Retry, every figure it left unanswered the em dash -
  a failed request never invents a figure, and it is not rendered as the unknown marker an
  item nothing prices earns (the hero's line names the failure while it stands).
- **The watchlist API** (`backend/src/routes/watchlist.js`, mounted at `/api/watchlist`;
  the page is the design direction's slice 8 above): `GET /api/watchlist` takes no parameters
  and answers `{ count, items }` - `count` the number of tracked rows, `items` the stored
  rows (`id`, `item_name`, `api_item_id`, `note`, `position`, `created_at`, ordered by
  position then id), each with a `wiki_url` resolved from the catalogue's current name for
  the row's game item id and a `price` object on the same ladder as `GET /api/prices` - the
  cached `/latest` quote first (kind `latest`), then the catalogue price (kind `dump`, the
  mapping's price or value), then null with kind `unknown`, never a fabricated 0 - every
  figure carrying `fetched_at`/`age_seconds` aged by the source that answered it (#634): a
  `/latest` figure the feed entry's own instant - an entry with no readable instant answers
  `fetched_at`/`age_seconds` null with the kind kept, the unknown price's own shape (the
  catalogue's instant describes the guide prices, never that figure - #1192's calculators
  rule) - a catalogue-priced figure the catalogue snapshot's (null
  before the first successful fetch of this process). Local-first (#1135): a catalogue read that
  fails cold never fails the read - the stored rows still serve under the names they were
  saved under with `wiki_url` null (no catalogue to resolve one), and the ladder still runs
  on what the answer holds: a row whose id has a `/latest` quote is priced from it
  (kind `latest`) because that rung needs no catalogue (#1168), and only a row with neither
  a quote nor a catalogue entry answers unknown. Writes never start on a GET: `POST
  /api/watchlist` adds by `api_item_id` under the catalogue's name at the next position
  (400 a malformed id, 404 an id the catalogue does not know, 409 a duplicate, 422 an
  invalid note), `PATCH /api/watchlist/:id` edits `note`/`position` and `DELETE
  /api/watchlist/:id` removes.
- **The price-alerts API and evaluation** (`backend/src/routes/priceAlerts.js` mounted at
  `/api/price_alerts`; `backend/src/services/priceAlerts.js`; the `price_alerts` table from
  `schema/029_price_alerts.sql`, indexed by `state`): the player's own alert rules, one row
  each (`item_id`, `kind`, `threshold`, `direction`, `target_date`, `state`
  active|triggered, `base_price`, `created_at`, `triggered_at`, `trigger_price`).
  `GET /api/price_alerts` answers `{ count, alerts }` newest first, each alert the stored
  columns plus the item's catalogue `item_name` and `wiki_url` — resolved from the cached
  catalogue, so a GET starts no fetch and a row served before the first successful fetch of
  this process names both null — narrowed by `?state=active|triggered` (anything else 400).
  `POST
  /api/price_alerts` arms `{ item_id, kind, threshold?, direction?, target_date? }`: a
  malformed `item_id` is 422, an id the catalogue does not know 404, and the answer 201 with
  the alert, `base_price` recording the item's guide price at the moment of arming (null
  when nothing prices the item — the alert still arms, and the day kinds do not need a
  price). The five kinds: `above`/`below` need a gp threshold, parsed by the new
  `parsePositiveNumber` in `middleware/validate.js` (a finite number above 0 up to `max`;
  numeric strings coerced, fractions accepted; it goes past `parsePositiveInteger`'s
  1,000,000,000 cap because item prices reach 2,147,483,647 — the gp cap is that price, the
  percent kinds' cap 1,000,000); `percent_move` additionally needs `direction: up|down`;
  `on_date` needs a real `YYYY-MM-DD` `target_date` (the shared `parseDayParam`). An unknown
  kind, a missing, non-positive or over-cap threshold, a missing or non up|down direction,
  or a missing or impossible day is 422 `{ error: { message } }`. `DELETE
  /api/price_alerts/:id` removes an alert (404 for a missing or malformed id, the shared
  `parseIdParam`); `POST /api/price_alerts/:id/rearm` returns a fired alert to `active` with
  today's guide price as the new `base_price` and `triggered_at`/`trigger_price` cleared, so
  the same rule can fire again from the new reference point. `POST
  /api/price_alerts/evaluate` runs the evaluation the poller runs — the same
  `runAlerts(getDatabase())`, with the same once-only guard, against what is stored now —
  and answers `{ message, fired }`; it is the area's on-demand-work route (as
  `POST /api/methods/harvest` and friends are for theirs), called by nothing on a screen
  and reached by no GET. Writes go through the local API
  guard like every other write.
  The poller evaluates the alerts on the same hourly tick as the snapshot
  (`runSnapshot` calls `runAlerts(getDatabase())` in its own guard, and only when the
  snapshot succeeded — stale prices are no basis for firing): for every active alert,
  `price` is today's `price_history` row — a stored 0-price day is an unknown, so the
  catalogue's guide price stands in — or else that catalogue price, and `previousClose` is
  the last stored row before today. The pure `evaluateAlert` decides: `above` at and above
  its threshold, `below` at and below it (never without a price), `percent_move` when the
  move from `base_price` reaches `threshold` percent in its direction (compared by
  cross-multiplication, so a price exactly at the boundary fires), `stops_falling` when the
  price is at least `threshold` percent below `base_price` AND above `previousClose` (the
  fall and the rise; no stored close, no fire), `on_date` on and after its day with no price
  at all. An alert that fires becomes `triggered` once (the update matches
  `state = 'active'`, so a raced evaluation cannot fire it twice) with `triggered_at` and
  `trigger_price`, and every listener registered through `priceAlerts.onFired(listener)` is
  handed it — the stored alert as it now stands (`state: 'triggered'`, not the pre-update
  row's `active`) plus `item_name`, `triggered_at`, `trigger_price` — only
  after that update has committed; a listener that throws or whose promise rejects is logged
  and neither the poller nor the other listeners hear of it (this is the hook the desktop
  shell registers with - `desktop/main.js`, the notifications half - so it needed no
  backend change). A
  triggered alert is never evaluated again until its re-arm; an alert whose item nothing
  prices is skipped; a corrupt row is skipped with a log line and the others still fire; a
  failure of the shared catalogue read rejects into the poller's guard (one log line, the
  tick continues); with nothing armed, no catalogue read happens at all. A stored alert
  survives closing and reopening the database in its data directory
  (`backend/test/priceAlerts.test.js` proves it on a reopened file).
- **The Alerts page** (`frontend/src/pages/Alerts.js`, route `/alerts`, in the Yours group
  beside the Watchlist; the shared dialog
  `frontend/src/components/PriceAlertDialog.js`): one row per alert over
  `GET /api/price_alerts` in the route's own order (newest first, `sortable={false}`,
  `--data-table-max-height: none` like the Watchlist), each row the item (sprite, name
  linking the item page, wiki glyph through the shared guard), the rule in words with its
  threshold — `Above 150k gp` / `Below 2 gp` / `Moves 5% up` / `Stops falling 10%` /
  `On 2027-01-15`, a triggered alert's trigger price riding beside the threshold it
  crossed — the state as a badge (neutral `Active`, success `Triggered`), the base price
  as the bare figure under `Base price (gp)` (an alert armed on an unpriced item the em
  dash, its age the header's guide-prices chip from the shell's market status), and the
  Fired column (the shared clock for a fired alert, `Not yet` in the muted ink for a
  waiting one). Row actions: **Re-arm** (the re-arm route; the status line says the rule
  watches from today's guide price again) and **Delete** behind `ConfirmModal`. A state
  filter (All / Active / Triggered as press-chips) drives the route's `?state=`; each
  outcome is said once in the shared status line; the states are the shared ones — the
  table's skeleton, the empty state teaching "Set one from any item" and carrying the one
  Add alert, a filtered-empty state saying which filter is empty while the header keeps
  Add alert, a failed read the red plate with Retry.
  The **Add alert** dialog is shared with the item page's **Set an alert** header action:
  without an item it opens on the shared `ItemPicker` (the picked row stays marked, so
  another pick changes the alert's item); with one prefilled it shows a read-only item
  line and no picker. The kind is one select of the five, and only the fields that kind
  needs follow: a gp threshold through `MoneyInput` (short forms accepted) for
  above/below, a percent (`TextInput`, a percent is not money so no `MoneyInput`) and a
  Rises/Falls select for `percent_move`, a percent for `stops_falling`, a date input
  (`YYYY-MM-DD`) for `on_date`. The form mirrors the route's 422s inline before the round
  trip — a cleared or out-of-bound field says so where it is — and a 422 that arrives
  anyway lands on the field its message names; any other failure is the `ErrorState` with
  Retry inside the dialog, and the dialog keeps what was typed. After a save from the
  item page, a quiet `Note` (`role="status"`) says the alert is active and links to the
  Alerts page. A fired alert also reaches the desktop shell (`desktop/main.js`): one
  notification per fired alert per run with the rule in words and the figures, a Windows
  tray balloon with the same text, and a `(1 alert)` tray-tooltip count until the window
  is next shown - clicking either shows the window.
- **Calculators on the price basis** (`backend/src/routes/calculators.js`, issue #1514 — the
  companion of the methods' price basis above): every calculator's priced row goes through
  `services/priceBasis.js` exactly as Methods does — an input the player buys at its
  **instant-buy** price, an output sold at its **instant-sell** price, the guide price as the
  shown fallback with its kind (`guide`, never a silent mix), an unknown price still null
  (never 0) with `prices_known: false`. The route's adoption is one call per request, so the
  skill routes still open (#1501 Fletching, #1502 Herblore, #1503 Cooking, #1512 Crafting)
  take it by replacing their `weirdgloop.getLatestPrices` / `getLatestTimestamps` reads with
  it:
  `const basis = await loadPriceBasis()` (the same loader Methods uses: the live `/latest`
  snapshot read **once per request** through `livePrices.getLatest()`, the item page's own
  cached bulk read, never per item; a feed that is unavailable answers a guide-only basis
  instead of failing the route), then `const priced = pricerFor(basis, { valueAsLastResort })`
  and `priced(item, 'buy' | 'sell')` — a view in the shape every calculator figure already
  carried, `{ value, kind, fetched_at, age_seconds, guide_price }`, with the seam's own kind
  words (`instant-buy`, `instant-sell`, `guide`, `unknown`), each distinct item-side priced
  and counted once however many rows read it. `valueAsLastResort` keeps a route's established
  rule: the drops family (drops, Farming, Archaeology and its disassembly, Invention
  disassembly) prices an item the catalogue prices nowhere at its `value` as the last resort
  before the unknown; the alchemiser, the machines and Smithing never had that resort and keep
  it off. The catalogue's 0 stays its "no price" encoding on every path. Who is bought and
  who is sold: the alchemiser's item and runes, a machine's input and secondary input, the
  Smithing bars, base items and ores, the Farming seed and payments, the Archaeology
  restoration materials and the crate's auxiliary parts, the Invention disassembly item are
  **bought**; a machine's output (its tax worked on the instant-sell price), the Smithing item
  (bought again at instant-buy for its High Alch profit), the smelted bar, the Farming crop,
  every drop, the Chronotes, the material crates and every normal component are **sold**. The
  alchemiser's `machine_usable` cap is the game's own check on the item's Grand Exchange value
  and stays on the guide price. Every calculator response carries `price_basis` (the seam's
  summary: the basis, the one-sentence `assumptions`, the instants and the counts by kind,
  `null` where a store is empty) and states the basis in its own `assumptions` (the array
  routes append the sentence; the alchemiser's and machines' object forms carry it as
  `assumptions.prices`); every total keeps the price-age doctrine — as old as the stalest
  priced input that entered it, honest unknowns when it has no figure — and Smithing's rows
  carry `price_kind` ('real-time prices' or 'guide price (daily)') and `price_age` beside
  their bare profit figures, with each row's priced views under `prices`; the XP calculator
  decorates through `decorateMethod` on the same basis, each ranked entry carrying its
  method's own `price_basis` and ageing by its stalest price, the plan by the stalest among
  them. The wiki's own stated figure stays beside as the cross-check everywhere it did (the
  drop value, the yield, the materials cost, the stated profit). On the page
  (`frontend/src/pages/Calculators.js`) every priced line is worded through the shared
  `priceKind` (`priceMeta` in `components/MachineCalculator.js`), the Calculators header
  carries the same Real-time prices / Guide prices badge and one-sentence note as Methods
  (from the answer that landed last — every calculator answer carries its `price_basis`), and
  the Smithing table's Kind · age column says what each row is priced on and how old. The
  recorded-feed pins are `backend/test/calculatorsPriceBasis.test.js`; the age doctrine is
  `backend/test/calculatorsPriceAge.test.js`.
- **Calculators: Invention machines** (`backend/src/routes/calculators.js`,
  constants in `backend/src/data/invention-machines.json` through
  `services/inventionMachines.js`, page `frontend/src/pages/Calculators.js`):
  `GET /api/calculators/alchemiser?itemId=&charge_cost=` prices one item through the Mk I
  machine from the existing catalogue (high-alch value, GE and rune prices with kind and
  age), the documented constants (8 items/hour, 65 machine charges/hour, so 8.125
  charges/item; 1 nature + 5 fire runes/item; the 500,000 gp cap) and an editable
  charge-cost assumption defaulting to the wiki's estimate (~20 gp/charge from 8.1 charges
  ≈ 161.9 gp/item, shown beside it as a cross-check). It returns the cost breakdown,
  profit per item and per hour (live-computed), flags items above the machine's cap, and
  validates `itemId` (400/404/422) before pricing. `GET /api/calculators/machines/:machine`
  prices every conversion a machine performs on the price basis above (the input and the
  secondary input bought, the output sold), ranked by profit per
  hour; its per-conversion cost breakdown is `input + secondary + charges + tax = total`
  per item, where `tax` is the per-item Grand Exchange sale tax on the output's sale — the
  one rule in `services/geTax.js` (2% of the output's unit price, rounded down per item;
  under 50 gp and bonds exempt), folded into `total` and the profit figures and stated
  again in the response's `assumptions.tax`. An unknown input or output price — the
  catalogue's 0 "no price" encoding included: a catalogue price is a price only when it
  is a finite positive number, the live feed's own rule — leaves `total` and both profit
  figures null with `prices_known: false`, and an unknown output price leaves `tax` null
  too, never a 0 gp tax on a priceless sale or a free input folded into the profit. The alchemiser
  endpoint itself has no tax field: its profit is a High Alch sale, which the trade tariff
  does not touch. The page reads in three beats — Item,
  Assumptions, Result — as a shared Card, Panel or dense section by layout: the answer is
  the item's two profit figures, the working is one ledger whose every line carries its
  operator, kind and age. The charge-cost field is the shared `MoneyInput` in the shared
  field anatomy (`Field`'s label and hint shapes, the `ds-input` control and a `.ds-btn`
  action), so it reads the short money forms (`500k`, `2.5m`) and decimals like any money
  field in the app. Empty, it shows the wiki's default as ghost text (`20 (wiki default)`)
  and the hint under it states the figure in use; a figure of the player's own is typed in
  primary ink, carries the gold edge of a chosen row and offers Reset to wiki default, which
  returns the focus to the field. An entry the backend would refuse (negative or over its 1b
  cap), or one the control cannot read, is answered in the control's message line in place of
  the hint, and the calculation pauses, keeping the last answer with a note. It links the
  Alchemiser page, attributes the wiki, and serves what it does not cover (mk II, boosts,
  junk chance, charge-drain variance, the charge-cost assumption) in the response's
  `not_covered`, which the page renders. `GET /api/calculators/machines` lists the family
  and serves its own `not_covered` (the list prices nothing; mk. I machines only;
  charge-drain variance; perks and boosts), as does `GET /api/calculators/machines/:machine`,
  so the machines carry the same limits field as every calculator route; and every machine
  endpoint takes the profile filter described in the player-profile
  section.
- **Calculators: Invention disassembly** (`backend/src/routes/calculators.js`, arithmetic in
  the pure `services/disassemblyCost.js`): `GET /api/calculators/disassembly?component=&invention_level=`
  answers the cost per component and materials per hour for every stored `disassembly_items`
  profile that gives the component, ranked by cost per material ascending with unknowns last.
  The junk chance is the row's own `raw_json.junk` entry at the tier the player's Invention
  level unlocks (thresholds 34/49/64/69/78/83/91/95/105): tier 0 is the wiki calculator's base
  numbers, which the default level 1 answers, and augmented items keep junk 0 with four times
  the materials. Expected materials = (1 − junk/100) × chance × quantity, cost per material =
  price × items per disassembly / expected, materials per hour = 3000 × expected, and the
  master-modified chance is shown beside the raw one. A special material reads the bucket's
  object (`{"Knightly components": {"chance": 100, "quantity": 1}}`, chance in percent),
  keeping the template-string parser for the string form. Each row carries its price with kind
  and age and `prices_known`; an unknown price answers null figures (never 0), and an unknown
  component or an out-of-range level is a 400 `{ error: { message } }`. It reads the store and
  the cached catalogue only, starting no wiki work. It does not cover disassembly XP, augmented
  item levels beyond the ×4 rule, machine specials, or a special's materials per hour beyond
  the wiki module's 3000 disassemblies an hour; its wiki sources are in the attribution table
  and the store keeps the wiki attribution line.
- **My Methods, Share import and the Calculators in the design direction** (slices 7 and 10
  of `docs/design/direction.md`, 2026-12-19; its section 6 holds every decision): the three
  pages are composed from the shared parts and their stylesheets keep only layout. **My
  Methods** is the direction's page header (title, subtitle, licence line, "Import from link"
  and one primary "New Method") over the shared `DataTable` (cards in Cards, the table in
  Ledger and Panels, the Table | Cards switch), opening on profit per hour with a method whose
  profit is unknown last and shown as an em dash with a line saying why. A row's actions are
  Edit, Share and a delete behind `ConfirmModal`. The list is the player's own methods only
  (`origin=custom`) and loads in pages of 200 through the shared chunked-list hook, the
  sentinel pulling in the next page as it is reached — the list keeps the page's own
  scrolling until the answer says it is longer than one page, then takes the shared frame
  (direction.md 6.11) — with a quiet line naming the loaded count ("Showing 200 of 250
  methods") while pages remain — the server's page cap is never
  a silent ceiling (#1173). A save that creates, imports or moves a method chases the pages
  until the saved method is on the list or the list is complete, then hands the row to the
  table as one request to bring it into view: membership in the loaded list alone never
  meant on screen, for the frame's scroll container holds hundreds of rows below the fold
  (#1245). **The editor is a dialog** (`Modal
  size="lg"`) whose fields are the shared form controls and whose three lists (Inputs, Outputs,
  Requirements) are tabs, each the shared `DataTable`; the item picker is the shared table
  (`ItemPicker`: search, then a row or its pick button picks, Enter searches and submits
  nothing). Under the lists, three `Stat`s give the inputs total, the outputs total and the
  estimated profit per iteration at pick-time guide prices; the profit is recomputed live on
  save. **Share** is a dialog with the link in a field and a Copy action: "Copied!" is a
  status, a clipboard that could not be reached is the field's error. **The import page is the
  same form read-only** (`MethodForm` with `readOnly`: every control disabled, the same tabs)
  with "Save to My Methods" as its one primary action and "Share onward" opening the same
  share dialog; a wiki address in the link that is not a runescape.wiki page is the Wiki URL
  field's error. **The Calculators page** is one machine as one shared `Section`: the item
  picker and the assumptions at the left, a result strip of two `Stat`s at the right (profit
  per hour on the raised plate, profit per item beside it, each signed, coloured and named
  `live-computed`), the per-item working as the shared `DataTable` (line with its operator,
  kind and age, amount in gp; the page's order, so no sort controls) under them, and the
  sources and limits last. The charge-cost field is the shared `MoneyInput` in a shared `Field`
  with a chip naming the kind in use (`wiki-stated`, or gold `user-entered` once the player's
  figure applies); the machine's constants are grouped as "Fixed by the wiki". Before an item
  is picked the result is an `EmptyState`; while the first answer is calculated
  `SkeletonStats` holds the strip's shape; an answer stays on screen while it is recomputed. The
  picker, the assumption field, the result strip and the working's columns are the shared machine
  scaffold, `frontend/src/components/MachineCalculator.js` (`MachineItemPicker`,
  `MachineAssumptionField`, `MachineResult`, `MachineLedger` and the `useMachineCalc` state
  machine: draft to debounced assumption, one request keyed by item and assumption with retry,
  the last answer kept under a failure, the wiki's default and constants surviving it, stale at
  48 hours); the page keeps the machine's own constants, ledger lines and assumption semantics,
  so the next machine calculator (plank maker, hide tanner, partial potion producer) composes the
  same scaffold with only its specifics.
  **FormControls** gained `TextArea` and `Fieldset`, and `Field` now ties its label to the
  control by id (it no longer wraps the control) with optional `id`, `action` and `meta`;
  `DataTable` gained `sortable={false}` and `rowActionLabel` / `rowActionHeader`; `Modal`
  gained `size="lg"`. Money figures on these pages go through one seam, `frontend/src/gpFigure.js`,
  until those pages take the shared `Money` figure (the direction's slice 1, built).
- **Farming yield formulation** (`backend/src/services/farmingYield.js`): the RuneScape Wiki
  Farming page's full yield formulation and its three tables — harvest lives (3 base lives;
  compost/super/ultra +1/+2/+3; plant power 1/2/4/7/10 seeds), the low/high pair bonuses
  (magic secateurs +10% both floored, amulet of nature +8% high only, ring of whispers +1%
  additive, amulet and secateurs never stacking), and the outfit saves (crop farmer 5%,
  master farmer 10%) — as one pure module with no I/O. It answers the stat roll
  (each /98 term floored individually, the level capped at 99, per the wiki's own calculator
  source), the chance to save ((stat roll + 1)/256) and the expected yield per patch as an
  exact reduced fraction; the page's worked example (level 50 potatoes, pair 101/180, on
  supercompost: 1280/115 — 1280/101 with magic secateurs) is pinned to the digit in
  `backend/test/farmingYield.test.js`. It covers harvest-lives crops only (herb, allotment,
  hops, cave nightshade): a seed with no base lives, junk inputs, and yields with no finite
  expectation (a stat roll of 255+) answer null or Infinity, never a folded 0. A positional
  `null` options object is guarded to the same null answer instead of a TypeError. The
  per-seed low/high stat pair is the wiki calculator's own table,
  `Module:SkillUtils/SeedData`, stored attributed in
  `backend/src/data/farming-seed-yields.json` (read 2026-12-20); the seed store
  (`farming_seeds`) supplies the level, seed amount, growth time, protections and crop.
- **Calculators: Farming money-maker** (`backend/src/routes/calculators.js`):
  `GET /api/calculators/farming?seed=&level=&compost=&seeds_planted=&secateurs=&amulet=&ring_of_whispers=&outfit=`
  resolves one seed from `farming_seeds` by page name (a blank or junk `seed` is 400, an
  unknown one 404) and prices its seed, its first harvested crop and every protection payment
  through the drops calculator's path (cached `/latest` first, then the catalogue, then the
  item's value, then an honest unknown) with each figure's kind and the age of the source
  that answered it (a latest price carries the `/latest` feed's own instant — or no instant
  at all, `fetched_at`/`age_seconds` null, when the feed entry carries none, never the
  catalogue's; a catalogue price the catalogue snapshot's; an unknown price none). `level` defaults to the seed's
  requirement; `compost` (none/compost/supercompost/
  ultracompost), `seeds_planted` (1/2/4/7/10), `outfit` (none/crop/master) and the
  `secateurs`/`amulet`/`ring_of_whispers` toggles default to the formulation's own defaults
  and every one is validated (400 on junk). The expected yield is the wiki formulation's per
  patch (exact fraction beside the number); profit per patch-run =
  expected yield × crop price − seed amount × seed price − protection cost, and profit per
  hour = that × `60 / cycle_length` (cycle_length in minutes; back-to-back replanting with no
  planting or digging time is stated as an assumption). The two profits age by the stalest
  instant among the priced inputs that entered them — `fetched_at`/`age_seconds` null when a
  profit has no figure or a priced input carries no instant, never the catalogue's
  unconditionally. An unknown price never folds to 0:
  the affected figures are null with `prices_known: false`, and the coverage names the price
  (`seed "…"`, `crop "…"`, `protection "…"`). A predetermined-yield crop (no lives low/high
  pair) is answered as not covered with the reason and, when the store has one, the
  wiki-stated yield labelled `wiki-stated`; the GET starts no harvest or sync, only the
  cached pricing path. It complements Methods and never duplicates a Methods row.
  With `?profile=` the seed's stored level is the verdict (`can_do`,
  `missing_requirements`, `uncheckable_requirements`), an unknown profile answers 404
  before the catalogue is read and `can_do=1` answers 404 (`Seed not available to
  this profile`) for a seed the character cannot grow; the character's own Farming
  level then defaults the yield input (labelled `level_kind: 'profile'`), an explicit
  `?level=` still winning over it (`user-entered`), and the no-profile fallback stays
  the seed's requirement.
- **Calculators: PvM drop value** (`backend/src/routes/calculators.js`):
  `GET /api/calculators/drops?monster=&kills_per_hour=` serves one monster page's stored
  stats (every `monsters` version) and every stored drop line (`monster_drops`), each
  priced through the same path as `GET /api/prices`: the latest reported trade, then the
  catalogue price, then the item's value, then an honest unknown — never a fabricated 0 —
  with its kind and the age of the source that answered it (a latest price carries the
  `/latest` feed's own instant — or no instant at all, `fetched_at`/`age_seconds` null,
  when the feed entry carries none, never the catalogue's; a catalogue price the catalogue
  snapshot's; an unknown price none). Expected value per kill = Σ(rolls ×
  rarity fraction × expected quantity × price) over exactly-known lines; the quantity is
  the midpoint of the wiki's low..high when they differ (labelled), and a missing rolls
  value counts as one roll (labelled). A line that cannot contribute exactly (a
  non-fraction rarity, an item not in the catalogue, an unknown price, an unknown
  quantity) is still listed with its reason and is never folded in as 0; the answer
  carries its coverage counts. The live-computed totals age by the stalest instant among
  the priced lines that entered them (`value_per_kill` and its labelled `value_per_hour`):
  `fetched_at`/`age_seconds` null when nothing could be priced or an included line's price
  carries no instant, never the catalogue's unconditionally. `kills_per_hour` is the player's own assumption and adds a
  labelled value per hour. The wiki's per-line `Drop Value` rides along as a `wiki-stated`
  cross-check sum with its own coverage: `lines` (every drop line considered), `included`
  (the lines that entered the sum), `excluded` and `excluded_by_reason` (no Drop Value,
  the wiki's sentinel, an unresolvable item, a non-coin currency, a non-exact rarity, an
  unknown quantity), so a count smaller than the drop lines says why. That value is the
  item's per-unit high-alchemy value (from
  Module:GEHighAlchs/data.json, then exchange._highalch, then
  infobox_item.high_alchemy_value), and the wiki emits a non-positive value (in
  practice 0 or -1) when the item cannot be alchemised, so a stored value <= 0
  means "no wiki-stated value" and is not counted. Coins are the wiki's documented
  exception: DropsLine pins their Drop Value at 1 because coins have no alch value, so a
  coin line counts. Any other positive Drop Value whose item resolves in the catalogue,
  is not Coins and has no positive high-alchemy value is treated as an altvalue (a
  non-coin currency such as tokkul or zemomark, whose currency the data does not
  record): it is labelled `wiki-stated (non-coin currency)` and kept out of the
  cross-check too. A Drop Value on an item the catalogue does not resolve is labelled
  `unverifiable (item absent from catalogue)` instead: no currency is asserted, because
  it may be an ordinary alchemisable item the catalogue lacks. It states what it does not cover: supply and death costs,
  per-version drop tables (the store keys drops by page), rarities the wiki states
  only as a word with no exact `Alt Rarities` statement, and the rare drop table's
  inner table. Unknown monsters answer 404; a missing
  monster or a malformed `kills_per_hour` answers 400. With `?profile=` each monster
  version gains its verdict from the shared requirement matcher: the version's stored
  Slayer level is the player requirement ("Slayer 70"), and a members-only flag is a
  requirement the profile cannot check, so it is reported uncheckable and never
  filters; the monster's own combat level and life points are its stats, never
  requirements. `can_do=1` keeps only the can-do versions and answers 404
  (`Monster not available to this profile`) when the page had versions and none
  survives; a drops-only store (no versions) is served unchanged; an unknown profile
  answers 404 before the catalogue is read.
- **Calculators: Smithing profit** (`backend/src/routes/calculators.js`, arithmetic in
  the pure `services/smithingProfit.js`): `GET /api/calculators/smithing?metal=` serves
  one metal's rows from the wiki's own Smithing profit calculator
  (`Module:Smithing profit calculator/Data`, transcribed with its wiki attribution line
  in `backend/src/data/smithing-profit.json`): per row the level, XP, bars, the item's
  price and the profit per item and per XP at live catalogue prices, plus the
  scroll-of-efficiency variant (2% of bars saved). Rows rank best-first by profit per
  XP (`ranked_by` names the key) with unpriced rows last, each listed with
  `prices_known: false` and its reason, never a folded 0: a catalogue price is a price only when it is a finite positive
   number (the live feed's rule), so the catalogue's 0 "no price" sentinel is an
   unknown price, never a free item. The high-alch cross-check
  answers the catalogue mapping's own `highalch` when it states a finite one: a
  positive figure is labelled `wiki-stated`, the same figure the High Alch table
  prices with, and a non-positive one (0 means the item cannot be alchemised)
  answers no figure with the `cannot be alchemised` kind. Only when the mapping
  states none does it fall back to the derived `floor(value × 0.6)`, labelled
  `derived floor(value × 0.6)`; `high_alch_profit` is live-computed from that
  figure and the item's price, or null when there is no figure. The answer
  also carries `from_scratch`, the ore → bar smelting step priced beside
  buying bars: one row per recipe-bucket smelting row the wiki harvest stores
  for the metal's bar (`source='wiki-recipe'`, matched by output), each with the
  recipe's ore inputs and quantities, the ore cost at the same live catalogue
  prices (never the harvest-time snapshot), the bar price, and the profit — the
  bar's proceeds less the ore cost, per bar and per XP (`ranked_by: profit_per_xp`,
  priced rows before unpriced with the same `prices_known`/`unpriced_reason` honesty).
  Smelting at a furnace never fails, so one ore set always yields the one bar the
  row prices — the block's `assumptions` state it. The recipe's wiki-stated Smithing
  level and XP ride beside the live profit as a cross-check; the recipe bucket
  states no profit, so every profit figure is `live-computed`. The view reads the
  stored rows only (a GET starts no harvest) and stores nothing itself; a metal
  whose bar the harvest holds no recipe for answers an empty `rows`. A missing, blank
  or unknown `metal` is a 400. It states what
  it does not cover (per-hour rates, boosts, blast-furnace
  variants, the elder rune and primal metals) and carries the response's `wiki` block —
  the wiki attribution line's source (page, module and access date). The
  Calculators page's Smithing screen shows it: pick a metal to see the bar's
  price, the ranked rows, the from-scratch smelting table with its furnace
  assumption, and the not-covered list. With `?profile=` every row — bought bars
  and from scratch alike — gains
  its verdict from its stored Smithing level (the shared requirement matcher's
  `can_do`/`missing_requirements`/`uncheckable_requirements`), `can_do=1` keeps only
  the rows the character can smith (best-first order preserved), and an unknown
  profile answers 404 before the catalogue is read.
- **Calculators: skill XP** (`backend/src/routes/calculators.js`, arithmetic in
  `services/xpCalculator.js`, XP-to-target from `shared/xpCurve.js`):
  `GET /api/calculators/xp?skill=&from=&to=` answers what reaching a level range in one
  skill costs and how long it takes. It takes the same decorated methods Methods lists
  (`services/methodView.js` is the one decoration both routers use): per method, cost per
  XP is `-profitPerHour / xpPerHour` (negative when the method pays you to train), hours to
  target is `xpNeeded / xpPerHour` and the estimated total cost is that cost times the XP
  needed. Methods rank cheapest first (name breaks ties), and every figure carries its
  kind (XP rate wiki-stated or user-entered by source; profit live-computed from daily
  guide prices) and the price snapshot's age. A method with unknown prices or no positive
  XP per hour is excluded with its reason, never folded in as zero. Wiki-harvested methods
  also carry the wiki's own stated profit and XP per hour as a cross-check. Levels are
  whole numbers clamped to the curve's `1..MAX_LEVEL`; a malformed or reversed range is a
  400. It states what it does not cover (boosts and bonus XP, wastage, Grand Exchange tax,
  requirements) and leaves each method's own assumptions on that method. The visual
  calculator page waits for the design lead.
- **Calculators: no duplicate of Methods, checked structurally**
  (`backend/test/calculatorsNoMethodDuplicates.test.js`): every money-maker calculator
  exposes its rows through a `listRows()` export on its module (`services/inventionMachines.js`
  and `services/smithingProfit.js` for the data files; `listRows()` on the four harvest
  services for their stored rows), each row naming the calculator, its label, the wiki page
  it cites, its one skill and the items it produces. The test loads all six calculators' rows
  and the seed + `wiki-mmg` methods the recorded harvest fixtures
  (`backend/test/fixtures/`) produce through the app's own services, and fails when a
  calculator row and a method share a wiki page (compared by the canonical title — the
  harvest writes it on its rows, a seed's is decoded from its stored wiki_url — with the
  numeric page id resolved beside it at harvest time) or an output item + skill pair —
  naming both sides in its failure. The same item under a different skill is two
  money-makers (the machine's Invention-driven conversion versus the player's hands), not a
  duplicate. This is the structural guarantee behind "no money-maker duplicates a method
  shown in Methods".
- **Buy planner** (`backend/src/routes/buyPlan.js`):
  `GET /api/buy_plan?itemId=&quantity=` splits one target purchase across the item's
  4-hour Grand Exchange buy-limit windows from the catalogue alone (no upstream work
  beyond `getItemMapping`): the amount to buy now, the per-window limit, the window
  count (`ceil(target ÷ limit)`), the last window's quantity, and the cost per window
  and in total at the current guide price with its kind and age. An item with no stored
  limit answers an explicit 422 unknown-limit error rather than assuming one; a missing
  price is 422, an unknown item 404, and malformed ids or quantities 400. The assumptions
  state that the limit is the wiki's and that no Grand Exchange tax applies to buys (the
  tax is on sales).
- **Portfolio** (`backend/src/routes/portfolio.js`, replay in `backend/src/services/positions.js`):
  GET /api/portfolio computes per-item positions from the stored trades and the same
  catalogue price path: quantity held (buys minus sells), average cost basis from the buys,
  realized P/L per sell (proceeds minus the Grand Exchange sale tax from geTax.js, minus
  cost basis at the average), unrealized value at the position's current price with its
  kind and age, and a break-even sale price after tax; plus totals (invested, realized,
  unrealized, net worth). The replay's oversell conventions are deliberate and pinned by
  positions.test.js: a sale that takes the holding negative still realizes its whole sold
  quantity at the going average — proceeds minus tax minus sold quantity × average — and
  a non-positive holding keeps no basis, so a later buy's covering units (the ones that
  just close the short) carry no cost basis and only the units beyond the cover average
  in. Each served position's `item_name` is the catalogue's current name when its
  `api_item_id` resolves in the catalogue, else the newest trade's stored item name
  (newest by traded_at, then id), else the bare item id — a renamed holding shows the
  catalogue name, not the stale log name (#948's rule). Each position's `wiki_url` agrees
  with that label: the catalogue name's page for a resolved id, the stored trade name's
  page only when that name is a page title — a name made only of digits is the bare id
  the offer-reader ingest stored while the catalogue was cold (routes/trades.js), and it
  answers null rather than a wiki page that does not exist. Each position's `current_price`
  labels its own price: kind
  `latest` (a live WeirdGloop `/latest` price) carries the feed's own instant as
  `fetched_at` and its age as `age_seconds` — the response's timestamp for that entry,
  exposed by `services/weirdgloop.js` beside the prices (`getLatestTimestamps`), never the
  catalogue's — and a `/latest` entry with no readable instant answers `fetched_at`/
  `age_seconds` null with the kind kept, the unknown price's own shape (the catalogue's
  instant describes the guide prices, never that figure); kind `dump` carries
  the catalogue snapshot's fetch time; kind `unknown` answers `fetched_at`/`age_seconds`
  null — no figure exists for the catalogue's instant to describe (#1244), the same
  null/null GET /api/prices serves an unknown. The response's top-level `price` meta names what
  the held, priced positions actually used — `latest`, `guide price (daily)`, or the
  explicit `mixed (latest + guide price (daily))` when they priced differently — with the
  stalest instant used as its age; when nothing was priced (a cold catalogue, an unpriced
  holding, an empty book) or no used price carries a readable instant it answers `unknown`
  with `fetched_at`/`age_seconds` null — nothing used a guide price, and a stalest-instant
  claim would hide the instant-less price's unknown age. Values never
  change with the meta: an item with an unknown price answers prices_known: false with null
  price-dependent figures. When the catalogue itself cannot be read — an offline start, a
  moved data directory, upstream down — the snapshot degrades to that same unknown-price
  answer for every position: the stored trades still serve everything they derive
  (quantity, average cost basis, invested, realized P/L), never a 502 (#1165, the
  watchlist route's rule); a failed /latest read is no quotes, never a failed
  snapshot; and a failed catalogue read skips the /latest fetch and its timestamps read
  entirely (#1197) — with the empty mapping every quote would be discarded at
  currentPriceView's !item branch, so offline the snapshot waits for no prices it throws
  away (the watchlist route's first rung keeps pricing from /latest without a catalogue,
  #1168). Read-only GET; no harvest or upstream work beyond the normal
  price path. Both portfolio routes replay through the one position logic in
  services/positions.js (average-cost buys, tax-aware sells). Each sale's bond
  exemption resolves like the served label: the catalogue's current name for the row's
  resolved api_item_id, the stored row name only for a row with no resolvable id
  (#1001), per trade, so a mid-log rename cannot move a sale's exemption. The
  net-worth series reads that identity from the cached catalogue only (never a fetch),
  keeping its stored-only contract. A
  stored api_item_id spelling is canonicalized (services/itemIds.js) before it is joined
  to the catalogue or price_history, so a leading-zero id prices like its plain form.
  Trades replay in instant order, then record id - the same `byTradedAt` order the
  net-worth series uses - never in the text order of `traded_at`, because an ISO
  spelling with an offset ('2026-03-25T23:00:00+02:00' is 21:00Z) sorts wrongly as text
  and would apply a sale before its buy. A legacy loose spelling the strict grammar
  rejects has no instant: it sorts after the placed trades, by stored text then id, so
  the order stays deterministic. The replay consumes the trades list's
  `unsafe_product` flag (services/tradeProduct.js, the one rule both sides share): a
  flagged trade's cost enters the basis from `quantity_times_price` - the exact
  product - carried beside the float sum as a BigInt and divided into the average
  once, so the digits past `Number.MAX_SAFE_INTEGER` are never lost to the float
  product; the carry ends at a partial sale (whose retired basis is float-derived),
  and fields that are not whole numbers take the float path unchanged. Break-even starts from the tax-derived bound around
  the average cost rather than scanning up from it one gp at a time, and its bond
  exemption reads the same resolved name the served label carries - a bond logged under
  an old name or a typo keeps its exemption, and a non-bond whose stored name says Bond
  gains none - and the replay's sale tax reads it too, so realized P/L, break-even and
  the net-worth series agree about one holding. The same replay is
  exposed as `listHeldItems` - the still-held item id, stored name and quantity, with no
  catalogue or price read - which the update warnings use.
- **Portfolio CSV export** (`backend/src/routes/portfolio.js`, `backend/src/services/portfolioSnapshot.js`):
  `GET /api/portfolio/export` answers the snapshot `GET /api/portfolio` computes - both
  routes call the one `buildPortfolioSnapshot`, which replays through the same
  services/positions.js - as `text/csv` attached as `portfolio.csv`, RFC 4180 records
  separated by CRLF. Columns: `row_type` (`position` or `totals`), `api_item_id`,
  `item_name`, `quantity_held`, `average_cost_basis`, `realized_pnl`, `unrealized_value`,
  `unrealized_pnl`, `break_even_price`, `price`, `price_kind`, `price_age_seconds`,
  `prices_known`, then the totals row's `invested`, `realized`, `unrealized` and
  `net_worth` (empty on position rows). A holding with an unknown price leaves its
  price-dependent cells empty with `prices_known` false, never a 0. The export degrades
  with the snapshot: when the catalogue cannot be read it still answers 200 with the
  stored rows and those empty cells, never a 502 (#1165). The `item_name`
  column carries the same resolved label the snapshot serves (the catalogue's current
  name for a resolved `api_item_id`, else the newest trade's stored name, else the item
  id), and `realized_pnl` the same oversell replay: a sale taking the holding negative
  realizes its whole sold quantity at the going average, and a later buy's covering
  units carry no cost basis. Text cells go through
  the shared CSV writer (`services/csv.js`) the trade log's export uses too, so a text
  cell beginning with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with a
  single quote; cells the route knows are numeric are written unguarded, so a negative P/L
  stays a number a spreadsheet can sum. Read-only GET; no harvest or upstream work beyond
  the normal price path.
- **Net worth over time** (`backend/src/routes/portfolio.js`):
  `GET /api/portfolio/networth?from=&to=` replays the recorded trades day by day through
  the same shared position logic and values each day's holdings at the stored daily
  price_history price — one point per UTC day with invested, realized (cumulative),
  unrealized, net worth, prices_known and price_age_days. The shared replay carries the
  snapshot's oversell conventions: a sale taking a day's holding negative realizes its
  whole sold quantity at the then-going average, and a later buy's covering units carry
  no cost basis. `from`/`to` are optional UTC
  dates (YYYY-MM-DD): the default serves the stored window (the earliest stored day —
  first trade or first stored price of a traded item — through today, UTC) clamped to the
  newest 366 days; an explicit window wider than that 366-point cap answers 422 naming
  the cap, and malformed or calendar-invalid dates, or `from` after `to`, answer 422. A
  window starting mid-history still replays everything before it, so its first day
  carries the holdings and realized P/L built up earlier. A day with no stored price for
  a held item carries the last stored price forward, with price_age_days labelling the
  oldest price used (0 = priced that day); a holding never priced at or before a day
  makes that day's unrealized and net worth null with prices_known: false, while
  invested and realized stay numeric (they are trade-derived). Trades join the UTC day of
  their instant (a timestamp without an offset reads as the machine's local time, as
  Date.parse reads it; within a day, the shared instant-then-id order); rows whose traded_at
  is not strict ISO-8601 cannot sit on a day — they are excluded from the replay and
  counted in non_iso_count, like the trades list. Read-only and stored-only: the route
  makes no upstream call. The chart that draws the series waits for the design lead.
- **Trade log and its CSV export** (`backend/src/routes/trades.js`):
  `GET /api/trades` serves one bounded page of trades, newest first, with an inclusive
  `from`/`to` `traded_at` range (a date-only `to` covers the whole day) and an
  `api_item_id` filter. The `api_item_id` filter compares canonical item ids
  (`services/itemIds.js`): leading zeros are stripped keeping one digit, so a
  legacy row stored as `0453` answers `?api_item_id=453` and a row stored as
  `453` answers `0453`; a non-numeric id is matched exactly, an empty stored id
  never matches a numeric filter, and new trades store the canonical spelling.
  `limit`/`offset` and the range come from the shared
  `middleware/queryParams.js` helpers (`parseIntegerParam`, and `parseTimestampParam` in
  its strict mode, which keeps the calendar grammar: a `2026-02-30` bound is 422, never
  March 2); the defaults are 50/0, `limit` is capped at 200 and `offset` at 1,000,000.
  Rows written before #387's strict grammar can still hold loose
  `traded_at` spellings (`December 19, 2026`, ambiguous `01/02/2026`): they are never
  rewritten, only surfaced at read time, classified with the same `isIso8601Timestamp`
  the write paths enforce. Each trade carries `traded_at_iso`, and the response carries
  `non_iso_count` for the rows matching the item filter. With no date filter those rows
  are still served, after every ISO row and ordered by id (a leading letter would
  otherwise sort them above the dated rows); a `from`/`to` filter cannot place them, so
  it excludes them from `count` and `trades`, and `non_iso_count` is how many were
  dropped that way. Each listed trade also carries `wiki_url`: the wiki page of its
  item, resolved from the warm catalogue by the canonical item id as the saved, frequent
  and collection lists answer it (`getItemIndexCached`, so the list never starts an
  upstream fetch; null while the catalogue is cold or holds no such id).
  Writes carry the contract from #836: `quantity` and `price_each` each pass
  `parsePositiveInteger` (a whole number from 1 to 1,000,000,000), and their
  product must stay at most `Number.MAX_SAFE_INTEGER` (9007199254740991) — the
  portfolio replay multiplies the pair in float, and a larger product silently
  loses precision in the cost basis and P/L — so a larger pair is answered 422
  (`quantity * price_each must be at most 9007199254740991`). Rows stored before
  that cap are never rewritten: every trade the list, the single-trade
  responses of create, update and ingest and each CSV export row serve carries
  `unsafe_product`, true when the stored `quantity × price_each` exceeds the
  safe range (for whole fields computed exactly, with BigInt, so it never
  inherits the float's error), and when it is true and both stored fields are
  whole numbers also `quantity_times_price`, the exact product as a decimal
  string. A row stored before the write validators can hold a non-whole
  (rounded) field: the flag is then the float rule's answer and the exact
  string is omitted, never approximated, so a consumer reads `unsafe_product`
  true without it as "the exact product is unavailable" (an older response
  shape carries no `unsafe_product` at all).
  Surfacing only — recomputing or migrating the stored rows is not this route's
  job. Both fields are consumed, never ignored: the portfolio replay
  (`services/positions.js`, shared with the net-worth series) computes a flagged
  trade's cost from `quantity_times_price` instead of the float product, and the
  Trades page shows a flagged row's exact total through the shared money figure
  (the row, its delete confirmation, and the summary strip, whose sums add the
  exact products as BigInt and keep an exact sum's digits rather than going
  unknown past the safe range; a total with no exact product stays unknown).
  The unknown case carries a short "Too large to show" flag, and one `Note`
  under the strip explains it in the player's terms (no exact product was
  stored, so the portfolio uses the rounded total). The flag and the figure
  point at that note with `aria-describedby`, so the explanation is real text
  in the accessibility tree, never a pointer-only `title`.
  `GET /api/trades/export` streams the whole filtered set as RFC
  4180 CSV with the same order and exclusion (the older `/export.csv` spelling still
  answers), and names how many a date filter dropped
  in the `X-Trades-Excluded-Non-Iso` response header (0 when none). Its rows end with
  the same two derived columns the list serves (`unsafe_product`, then
  `quantity_times_price`, empty when unavailable), so the export is
  self-describing: a spreadsheet multiplying `quantity` by `price_each` can see
  when that product lost precision, and can read the exact product where there is
  one. Any cell whose text
  begins with `=`, `+`, `-`, `@`, a tab (0x09) or a carriage return (0x0D) — player-entered
  notes and wiki-sourced item names alike — is prefixed with a single quote so it cannot
  evaluate as a formula when the file opens in Excel or LibreOffice, at the cost that a
  neutralized cell imports with that leading apostrophe.
- **Offer-reader ingest** (`backend/src/routes/trades.js`, `backend/src/services/tradeIngest.js`):
  `POST /api/trades/ingest` takes a *parsed* Grand Exchange offer (`api_item_id`,
  `direction`, `quantity`, `price_each`, `offer_placed_at`, and optionally `item_name`).
  It never sees a screenshot: the capture half runs on the desktop, and the privacy rule
  ("never saving or sending the screenshot") is the capture half's - out of scope here.
  The dedupe key is deterministic from the parsed fields (item + side + quantity + price
  + offer instant, timestamps reduced to epoch milliseconds), so equivalent spellings of
  one offer collide while a changed price or quantity does not. The instant must be a
  strict ISO-8601 spelling - a date or date-time with optional fraction and offset,
  calendar-valid (`isIso8601Timestamp`) - the same grammar the trade log's `traded_at`
  and its `from`/`to` filters enforce, because SQLite's date functions read only ISO
  spellings (anything else silently falls out of a date range) and the key must not
  depend on the runtime's locale. The trade is written with
  `source = 'offer_reader'` and that key; a repeat answers 200 with the existing row and
  `duplicate: true`, a new offer 201 with `duplicate: false`. `source`/`dedupe_key` are
  PRAGMA-guarded columns plus a partial unique index (`ensureTradeIngestColumns`,
  recorded by `020_offer_reader_ingest.sql` because SQLite has no
  `ADD COLUMN IF NOT EXISTS`); hand-entered trades keep a NULL key and are never
  constrained. The display name comes from the request, else the warm item catalogue,
  else the item id - ingest never starts an upstream fetch. The existing trade list,
  CSV export, update and delete shapes are unchanged.
- **Offer reader, the parse half** (`backend/src/services/offerReader/`, route in
  `backend/src/routes/trades.js`): the opt-in reader that turns an open Grand Exchange
  offer *on screen* into trade fields - the pixels half of the ingest above. The
  desktop capture half (the next bullet) reads the displays the player chose to show
  the app; the offer-reader page (its own pull request) crops one offer slot from
  those bytes and posts the crop to `POST /api/trades/offer-reader`; the
  route runs the reader and answers either the fields for the page to show for
  confirmation - which the page then posts to `/api/trades/ingest` itself - or the
  reason nothing was read. **It stores nothing**: no trades row, no file in the data
  directory (a test walks the directory before and after a read and requires the
  listing identical - names, sizes and the SHA-256 of every file), and the screenshot
  buffer lives in memory for the one parse and is dropped. **The screenshot is never
  sent anywhere**: the module has no network path - the OCR engine's English language
  model ships inside the app (`@tesseract.js-data/eng`, the 2.9 MB `best_int` LSTM,
  resolved from this install's own `node_modules`, `cacheMethod: 'none'` so no engine
  cache file is ever written; tesseract.js + core + data add about 58 MB unpacked to
  the packaged app's `node_modules` as installed - wasm core 43.2, data 13.2 (the 2.8
  MB `best_int` model the reader uses plus the 10.4 MB standard model it never loads),
  driver 1.3 - with no runtime download), and the backend test suite's offline guard
  fails loudly if the
  reader's own code opens a connection during a read. The guard's stubs bind the test
  process only - it cannot see inside the OCR worker's thread, where a dropped or
  remote model path would fall back to tesseract.js's CDN - so the bundling is pinned
  by a test on the engine's worker options instead (`offerReaderEngine.test.js`).
  - **Request contract.** `Content-Type` must be `image/png`; the body is read raw and
    capped at 8 MB (the issue pointed at "the icon cache's limit"; no icon cache exists
    in the codebase yet, so the reader states its own bound). A wrong content type, an
    empty body, bytes without the PNG signature or a PNG that cannot decode answer 415
    with `{ error: { message } }`; a body above the cap answers 413 the same shape. The
    header is validated before any decode by a walk over the whole chunk list
    (`services/offerReader/image.js`): a body whose header declares more than
    4096 x 4096 pixels answers 413, a body carrying a second IHDR header chunk answers
    413, and an interlaced body answers 415 - all before pngjs reads a pixel, because
    pngjs sizes its decode work from the LAST IHDR (its metadata handler overwrites the
    dimensions on every header it parses, so a tiny honest header followed by a huge
    one walked straight past a fixed-offset check: a 91-byte body decoded to a
    12000 x 12000 bitmap and +1.7 GB of buffers) and inflates an interlaced image with
    no length bound at all (plain `zlib.inflateSync` of the whole stream: half a
    megabyte of interlaced body inflates to half a gigabyte and more). The bound is
    chosen for the use - one offer-slot screenshot: the game's largest UI scale on a
    4K monitor is 3840 x 2160 for the whole screen and a single offer panel is a
    fraction of that, so 4096 on a side is generous headroom above any real crop, and
    it caps the decode allocation at 64 MB. A foreign `Origin` is refused 403 by the
    local API guard before the route runs, like every write.
  - **Answer contract.** 200 either way: `{ ok: true, fields, confidence, details }` or
    `{ ok: false, reason }`. `fields` is exactly what `/api/trades/ingest` accepts for
    one offer and can be read off the screen - `api_item_id` (resolved through the warm
    catalogue, `getItemMappingCached`, never a fetch and never a fuzzy match),
    `item_name` (the catalogue's exact spelling), `direction`, `quantity`,
    `price_each`. `offer_placed_at` is not on an offer screen: the page supplies the
    capture instant when it posts to ingest. The panel's total and any status words are
    reported in `details` (ingest takes neither); the total also backs the
    `quantity x price` cross-check.
  - **The confidence rule (the reader never guesses).** Every *recorded* field is
    built from OCR words (tesseract word boxes and confidences, one unwhitelisted pass
    over the whole crop, page segmentation mode 6) whose confidence must read at or
    above 80 of 100 - the offer's `confidence` is the weakest of them. Every number
    must pass the strict grouped-digits grammar (`^\d{1,3}([., ]\d{3})*$` or bare
    digits - the game's comma often arrives as a full stop; both spellings mean the
    same grouped integer, and anything else fails the read instead of being stripped
    down). The item name must resolve in the catalogue, a cold catalogue and an
    unknown item answer differently, `quantity x price` beyond
    `Number.MAX_SAFE_INTEGER` fails (the trade log's own bound), and a value word is
    only picked from directly under its label (within one and a half label heights, or
    the same row to the right) so the reader can never quietly record another row's
    figure. Any miss answers `{ ok: false, reason }` naming the field.
    The panel's total is never recorded, and it is verified by arithmetic instead of
    the confidence floor: of the readings that parse, the one `quantity x price`
    reproduces exactly is the total, however weakly the OCR read it (a five-figure
    quantity's total commonly reads just below the floor); a reading that parses but
    does not reproduce the product fails the read, and one that cannot parse fails
    too. A long total can arrive as several adjacent word fragments (a ten-digit
    figure does): the reader joins the same-row digit fragments beside the value
    word, and the join must still verify against `quantity x price`. The total's own
    OCR confidence is reported in `details`, never gating.
  - **A failed read never crashes.** The OCR worker is created with an error handler:
    without one, tesseract.js answers a rejected job by throwing inside its own
    message handler - an uncaught exception that exits the process (code 1) before
    the awaiting catch can run, which in the packaged app is Electron's main process.
    A job the worker could not run, or a worker that fails to start, therefore
    answers `{ ok: false, reason }` like any other failed read, and the next read
    starts a fresh worker (the errored one is never handed out again, and is
    terminated once no scan is still running on it). A test drives both failure
    paths with the worker's own contract faked (`offerReaderEngine.test.js`).
  - **Module layout.** `offerReader/scan.js` is the pure decision core (words + a
    catalogue lookup in, fields or a reason out - no file, clock, network or Electron
    access in the module itself; the test proves the main thread's part of a read by
    stubbing all of those to throw in the test process, with the engine warmed once
    so the model sits in wasm memory - the recognition itself runs in the worker's
    own thread, where those stubs and the offline guard cannot see);
    `offerReader/image.js` is the pure PNG check/decode (signature, a walk over the
    chunk list that validates the IHDR - one header only, not interlaced, within the
    bound - and the decode);
    `offerReader/engine.js` is the one impure piece - the OCR worker's lifecycle; and
    `offerReader/index.js` wires them into `readOffer(imageBuffer)`.
  - **Fixtures.** `backend/test/fixtures/offer-reader/` holds six constructed crops
    drawn by `backend/scripts/draw-offer-fixtures.js` (kept in the repository; the
    script defines its own anti-aliased stroke font, so no third-party font or data
    file enters the repository, and the regeneration test fails if the committed PNGs
    drift from what the script draws). Four offers cover the 100% and 150% UI scales, a
    buy and a sell side, a sub-1k and a 100m+ price, an optional guide-price row and an
    optional status row; the 150% pair carries the spec's hard shapes - 12,500 x 1,020
    (whose total the OCR reads below the confidence floor, carried by the quantity x
    price agreement) and 2 x 2,147,483,647 (a ten-digit total the OCR reads as two
    adjacent fragments, joined and verified); the two negatives are the game but not
    an offer slot (a chat box) and not the game at all (a gradient). Nothing personal
    is in any file. The capture half needs no recorded fixtures: it is unit-tested with
    fakes for the capturer and the display list
    (`backend/test/desktop-offer-capture.test.js`).
  - **Status.** The parse half, its route, its guarantees and its fixtures are
    shipped, and the page now calls it (below). The desktop capture half — the Electron
    bridge `window.rsDesktop.captureOfferScreens()` the dialog feature-detects — is
    shipped too (below).
- **Offer reader, the page** (`frontend/src/components/OfferReader.js`, composed by
  `frontend/src/pages/Trades.js`; issue #1355): one press on the Trades page turns an
  open Grand Exchange offer into one logged trade, over the two routes above. The
  dialog (`Modal size="lg"`) walks three steps on the shared parts only — the form
  controls, the shared `MoneyInput` (the player's corrections are money text; no page
  parses money itself), `Money`, `Badge`, `Note`, `ErrorState`, `PendingFigure`, `Chip`,
  `ItemIcon`:
  - **The entry action.** **Read an offer** sits in the page header beside Export CSV
    and Add trade, and alone on an empty log (the empty state keeps Add trade as the
    page's one primary), so the flow is reachable from the first minute. It renders in
    all three layouts through the shared header.
  - **Capture, opt-in.** Nothing is captured before the player presses. With the
    bridge, **Start capture** runs a three-second countdown (`role="status"`,
    cancellable — **Cancel capture** captures nothing) so the player can bring the game
    forward, then calls `window.rsDesktop.captureOfferScreens()` exactly once and shows
    one preview per display (a row of `Chip`s switches displays). The call is bounded at
    the read and the save's own 30-second timeout (`frontend/src/api.js`): a bridge that
    never answers — Electron's `desktopCapturer.getSources` can hang on Windows — gives
    up into the same `{ ok: false }` path with its reason as the `Note`, and the dialog
    is closable again (issue #1447). Without the bridge,
    or when it answers `{ ok: false }` (its reason stands as a `Note`) or throws, the
    screenshot **file** path is the flow: a PNG file input, always offered as the
    fallback.
  - **The crop.** The preview hugs the screenshot; the player draws the box around ONE
    offer slot three ways — pointer drag, two clicks (the first click anchors, the box
    follows the pointer, the second completes; Escape cancels), or the keyboard alone
    (the stage is focusable; the arrow keys move the box and Shift with an arrow
    resizes it, 8 native pixels a press; the first press places a default box a third
    across and a quarter down). The box is positioned in percentages of the capture, so
    the mapping holds at any preview size, and the crop is cut at the capture's own
    pixels — never the preview's — through the one browser-image seam
    (`frontend/src/offerCapture.js`: Blob/`ImageBitmap`/canvas, mocked in component
    tests, real in Playwright). The crop's state is text: the rect line names its size
    and position in native pixels (`aria-live`), so nothing is pointer-only.
  - **The read and the confirm.** **Read this offer** encodes the crop to a PNG Blob
    and posts it to `/api/trades/offer-reader` (`Content-Type: image/png` — the only
    bytes the flow ever sends) while a `PendingFigure`-shaped skeleton holds the form.
    `{ ok: true }` opens the confirm form holding exactly the fields the reader
    answered — item (read-only, its sprite), side, quantity, price each, each badged
    **read**, the opening note saying nothing the reader did not read is filled in —
    plus the panel's total as a matching cross-check line. **Placed on** and **Time**
    are the player's one input (`offer_placed_at`, badged **your entry**): they default
    to the instant the screenshot was taken or chosen, frozen for the dialog session —
    not re-ticking, so re-reading the same open offer lands on the same ingest dedupe
    key — and are the player's to correct. Confirming posts exactly the fields plus
    `offer_placed_at` to `/api/trades/ingest`.
  - **The answers.** `duplicate: false` closes the dialog with the page's status line
    naming the trade ("Recorded the sell of 5 × Abyssal whip … from your screen.");
    `duplicate: true` closes it saying the offer was already logged and adds nothing.
    A `{ ok: false }` read — or a 413/415 from the route's caps — shows **Could not
    read this offer** with the backend's reason, records nothing, and keeps the crop
    step standing with the box intact, so the player adjusts it and reads again. A
    refused log is an `ErrorState` inside the dialog with a Retry, the edit kept.
  - **Memory only (the nothing-saved-or-sent guarantee).** The captures, the decoded
    bitmaps and the crop live in the component's state and refs only: every object URL
    is created by the component so its unmount cleanup can revoke each one, every
    bitmap is closed, and an alive guard checked after every await releases a capture
    or a decode that lands after the dialog closed (the bitmap closed on arrival, the
    URL never created, nothing set). Nothing is written to storage or a file — pinned
    by component tests that stub `URL.createObjectURL`/`revokeObjectURL` and the
    storage APIs, spy the console and anchor clicks across the whole flow, and hold a
    source-level guard over the component and the seam (no `console.`, no storage, no
    anchor or download, no `toDataURL`). The screenshot never reaches the backend; the
    crop does, once per read.
  - **Tests.** `frontend/src/__tests__/OfferReader.test.js` (countdown then one
    capture; the file path and the bridge's failure reason; the crop posted as
    `image/png`; the confirm pre-filled and posted with `offer_placed_at`;
    `duplicate: true` adding nothing; a `{ ok: false }` read recording nothing;
    keyboard-only cropping; the buffers released on close) and
    `e2e/offer-reader.spec.js` over the real backend: the fixture `offer-sell-100.png`
    (5 × Abyssal whip at 137,000,000 — the one fixture whose item the e2e catalogue
    resolves) through file → two-click crop → fields → confirm → one trade; repeating
    it with the same placed-at instant → still one; `not-an-offer.png` → the reason,
    verbatim, and no trade; the dialog axe clean at the crop and confirm steps; the
    entry action under all three layouts.
- **Offer reader, the capture half** (`desktop/offer-capture.js`,
  `desktop/preload.js`, wired in `desktop/main.js` - both new files protected paths,
  the wiring a ~fifteen-line diff): the desktop half that feeds the parse half, kept
  thin for the same reason. `desktop/offer-capture.js` is a pure module in the
  injected-collaborator shape `desktop/updater.js` uses -
  `createOfferCapture({ desktopCapturer, screen })` - and imports nothing at all (no
  Electron, no Node built-in), so the backend's Jest setup runs it with fakes
  (`backend/test/desktop-offer-capture.test.js`); `desktop/preload.js` exposes exactly
  one thing to the app window, `window.rsDesktop.captureOfferScreens`, over the one
  ipc channel the shell registers (`offer-reader:capture-screens`); the window keeps
  `contextIsolation: true` and `nodeIntegration: false`. The page (the bullet above)
  feature-detects the bridge: with it, the countdown and the screen previews are the
  live flow; without it - the browser dev server - the screenshot file path is the
  flow.
  - **The contract.** `captureScreens()` takes no argument - nothing the renderer
    sends reaches the operating system - and always resolves: one capture of the
    player's displays (`desktopCapturer.getSources({ types: ['screen'] })`, never
    another application's window), requested at the largest display's native pixel
    size (DIP size x `scaleFactor`, so a 150 % UI scale reads cleanly) and answered
    `{ ok: true, screens: [{ id, name, width, height, png }] }` - `png` the PNG bytes
    at the size the capture came back at - or `{ ok: false, reason }`.
  - **The guarantees.** *Opt-in, one press, one capture*: nothing runs at startup, on
    a timer, on a hotkey or by polling - the module registers no listener of any kind,
    and a capture exists only while the renderer invokes the channel, once per
    invocation. *Never on disk, never off the machine*: the module makes no `fs` call
    and no network request - pinned by a source scan and by a test that stubs the
    file system, the network and Electron itself to throw and the capture still
    succeeds - keeps no cache, and the data directory holds no new file after a
    capture (a test walks it before and after). *Screens only.* Failures are answers,
    not crashes: no screens, a rejected capture, an empty thumbnail (a secure desktop
    such as a UAC prompt covers the screen) or a failing PNG encode resolve
    `{ ok: false, reason }`, the reason a short message that can never carry the
    captured bytes. The shell never talks to the network for this: the page crops the
    bytes and posts the crop to the local backend itself.
- **Player profile** (`backend/src/routes/profile.js`, `backend/src/services/hiscores.js`,
  `backend/src/schema/009_player_profile.sql`): `POST /api/profile` imports a character
  by name through Jagex's documented hiscores API (`services.runescape.com/m=hiscore`,
  `index_lite.ws`), parsing the CSV into skill levels, XP and ranks and upserting them
  locally into `player_profiles` / `player_profile_skills`. The hiscores client follows
  the house conventions (shared politeness budget, identifying User-Agent, response
  caching, 429/`Retry-After` back-off; failures map to 502/504, a 404 to 404); its
  response cache is bounded — entries past the five-minute TTL are swept and the size
  is capped at 100 names (oldest first) on every write, so a long session importing
  many names cannot grow it forever. `GET /api/profile` and `GET /api/profile/:name`
  serve stored rows only; reads never touch upstream, and the name route reads
  Express's already-decoded param once, so a name containing a literal percent answers
  404 like any unknown profile (never a decode error). A raw, unencoded percent in the
  URL cannot be decoded by Express before any route runs; the shared error handler
  answers it with the app's own 400 (`Malformed URL encoding in the request path`),
  never Express's internal wording. A re-import updates the stored
  row in place: `imported_at` keeps the first import's time and only `refreshed_at`
  moves. Skills carry RS3's official names in the lite-ws protocol order (slot 4 is
  Constitution, the skill renamed from Hitpoints in 2011; the full slot mapping is
  documented beside `SKILLS` in the hiscores client), and a profile imported before
  the slot-order fix is relabelled from its stored slot order on read — rows written
  under the old website display order are detected by positive evidence: any stored
  pair of labels whose relative order the two orders disagree on, comparing Hitpoints
  as its protocol name Constitution (a legacy import keeps every pair in legacy order,
  while a protocol-order import keeps protocol order, so one inversion proves the
  labels legacy; issue #860) (a legacy import whose upstream CSV had a malformed row
  is missing that slot; the match shifts rather than cancelling), while a sparse
  profile with no disagreeing pair is treated as protocol order (issue #743) and served
  under the protocol names, without a re-import and without rewriting the stored rows.
  Only the name leaves the machine, and only on an explicit import. Skill
  filtering by the profile is `GET /api/methods?profile=` (the bullet below); quest and
  item filtering are deliberately deferred.
- **Player profile, quests** (`backend/src/services/playerData.js`,
  `backend/src/schema/023_player_profile_quests.sql`, served by the same profile router):
  the same explicit `POST /api/profile` import also fetches the quest snapshot from
  Jagex's documented Player Data API (the Adventurer's Log module,
  `secure.runescape.com/m=adventurers-log/api/v1/playerData/<name>?includeQuests=true`):
  a `quests` map keyed by Jagex's internal quest id (368 entries live, including
  subquests and miniquests — a stable identity that survives renames), each entry
  `{title, difficulty, members, qp, eligible, status}` with status
  `NOT_STARTED`/`STARTED`/`COMPLETED` and difficulty 0 (Novice) to 4 (Grandmaster), 250
  the parent nodes of grouped quests; plus the API's top-level `qp` and `qp_max`. The
  client follows the same house conventions as hiscores (shared politeness budget,
  identifying User-Agent, a ten-minute response cache — the Adventurer's Log itself
  syncs on logout and caches responses up to ten minutes, 429/`Retry-After` back-off;
  failures map to 502/504, an upstream 404 to 404), and a malformed-but-200 body
  (missing quests map, a non-object entry, an unknown status string) rejects the whole
  import into 502 with nothing written — both upstream fetches happen before any write.
  Storage: `player_profile_quests` (per-quest rows keyed by quest id, upserted in place
  on re-import, quest ids that no longer appear upstream deleted) and
  `player_profile_quest_syncs` (the snapshot header: top-level `qp`, `qp_max`,
  `fetched_at`). Quest points are served from the stored top-level value, never summed
  from completed quests (Jagex documents in-game special cases that break summing).
  `GET /api/profile` and `GET /api/profile/:name` serve the stored quests beside
  `qp`/`qp_max`, each answer carrying `quests_fetched_at`, `quests_age_seconds` and the
  note that the Adventurer's Log syncs on logout and caches responses up to ten minutes;
  a profile imported before part 2 serves nulls, never zeros; an unknown profile 404s.
  API only — the profile's screen waits for the design lead; skill and quest filtering
  against the methods list is the bullet below (the `eligible` flag is not consulted:
  the filter reads the stored quest status).
- **Methods filtered by the player profile** (`backend/src/services/requirementLevels.js`,
  `backend/src/routes/methods.js`): `GET /api/methods?profile=<name>` loads the stored
  profile's skills and quest snapshot and annotates every listed method with `can_do` and
  its `missing_requirements` / `uncheckable_requirements`; `&can_do=1` keeps only the
  methods the character can do. A pure parser (`requirementLevels.js`, no I/O) turns the
  stored `{type,label}` requirement pairs into structured ones: a skill label is
  `"<skill> <level>"` ("Attack 70"), a level-less skill label ("Runecrafting"), or either
  with the harvest's " (recommended)" suffix, matched to the profile's skills
  case-insensitively. A missing requirement is a skill below its label's level, listed
  with its skill, `needed` level and `have` level (a merely recommended one is listed but
  does not make `can_do` false). A quest label (`{type:'quest', label}`) is matched by
  title to the profile's stored quests from Jagex's Player Data API, under a documented
  normalisation: case, punctuation and whitespace are folded (typographic apostrophes,
  dashes and ampersands included), a leading "The " is dropped from the title and from
  each "Parent: Sub" segment, and a label naming a parent spans its stored subquests. A
  match resolves to the least progressed stored status of that title (a parent is
  `COMPLETED` only when every matched subquest is, and duplicate titles resolve the same
  way every request); a quest not `COMPLETED` is a missing requirement listing the stored
  quest title and its `status` (for example `Recipe for Disaster: Defeating the
  Culinaromancer` with `STARTED`), and blocks `can_do` unless its label says
  " (recommended)". What the profile cannot check never filters: items, quest labels that
  match no stored quest (or every quest label when the profile has no quest snapshot,
  which answers exactly as part 1 did), and skill labels whose skill is not one of the
  profile's skills (an unknown skill name) are reported as uncheckable with their reason
  instead of being guessed at. The profile name is matched case-insensitively and an
  unknown one answers 404; a malformed `profile`/`can_do` answers 422 with
  `{error:{message}}`; the read starts no upstream work. Without `profile` the list is
  exactly as before, and list rows with equal sort keys fall back to name then id so
  results reproduce. Item-possession filtering is out of scope (the app holds no
  inventory data), as are the profile's `eligible` quest flag and any UI.
- **Calculators filtered by the player profile** (`backend/src/routes/calculators.js`,
  the loading path shared with Methods in `backend/src/services/profileFilter.js`):
  `GET /api/calculators/machines` lists every machine with its name and
  `invention_level`; `GET /api/calculators/machines/:machine` and
  `GET /api/calculators/alchemiser` take the same `?profile=<name>` and `&can_do=1`
  as the methods list, loading the stored profile through the one extracted
  `parseProfileQuery`/`loadProfile` path (case-insensitive name, the same 404
  and 422 shapes). Each machine has one requirement, its Invention level from
  `data/invention-machines.json`, answered as `requirements: { met, missing }`: a
  missing entry is `{ type: 'skill', skill: 'Invention', needed, have }` with the
  character's own level (null when the profile has no Invention row) - numeric data,
  never a parsed label. `can_do=1` keeps only `met` machines on the list and answers
  404 (`Machine not available to this profile`) for a single machine the character
  cannot build. The alchemiser's profile answer also carries `invention_level` (72).
  Without profile parameters every response is exactly as before; the list reads no
  catalogue, and a rejected or filtered-out request reads none either (the priced
  routes keep their normal catalogue price path, starting no harvest or wiki work).
  The four skill money-makers take the same `?profile=<name>` and `&can_do=1` through
  the same extracted path, their verdicts from the shared `requirementLevels.matchRequirements`
  over the skill level each row store already carries, stated as the wiki label shape
  ("Farming 64") and spread into each annotated row exactly as the methods list does
  (`can_do`, `missing_requirements`, `uncheckable_requirements`; the response also names
  the profile). `GET /api/calculators/drops` answers each monster version: its stored
  Slayer level is the player requirement, a members-only flag is a requirement the
  profile cannot check (no membership datum), so the shared guard reports it
  uncheckable and it never filters; the monster's own combat level and life points
  are its stats, never requirements. `can_do=1` keeps only the can-do versions and
  answers 404 (`Monster not available to this profile`) when the page had versions and
  none survives; a drops-only store (no versions) is served unchanged. `GET
  /api/calculators/farming` reads the seed's stored level as the verdict and answers
  404 (`Seed not available to this profile`) for a single seed the character cannot
  grow; the character's own Farming level becomes the yield input's default, labelled
  `level_kind: 'profile'`, while an explicit `?level=` still wins over everything
  (`user-entered`) and the no-profile fallback stays the seed's requirement.
  `GET /api/calculators/archaeology` and `GET /api/calculators/smithing` annotate
  every collection and smithing row from its stored level; `can_do=1` keeps only the
  can-do rows, with the archaeology `count` and `prices_known` recomputed over the
  survivors. A profile without the skill row reports the requirement uncheckable
  (`unknown skill`) and never filters, on all four.
- **Guides filtered by the player profile** (`backend/src/routes/guides.js`, the loading
  path shared with Methods in `backend/src/services/profileFilter.js` and the answers
  built by `backend/src/services/requirementLevels.js`): `GET /api/guides?profile=<name>`
  loads the stored profile's skills and quest snapshot through the same
  `parseProfileQuery`/`loadProfile` path as the methods list and annotates every listed
  guide with `can_do` and its `missing_requirements` / `uncheckable_requirements`;
  `&can_do=1` keeps only the guides the character can do, with `total` and the
  `limit`/`offset` page computed over the filtered set. The answers are the methods
  list's word for word: a skill label is matched by name and level, a merely
  " (recommended)" one is listed without blocking, a quest label is matched by title to
  the stored quests (a parent label spanning its subquests, the least progressed status
  deciding), and what the profile cannot check — other requirement types such as items
  (`{type:'other', label}`), quest labels no stored quest matches and skill names the
  profile does not have — is reported uncheckable and never filters. An unknown profile
  answers 404 before any row work; a malformed `profile`/`can_do` answers 422 with
  `{error:{message}}`; the profile name is matched case-insensitively and served with its
  stored spelling; the read starts no sync or wiki work. Without profile parameters the
  list is byte-for-byte today's body (`guides`, `total`, `limit`, `offset`, no
  annotation keys on any guide).
- **Auto-update, the updater module** (`desktop/updater.js`): the shell's update policy around electron-updater's `autoUpdater`, which the wiring (a protected-area change that follows) creates and passes in. `createUpdater({ autoUpdater, version, log, notify, onChange })` turns on background download and install-on-quit, allows prereleases only when the running version is one (a `2.0.0-beta.x` build receives beta builds), maps events to two notifications ("A new version is downloading", "Restart to update"), and installs on the spot only through `quitAndInstall()`, on an explicit request. `check()` never throws or rejects and nothing touches the network before it; the feed is the `latest.yml` electron-builder publishes to this repository's GitHub Releases. Unit-tested with a fake `autoUpdater` in `backend/test/desktop-updater.test.js`; how updates work is in `desktop/README.md`.
- **Auto-update, the portable build** (`desktop/portable-updater.js`): the portable exe is an NSIS launcher that unpacks the app under `%TEMP%`, so electron-updater cannot update the player's own file; this module does. `createPortableUpdater({ currentVersion, launcherPath, log, notify, onChange })` — the same plain-module shape, with `fetch`, the file system and `spawn` injected — reads this repository's GitHub release list (cached for four hours per app run; the tray's "Check for updates" asks again), puts the newest published release that is newer than the running version (a beta takes betas and finals, a final takes finals) and carries `RuneScape-Money-Calc-<version>.exe` on offer, and on an explicit "Download update" streams that asset into the launcher's folder and checks its SHA-256 against the release's `digest` (no digest or a mismatch: the file is deleted and nothing is installed). On "Restart to update", or on quit with a verified download waiting, it renames the launcher to `.old`, moves the download into its name and starts a detached helper that relaunches the app about two seconds later; where the folder cannot be written, it offers the release page instead. `check()` and `download()` never reject; it is off unless `PORTABLE_EXECUTABLE_FILE` is an absolute `.exe` path. Unit-tested with fakes in `backend/test/desktop-portable-updater.test.js`; its wiring is in `desktop/main.js` (a protected area) and the details are in `desktop/README.md`.
- **Grand Exchange sale tax** (`backend/src/services/geTax.js`, used by `decorateMethod` in `routes/methods.js`, by the shop-deals screener in `routes/shops.js` and by the Invention machine calculators in `routes/calculators.js`, each conversion's `costs.tax`; the three agree, pinned across a price spread by `backend/test/geTaxAgreement.test.js`): the rule from the RuneScape Wiki's [Grand Exchange](https://runescape.wiki/w/Grand_Exchange) article (Trade tariff) is 2% of each sale, paid by the seller, rounded down per item, with items traded below 50 gp and bonds exempt. `taxPerItem(unitPrice)` and `taxOnSale({unitPrice, quantity, name})` are pure functions with no I/O returning `{exempt, perItem, total, net}`; a null or non-finite price pays no tax and leaves the net null. Every decorated method keeps its before-tax `profitPerIteration`/`profitPerHour` and adds `tax` and `totalAfterTax` on each Grand-Exchange-priced output (an entry with `fixed_cost` gets none), the tax worked on the price the sale actually fetches — the entry's basis price, its instant-sell quote or the guide price where no fresh trade stood (the price basis above) — plus method-level `taxPerIteration`, `profitPerIterationAfterTax` and `profitPerHourAfterTax` (null without a rate or with unknown prices). On the outputs, `tax` is the per-item tax, not the line's total: a line's tax total is `tax × quantity`, mirroring how `price` is per unit and `total = price × quantity`, and `totalAfterTax` is the line's net total — its `total` less its `tax × quantity`. Method-level `taxPerIteration` is the sum of the outputs' `tax × quantity`.
- **The Screener's 100 most traded** (frontend only; `docs/design/direction.md`, section 6.24, holds the decisions): the market overview now shows the whole of the summary's `most_traded` list — the part of Goal 5's overview sentence the API already served and no page read. A fourth panel, **100 most traded**, stands after the movers band and before the filters: the served list (up to the route's cap of 100, ranked on the trailing mean daily volume of the app's own stored history, deliberately not the live feed) as shared ranked rows (`components/RankedList.js`), the whole list flowing in columns inside a bounded scroll frame so it is on screen without pushing the filters and results down the page. A row carries the mean a day as its leading figure and the window's total beside it, both compact, opens the item's page, and its tooltip states both figures in full with the stored window and their kind; a figure the answer does not name is the em dash, never 0. The panel's chip ages the stored data by the summary's `refresh`, the loading state is the ranked rows' shape, and an empty list teaches what it waits for. No API change: `GET /api/market/summary` answers `most_traded` unchanged; pinned by the Screener's component suite and an end-to-end test in `e2e/screener.spec.js`.

## Data sources (current)

The item catalogue no longer comes from the old unstable WeirdGloop dump; it is built
from documented RuneScape Wiki sources
([API guide](https://runescape.wiki/w/RuneScape:Grand_Exchange_Market_Watch/Usage_and_APIs)):

| Field | Source |
|---|---|
| id, name, examine, members, icon, highalch, lowalch, buy limit, value | `https://prices.runescape.wiki/api/v2/rs/mapping` (1 h cache) |
| price | per-item `/latest` price (5 min cache; a non-positive price is absent, never a quote), then `Module:GEPricesByIDs/data.json`; `routes/search.js` falls back to the item's value |
| volume | `/latest` volume, then the last `/last90d` point, then `Module:GEVolumes/data.json` |
| latest price, 90-day history | `https://api.weirdgloop.org/exchange/history/rs/{latest,last90d}` (5 min / 30 min cache) |
| the six wiki market indexes (value, day change, each figure's own age) | the exchange API's index ids (`GE Common Trade Index`, `GE Food Index`, `GE Herb Index`, `GE Log Index`, `GE Metal Index`, `GE Rune Index`): one `/latest` request for all six (a non-positive index price is absent, never a quote — the same rule as the per-item `/latest` price) plus each index's `/last90d` series, cached in `services/marketIndexes.js`, refreshed on the hourly poller tick, served by `GET /api/market/indexes` — a read refreshes only what is due (30-minute series TTL, 5-to-30-minute failure back-off, 5-minute hold after a failed `/latest` and the same hold for a price the feed answered without — a 0-priced index is probed once per interval, never per read, #1238), so one failing series stays marked stale without failing the endpoint; each served index names its own series fetch (`series_fetched_at`), so a backed-off day change carries its age rather than the run's `fetched_at` |
| live instant-buy/sell prices with trade times, 5m/1h averages with per-side volumes | `https://prices.runescape.wiki/api/v2/rs/{latest,5m,1h}` (`services/livePrices.js`, one bulk request per endpoint per refresh, shared by every caller: while the app is in use a read of a live-prices route after the endpoint's interval refreshes it — about a minute for `/latest`, 5 minutes for `/5m` and `/1h` — and `startLiveRefresh()` keeps the idle cadence on an unref'd 15-minute timer started from `startServer()`; the parser keeps the same rule as the catalogue path — a non-positive price is not a price, so a 0 or negative side (instant or block average) parses as the documented null "never seen this side", never as a live quote of 0 gp, while a 0 volume stays the honest "no trades"; `GET /api/prices/live` answers `fetchedAt` and a `stale` flag per endpoint's own interval; consumed by the item detail's `LivePricesPanel`, whose Refresh keeps the current figures on screen until the next snapshot arrives, by `GET /api/market/offer_hint`, ranked across the whole catalogue by the flip finder `GET /api/market/flips`, and read once per request as the **price basis** of every methods and guides figure (`services/priceBasis.js`: inputs at instant-buy, outputs at instant-sell, the guide price as the shown fallback — the Methods engine bullet above) |
| stored market history | hourly `price_history` snapshots written from the merged catalogue (the daily half), plus a change-only hourly capture of the reported-trade feed's /latest prices into `live_price_archive` (schema 013, `services/liveArchive.js`, 400-day retention) on the same poller tick, served by `GET /api/market/archive/:itemId`; read back beyond the wiki's window by `GET /api/market/history/:itemId?days=` (Part A) |
| seasonal event calendar (Double XP, holiday events) | `https://runescape.wiki/w/Double_XP` (its Events table) and each year's holiday event page, the year lists from the Events navbox `https://runescape.wiki/w/Template:Events` (holiday occurrences read 2026-12-21); Halloween and Easter have no dates on their listing pages, so the harvest takes each one's newest year page from `https://runescape.wiki/w/Events` and reads that page's `{{Infobox Event}}` release and end dates (read 2026-12-21): the occurrence dates stored in `backend/src/data/seasonal-events.json`, attributed "Data from the RuneScape Wiki", served by `GET /api/market/seasonal` (current and upcoming windows with wiki links; `?api_item_id=` adds that item's track record from the archive above); `POST /api/market/seasonal/refresh` re-reads those listing pages into `seasonal_occurrences` (schema 025, upsert only, merged under the curated file) |
| wiki Update index and joined Update pages' text (update warnings) | `https://runescape.wiki/api.php` (read 2026-12-20): action=bucket over the wiki's `update` bucket (`page_name`, unix `date`, `type`, `year`, `month`, `day` — Module:Update's index, ~5.1k rows back to 2004) into `wiki_updates` (schema 024), and action=parse (`prop=text`) for each joined Update page's rendered text, cached beside its embedded official news post URLs — both "Data from the RuneScape Wiki", fetched one request at a time under the politeness budget, never on a GET |
| GE catalogue category membership (the curated price tables) | `https://secure.runescape.com/m=itemdb_rs/api/catalogue/` (`category.json` per-letter item counts, `items.json` 12-item pages; read 2026-12-20): only the numeric game id, name and members flag per item — the echoed `type` and prices are ignored (GEDB reports "Miscellaneous" for categories 42-50). The 51 category ids and names ship as the wiki-documented constants in `backend/src/data/geCatalogueCategories.js` because the bare `catalogue.json` list path answers 404; harvested into `ge_category_items` by `services/geCatalogueHarvest.js` (~3.4k one-at-a-time page requests) and served by `GET /api/market/tables(/:slug)` priced live from the item catalogue |
| Rares and dyes (curated price tables) | `https://runescape.wiki/w/Discontinued_items` (the `/Rares` page redirects there), `https://runescape.wiki/w/Dyes` (read 2026-12-20): the tradeable discontinued holiday rares, partyhats, Hallowe'en masks and golden items, and the tradeable standard, Treasure Trails and event dyes, hand-transcribed as static game data into `backend/src/data/rares.json` and `backend/src/data/dyes.json` (JS wrappers `rares.js`/`dyes.js`). Each file is an attributed envelope carrying its source page and URL, access date, licence and the "Data from the RuneScape Wiki" line as data fields beside its `items`; no third-party data file is copied in. Served by `GET /api/market/tables/rares` and `GET /api/market/tables/dyes` priced live from the item catalogue |
| Invention machine constants | `https://runescape.wiki/w/Alchemiser`, `/w/Plank_maker_(machine)`, `/w/Automatic_hide_tanner`, partial potion producer (read 2026-12-19): alchemiser, plank maker, hide tanner, partial potion producer; stored in `backend/src/data/invention-machines.json`, served by `GET /api/calculators/machines`, `GET /api/calculators/machines/:machine` and `GET /api/calculators/alchemiser` |
| Smithing profit calculator | `https://runescape.wiki/w/Module:Smithing_profit_calculator` and `/Data` (read 2026-12-20): per-metal tables; stored in `backend/src/data/smithing-profit.json`, served by `GET /api/calculators/smithing?metal=` |
| Farming yield formulation | `https://runescape.wiki/w/Farming` (read 2026-12-20): the full formulation (StatRandom, ChanceToSave, ExpectedYield) and its three tables — harvest lives, low/high pair bonuses, outfit saves — transcribed in `services/farmingYield.js` and pinned to the page's worked example in `backend/test/farmingYield.test.js`; the per-seed low/high pair from `Module:SkillUtils/SeedData` (read 2026-12-20) in `backend/src/data/farming-seed-yields.json`; served by `GET /api/calculators/farming` over the `infobox_seed` store |
| Invention disassembly calculator | `https://runescape.wiki/w/Module:Disassembly_material_calculator` and `/data` plus `Module:Disassemble/matinfo` (read 2026-12-20): the junk table, expected materials, cost per material, materials per hour and special-material parsing transcribed in `services/disassemblyCost.js`, the per-category chance table in `backend/src/data/disassembly-chances.json`; served by `GET /api/calculators/disassembly` over the `disassembly_items` store |
| Archaeology disassembly money-maker | `https://runescape.wiki/w/Calculator:Archaeology/Disassembly_profit` — `Module:Restoration profit` (read 2026-12-29): the material-crate valuation (crate price less the Padded parts and Protective components a made crate costs, per the crate's component count, better crate winning) and the band rounding transcribed in `services/archaeologyDisassembly.js`, the crate sizes and auxiliary-part quantities in `backend/src/data/archaeology-crate-components.json`; served by `GET /api/calculators/archaeology/disassembly` over the `archaeology_*` and `disassembly_items` stores; recorded pins at calculator revision 37207467 |
| community item nicknames | repository data, not an upstream call: `backend/src/data/item-nicknames.json` (item id + exact catalogue name + canonical nicknames + wiki page address per entry), verified against the live catalogue by `npm run verify:nicknames --prefix backend`; the player's own nicknames are stored locally in the `item_nicknames` table (schema `012_item_nicknames.sql`) and never leave the machine |

All requests carry the descriptive `User-Agent`, are cached, and draw their starts from one
process-wide politeness budget (`upstreamLimiter.js`): at most 5 requests per second per install
across all four upstream clients together, and a 429/`Retry-After` in any client delays every
client. The mapping and the two wiki bulk modules are fetched one after another, never in
parallel. `services/itemData.js` does the parsing and merging (`mergeItemData`), and
`backend/test/itemData.test.js` pins the precedence above, including that live per-item data
wins over the bulk modules. An unreadable upstream answer anywhere in that refresh — a
mapping body that parses to zero items, or a bulk-module 200 whose body has no readable
`parse` object or whose `wikitext` is absent or not a string — rejects into `getItemMapping()`'s failure
path (serve the stale catalogue with its real prices, negative-cache five minutes) instead of
being read as empty data and cached as a successful refresh. Each reported-trade endpoint
(`/latest`, `/5m`, `/1h`) refreshes at most once per its own interval (about a minute for
`/latest`, 5 minutes for the two block averages while the app is in use; 15 minutes idle),
one bulk request shared by concurrent callers and the scheduled
tick alike, and a failed refresh keeps serving the previous snapshot with its own `fetchedAt`. `getItemMapping()` keeps its old
returned shape, so routes, harvests and the market poller are unchanged. Two honesty rules
hold on the price path: an item no source prices — no `/latest` entry, no catalogue price, no
value — answers `price: null` with `source: 'unknown'` from `GET /api/prices`, never a
fabricated 0 labelled as a dump price; and a cold-catalogue outage answers 502 for every
request inside the 5-minute negative-cache window ("Item data unavailable (upstream failed
recently)"), not a bare 500. `GET /api/prices` answers every figure with its age beside it
(the vision: no price is shown without its kind and age): the per-item `timestamp` is the ISO
instant the `/latest` block recorded for the item — the feed's own instant whenever the block
spoke for the item, whatever ended up pricing it (read from the cache through
`getLatestTimestamps` after the prices resolve, so an id fetched for the request carries its
timestamp too), and null when the block carried none or never spoke for the id; the top-level
`fetchedAt` is the catalogue's last fetch, the age of the guide prices a `dump` fallback used,
null before the first successful fetch of this process. The two views the endpoint prices —
the Saved page and the collection detail page — age each priced figure with them
(`frontend/src/priceAge.js`): the feed instant for a feed-priced figure, the catalogue fetch
for a catalogue-priced one (an instant that describes the figure, never one that describes
something else), the stalest shown instant for each page's total, through the shared
`DataStatus` chip with the shared em dash when no instant is known. Other `/api/prices`
consumers can adopt the fields when they need them.

## Where an item comes from (`GET /api/items/:itemId/sources`)

The item page's "Where it comes from" panel (`frontend/src/components/ItemSourcesPanel.js`)
answers from the app's own harvested data, never a fresh upstream crawl: the shops that sell
the item come from `shop_lines` (the wiki `storeline` bucket harvest, stamped by
`shops_last_harvest` in `harvest_meta`), cheapest first, at most 25, with each shop's wiki page
address and its stock (`null` when infinite); the methods that make it come from
`methods.outputs` over the visible rows (`source = 'custom' OR is_seed_visible = 1`), with the
output's quantity and an "is yours" flag for custom methods. One cached catalogue read
(`getItemMapping()`) resolves the item — an unknown id is a 404 and a failing catalogue maps to
502/504 — and the route seeds the shipped methods (`ensureSeeded()`, local file) first. It
starts no harvest; drops are harvested into the local drop store
(`services/dropHarvest.js`) but no route serves them yet.

The panel is a shared `Section` (`frontend/src/components/Section.js`: a card in Cards, a
panel in Panels, a flat sheet in Ledger) with
a header row per group — its label and the label of the figure column ("store price (wiki)",
"per iteration") — and one line of rows: the shop's name as a wiki link with its stock beside
it, or the method's name as a deep link to its detail with a "your method" badge. Each group
lists eight rows; the rest fold behind a "Show n more" control (the small shared button), so a
long list neither pushes the calculator below away nor adds dozens of tab stops. Stock sold in
another currency is priced in that currency, never in gp. Loading is a skeleton in the shape of
the answer, the empty state the shared `EmptyState` that links to the Shops and Methods pages,
and the error state is the shared `ErrorState` with its Retry. Each layout arranges it in
`frontend/src/styles/layouts/<layout>/item-sources.css` (Cards is the base): Ledger keeps
every row on one line at table density, and Panels marks each group with a leading rule and
sets the groups side by side when the card is wide enough.

## Equipment bonuses (`GET /api/items/:itemId/bonuses`)

`GET /api/items/:itemId/bonuses` serves the equipment bonuses the wiki states for one item,
read from the `equipment_bonuses` store by `api_item_id` and never from upstream: one cached
catalogue read (`getItemMapping()`) resolves the item, an unknown or non-numeric id answers
404, and the route starts no harvest (reads stay read-only). The answer carries
`item_id`, `name`, `kind`, `harvested_at` and `bonuses`. `kind` is `"wiki-stated"`: the
numbers are the wiki's own, not computed. `bonuses` holds the stored rows verbatim in id
order (a page's charged or degraded versions each keep their own row), and `harvested_at`
repeats the harvest's timestamp from `harvest_meta.bonuses_last_harvest`.
`weapon_attack_speed` and `raw_json` are served as stored (the bucket's TEXT and JSON
string), so nothing is parsed on the way out and a malformed wiki value cannot fail the read.
An item with no stored rows answers `bonuses: []` under the same `kind`
label - a clean empty, never fabricated zeros or defaults - with a null stamp when no harvest
has run. `backend/test/itemSources.bonuses.test.js` pins the shape.

## Local API guard

The backend is single-user and loopback-only, so `backend/src/index.js` checks every request
before a route runs: the `Host` header must be `127.0.0.1` or `localhost` (any port), and a
non-GET/HEAD/OPTIONS request that carries an `Origin` must come from the request's own origin
or an entry of the CORS allow-list (`RS_CALC_ALLOWED_ORIGIN` adds entries). Requests without
`Origin` (tests, command-line tools) pass. Reads are read-only: `GET /api/search/:itemId`
changes nothing, and the item view is recorded by `POST /api/frequent_items/:itemId/view`,
which `getItemDetail` in `frontend/src/api.js` calls after the detail request succeeds.
Every id-bearing route parses its path id through the shared `parseIdParam`
(`middleware/queryParams.js`, digits only), so a malformed id (`1abc`, `0x10`, `1.5`,
`-1`, an empty segment) answers the route's own not-found 404 and never acts on the
number a bare `parseInt` would truncate it to (`backend/test/routeIdGuard.test.js`
pins one malformed id per route family).

## Update routes answer 400 `No fields to update` on an empty update

Every route that updates a stored row answers
`400 { error: { message: 'No fields to update', status: 400 } }` when its request body
carries none of the fields it writes: `PUT /api/methods/:id`, `PUT /api/guides/:id`,
`PATCH /api/watchlist/:id`, `PUT /api/trades/:id`, `PUT /api/saved_items/:id`,
`PUT /api/collections/:id` and `PUT /api/collections/:id/items/:itemId`. The 400 is
decided from the same field list the route's write loop builds its `UPDATE` from, so
the guard and the loop cannot drift apart; a body with a recognised-but-invalid value
still answers 422 through the shared validation shape. Methods' message additionally
names its accepted fields (`No fields to update — send at least one of: name, skill,
category, …`) and answers before reading the item catalogue, so a no-op PUT pays no
catalogue read (`backend/test/methods.test.js` pins both).

## Verification summary (all executed 2026-10-06)
Backend tests (Jest + Supertest) pass; `npm run verify:seeds` clean; live browser E2E of every page
(methods ranking + share round-trip, guides live wiki sync 60/60, screener/alch math,
my-methods CRUD); packaged portable exe launched: health + SPA + methods API verified,
DB in %APPDATA%; 3-pass screenshot critique + independent visual judge (all pages ≥7/10);
frontend build clean (99.7 kB gzip JS).

Testing today: Jest + Supertest for the backend (`npm test --prefix backend`), Vitest +
Testing Library for the frontend (`npm test --prefix frontend`), ESLint (`npm run lint`, which
fails on any warning, with `react-hooks/set-state-in-effect` on for the frontend), and
Playwright end-to-end flows (`npm run test:e2e`) that drive the real Vite UI against the real
Express backend with upstream traffic mocked from fixtures in `e2e/fixtures/` and a throwaway
`RS_CALC_DATA_DIR` (never `%APPDATA%`). The backend's webServer command builds `frontend/dist`
once per run before starting the server (`node e2e/build-frontend.js && node e2e/server.js`:
its web servers start before global setup, and the backend mounts the folder only at its
startup; `VITE_API_URL` is cleared, so the bundle keeps the relative API base) — the build
lives in the webServer's start so every entry path (the npm script, a bare `npx playwright
test`, CI) tests the bundle of the source it runs rather than one an earlier run left behind
(#1257), and
`e2e/built-bundle-interop.spec.js` browses that built bundle served by the backend itself — the
packaged app's own shape — because the dev server cannot see a bundle-side regression of the
shared UMD interop (#951): there, one wiki link must render on the market screener and a pasted
share link must decode and import into My Methods. The backend Jest run is offline by construction:
`backend/jest.config.js` runs an offline guard (`backend/test/offlineGuard.setup.js`) before
every suite, and any real outbound connection that is not loopback fails the suite with an
offline-guard error — suites answer upstream from their own axios or whole-service stubs, so
a forgotten stub cannot leak to the network (loopback stays open for supertest). A source-scan
guard (`backend/test/allowListGuard.test.js`) also fails the suite when any file under
`backend/src` membership-tests a plain-object allow-list with `in` (which accepts
`Object.prototype` names such as `constructor`); own-property tests (`Object.hasOwn`) and an
array's `includes` are the accepted shapes. The backend's one string ordering for every
machine-read sort — response orders, tie-breaks, the page fingerprint — is
`services/compareCodeUnits.js` (UTF-16 code-unit order), because `String.prototype.localeCompare`
answers by the machine's locale and ICU build; a second source-scan guard
(`backend/test/compareCodeUnitsGuard.test.js`, sharing `backend/test/sourceScan.js` with the
allow-list guard) fails the suite on any `localeCompare` the code under `backend/src` reads —
the bare dot call, a rename through `.call`, a bare binding such as
`String.prototype.localeCompare`, or a bracket-access key (`a['localeCompare'](b)`), while a
mention in a comment or string text passes. Its allow-list has been empty since #1002
converted the last two `seasonalPatterns.js` sorts to the named comparator; an entry returns
only while an open pull request owns a new site's conversion, and fails the suite once its
call site is gone.
The whole-service WeirdGloop mock (`backend/test/weirdgloopMock.js`) derives
`getItemIndexCached` from the current `getItemMapping` stub with production's own index
builder, so stubbing the catalogue alone cannot leave an index naming the fixture's items.
The news-warnings suites carry a permanent clock-advanced guard (#972):
`backend/test/newsWarningsClock.test.js` re-runs `newsWarnings.test.js` in the same Jest
pass under a `Date` shifted ~8.5 years past the 90-day warnings window, and
`e2e/news-warnings-clock.spec.js` drives the shared scenario (`e2e/newsWarningsScenario.js`)
against its own spawned `e2e/server-clock.js` backend under the same shift — so a
window-relevant fixture re-pinned to a literal calendar date fails the day the pin lands,
not months later. The shift has one definition, `backend/test/clockShift.js` (`OFFSET_MS`
and the `ShiftedDate` drop-in), required by both harnesses so they cannot drift apart; the
bare no-argument `Date()` reads the shifted clock like `Date.now()`, while argument-taking
forms keep the real Date's behaviour and `new Date(value)` / `Date.parse` stay unshifted
(#1029).

Goal 3's done-check runs inside that suite, offline: `e2e/link-check.spec.js` walks every view
the fixtures can open, checks every rendered `runescape.wiki` anchor against the canonical
`pageUrl` address and the recorded titles (the item mapping plus `e2e/fixtures/wiki-titles.json`),
and proves that clicking one opens a new page of the browser context instead of navigating the
app. The rules are pure functions in `e2e/link-check.js`, pinned by
`backend/test/linkCheck.test.js`. A live check of the recorded titles is a one-off an agent may
run by hand, never in CI.

## Releases (Goal 10, part 1)

The pipeline as far as this part builds it. The release workflow and the updater wiring are
protected-area pull requests for the owner.

- **Version.** `package.json` is `2.0.0-beta.3`: the beta line. The backend and frontend
  packages keep `2.0.0`; the updaters read the running version through `app.getVersion()`
  in `desktop/main.js` (line 227 for the installed updater, line 248 for the portable
  updater), which returns the root `package.json`'s `version` in the packaged app.
- **Build.** `npm run build:desktop` is `scripts/build-desktop.js`: five steps, each started
  only when the one before it succeeded, so the first failure ends the build with that step's
  exit code — `build:frontend`, `build:backend`, `rebuild:native`,
  `electron-builder --win --publish <policy>` and `smoke:packaged`. The policy comes from the
  environment: `always` when `CI_COMMIT_TAG` is set (the release workflow runs on a tag) or
  `RS_CALC_PUBLISH` is `always`, and `never` otherwise. It is always stated, because with
  `build.publish` naming the GitHub provider an unflagged electron-builder 26 uploads whenever
  it finds a release tag or runs on a CI machine (there as a draft release). The rest of the
  environment (`EP_DRAFT`, the tokens) passes through to electron-builder untouched.
  `npm run build:desktop -- --dry-run` prints the policy and the five commands.
  `rebuild:native` and `smoke:packaged` are described under *The packaged app* below. Output
  in `dist-desktop/`:
  - `RuneScape-Money-Calc-Setup-2.0.0-beta.3.exe` (NSIS, one click, per user)
    with its `.blockmap`, and `RuneScape-Money-Calc-2.0.0-beta.3.exe` (portable);
  - `latest.yml`, the update feed, written because `publish` is configured;
  - `win-unpacked/`, the unpacked app both are made from. In it
    `ATTRIBUTION.md` sits beside the executable, and `resources/app-update.yml`
    tells `electron-updater` where the feed is.
- **Publishing** is the same build with the policy `always`: the release workflow (a
  protected-area pull request) sets `CI_COMMIT_TAG` and `EP_DRAFT` and provides the token, so
  electron-builder uploads the installers and `latest.yml` to a draft GitHub release for the
  tag. A build on a developer's machine, or a CI run without a tag, gets `never` and uploads
  nothing. electron-builder takes the release body from `release-notes.md` at the repository
  root (or `build.releaseInfo.releaseNotesFile`).
- **Release notes.** `node scripts/release-notes.js --since <previous-release-tag>` prints
  them from the first-parent history of `origin/master`. Each merged pull request is one
  commit there: a squash (`title (#number)`) or a merge commit (`Merge pull request #N from
  …`, title in its body). A direct push is neither and is left out. One bullet per pull
  request, grouped by Conventional Commit type into Features, Fixes, Tests, Docs and
  Chores: the factory's `bug(...)` titles join Fixes, `perf`, `lint`, `tech_debt` and
  `merge` join Chores, and an Other group holds a title that carries no type, rather than
  a guess. A landing pull request (`chore(land): merge pull request #N onto master —
  <landed title>`) is grouped by the landed title's type instead of its own `chore`, so
  the landed work files under its own heading; when the landed title is itself chore, is
  prose, or the shape does not match exactly (more than one landed pull request), the
  landing keeps its own chore grouping. No token is needed;
  the clone must be full and fetched (`actions/checkout` with `fetch-depth: 0`). Without
  `--since` every merged pull request is listed, which is what a first release needs.
- **Attribution and disclaimer.** `ATTRIBUTION.md` at the root ships beside the executable
  (`build.extraFiles`). It repeats the README's "Attribution & disclaimer" wording and adds
  one line that builds are unsigned; `backend/test/release-config.test.js` fails on anything
  else, because the wording is the owner's decision.
- **Unsigned builds.** There is no certificate yet, so SmartScreen warns on first launch
  ("More info", then "Run anyway"). The README's Releases section says the same.
- **Updater.** `electron-updater` (`^6.8.12`, the line its maintainers publish for
  electron-builder 26) is a runtime dependency, so it ships inside the app.
  `desktop/updater.js`, the updater module described under *Auto-update* above, wraps it;
  `startUpdater()` in `desktop/main.js` (line 207) wires it — it runs at launch (line 267)
  and creates exactly one of the two updaters per build: the portable self-updater
  (`desktop/portable-updater.js`) when `PORTABLE_EXECUTABLE_FILE` is an absolute `.exe`
  path, otherwise the installed updater (`desktop/updater.js`) around `electron-updater`.

## The packaged app: the native module, the missing folder and the smoke test

**The native module.** `desktop/main.js` requires the backend in-process, so the database
driver, `better-sqlite3`, is loaded by Electron's Node — which reports a `NODE_MODULE_VERSION`
of its own (149 on Electron 44.5.1) where Node 24 reports 137. A native module compiled against
plain Node's ABI therefore fails to load inside the packaged app. Measured on 2026-12-18: the
installed Electron 44.5.1 loads the freshly installed plain-Node `better-sqlite3@13.0.3` and
answers `SELECT 1`, with no module version error. The package ships a Node-API binary in its
npm tarball (`prebuilds/<platform>-<arch>.node`, `NAPI_VERSION=10` in `binding.gyp`), and
Node-API is ABI-stable. Its `binding.gyp` builds nothing while that prebuild exists, so a
forced `@electron/rebuild` pass changes no binary (verified: the file's SHA-256 is the same
before and after, and no `build/Release/*.node` appears). `scripts/rebuild-native.js` therefore
checks before it rebuilds: it starts the installed Electron on
`scripts/better-sqlite3-electron-probe.js` (require the module, `SELECT 1`; with a scratch
Chromium profile, so the build writes nothing into `%APPDATA%`). When that passes
there is nothing to do; when it fails — a dependency bump that brings a binary compiled for
plain Node is the case to imagine — it runs `@electron/rebuild` with `{ buildPath: backend,
electronVersion, onlyModules: ['better-sqlite3'], force: true }` (its Node API, or the
equivalent command line when the library cannot be loaded) and runs the probe again. A module
that still does not load fails the build before anything is packaged. `--force` rebuilds first
regardless.

**What actually stopped the packaged app.** It was not the ABI. The first packaged smoke test
found the app exiting with code 1 before `/api/health` answered, and starting the packaged
backend on its own named the cause: `backend/src/middleware/validate.js` requires
`shared/wikiUrl` (since #98), and `build.files` never listed `shared/`, so the shell's `require`
of the backend failed with `Cannot find module '../../../shared/wikiUrl'`. Every desktop build
from master since #98 produced an app that could not start. `build.files` now packages
`shared/**`, and `backend/test/packaged-requires.test.js` walks the JavaScript that runs inside
the packaged app (`backend/src`, `desktop`) and checks every `require` against the patterns of
`build.files` without building; it failed before the fix and passes after it.

**The smoke test.** `scripts/smoke-packaged.js` (after electron-builder) starts the portable
exe with `RS_CALC_DATA_DIR` at a new folder under the system temp folder, `RS_CALC_PORT` at a
probed-free port and `--user-data-dir` at a second new folder (the Chromium profile), so
neither `%APPDATA%\runescape-calc\data` nor the app's own profile is opened. The profile of
its own also gives this copy a single-instance lock of its own, so it runs beside the user's
copy (two copies started this way answer at once). It polls `/api/health` until 200 (90
seconds) and fails at once if the app exits first. It then ends the process that owns the port
— the app — so the portable unpacker, which waits on the app and deletes what it unpacked,
cleans up and exits by itself; only an unpacker still running after that is killed as a tree
(`taskkill /T /F`). Both scratch folders are removed. A graphical app prints nothing and the
shell reports a failed backend only in a dialog, so a failure report ends with a diagnosis:
`scripts/packaged-backend-probe.js` starts the packaged backend once more under the installed
Electron, straight from the built archive, and prints what it says.

`build:backend` installs the backend's production dependencies only, so the backend tests need
`npm ci --prefix backend` again afterwards.

The pure parts of the scripts — argument parsing, the rebuild options and command, the poll
loop against a local fake HTTP server, the port-owner lookup, the stop sequence and the
diagnosis call — are covered in the backend Jest run (`backend/test/rebuild-native.test.js`,
`backend/test/smoke-packaged.test.js`); the wiring of `build:desktop`, the packaging
configuration and the shipped `require`s by `backend/test/release-config.test.js` and
`backend/test/packaged-requires.test.js`.

See README.md for usage/build instructions.

---

# PART B — v1 ANALYSIS (pre-rebuild reference)

## 1. What this app is (executive summary)

A **RuneScape 3 Grand Exchange cost-calculator** web app: search RS3 items, see live guide
prices, save items into groups, track frequently searched items, and build "collections"
(item lists with quantities) whose total cost is calculated client-side.

- **Stack**: React 18 (Create React App 5.0.1) + Express 4 + sql.js (SQLite compiled to WASM)
- **Data source**: community **WeirdGloop** APIs (RS3 only — no OSRS support)
- **Users/auth**: none; single-user local app
- **Provenance**: built autonomously by an AI agent (Claude Opus 4.5) in one overnight run,
  2026-01-08 → 2026-01-09, 20 commits on `master`, ending in a "36 features passing" note.
- **Current health**: works. All ~40 live endpoint scenarios passed with zero 500s, data
  persists across restarts, frontend production build compiles clean. But it has one critical
  data-loss risk (see §7) and zero automated tests.

### Known doc-vs-reality drift (README is wrong in places)

| README says | Reality |
|---|---|
| Backend uses better-sqlite3 | Uses **sql.js ^1.8.0** (`backend/package.json`) |
| API on http://localhost:3001 | Default port is **3003** (`backend/src/index.js:15`); frontend pages hardcode `http://localhost:3003` |
| `npm test` runs jest | `npm test` **exits 1 — zero test files exist** |
| Data from "the RuneScape Grand Exchange API" | Actually WeirdGloop community APIs (`backend/src/routes/search.js:7-12`); a mid-build migration OSRS→RS3 happened (commits `28f5914`, `c615122`) |

---

## 2. Repository layout & provenance

```
Runescape-Calc/
├── backend/                     # Express API
│   ├── src/index.js             # Server entry (port 3003, CORS, error MW)      [58 lines]
│   ├── src/models/database.js   # sql.js init, schema, saveDatabase()          [150 lines]
│   ├── src/routes/search.js     # Search + item detail (WeirdGloop proxy)      [261 lines]
│   ├── src/routes/savedItems.js # Saved items CRUD                             [170 lines]
│   ├── src/routes/frequentItems.js # Frequent items CRUD                       [127 lines]
│   ├── src/routes/collections.js   # Collections + items CRUD + reorder        [418 lines]
│   ├── src/middleware/          # EMPTY directory (dead)
│   └── data/runescape_calc.db   # The SQLite DB file (32 KB, real data exists)
├── frontend/                    # CRA React app
│   ├── src/App.js               # Routes                                        [32 lines]
│   ├── src/api.js               # DEAD — axios instance, zero importers         [13 lines]
│   ├── src/context/ThemeContext.js # Light/dark theme, localStorage persist     [36 lines]
│   ├── src/components/Dashboard.js # Sidebar shell + theme toggle               [57 lines]
│   ├── src/pages/Search.js           # Search + item detail + save             [230 lines]
│   ├── src/pages/SavedItems.js       # Groups, filter, export, rename, delete  [231 lines]
│   ├── src/pages/FrequentItems.js    # Pin/unpin, clear                        [150 lines]
│   ├── src/pages/Collections.js      # Collection CRUD                         [199 lines]
│   ├── src/pages/CollectionDetail.js # Items, qty, reorder, notes, export      [509 lines]
│   └── src/styles/*.css         # Per-page CSS + theme variables in index.css
├── test-api.js, test-search.js  # STALE: probe the OSRS wiki API the app no longer uses; assert nothing
├── performance_data.json        # NOT game data — AI build-harness telemetry (76 sessions). Ignored by app.
├── prompts/                     # The AI harness prompts that built the app (historical)
├── CLAUDE.md                    # Persona prompt for a read-only assistant variant (not dev docs)
├── app_spec.txt                 # The original 30-40 feature spec
├── claude-progress.txt          # Dev journal of the AI build
├── features.db / assistant.db / chat_features.db  # AI-harness feature trackers (not app data)
├── logs/tool_calls.log          # AI-harness log
├── init.sh                      # Setup script (exists, works)
└── .playwright-mcp/             # 103 screenshots + 2 JSON exports from past browser test runs
```

**Git state**: `master`, 20 commits, last 2026-01-09. **Working tree is DIRTY** — modified:
`backend/package.json`, `backend/src/models/database.js`, all 3 route files,
`frontend/src/pages/Collections.js`, `FrequentItems.js`, plus untracked root scripts.
⚠️ Commit/tag a known-good baseline before any refactor work begins.

---

## 3. Backend architecture

### 3.1 Server (`backend/src/index.js`)
- Port: `process.env.PORT || 3003` (index.js:15)
- `cors()` wide open, all origins (index.js:18); binds 0.0.0.0
- `express.json()`; route mounting: `/api/search` (22), `/api/saved_items` (23),
  `/api/frequent_items` (24), `/api/collections` (25)
- `GET /api/health` (28-30)
- Error middleware returns `err.message` to clients (index.js:33-41) — **leaks internals**
- Startup: `await initializeDatabase()` before `app.listen`; DB init failure → exit(1)

### 3.2 Database (`backend/src/models/database.js`)
- **sql.js** = SQLite in WASM, fully in-memory. File: `backend/data/runescape_calc.db`
- `getDatabase()` loads file once per process (19-38); external file changes never seen
- **`saveDatabase()` (40-46): `db.export()` → `fs.writeFileSync` of the ENTIRE DB on every
  mutating request.** Non-atomic (no temp+rename). Called from 14 sites across all routes.
- No SIGINT/SIGTERM handlers, no lockfile → multi-process = last-writer-wins whole-DB overwrite
- DB file lives inside an **OneDrive-synced folder** → sync locks can cause EPERM/corruption

**Schema** (all `CREATE TABLE IF NOT EXISTS`, database.js:51-100):

| Table | Columns |
|---|---|
| `saved_items` | id PK, item_name, api_item_id, quantity (default 1), group_name NULL, created_at, updated_at |
| `frequent_items` | id PK, item_name, api_item_id, last_searched, is_pinned (0/1), search_count, created_at |
| `collections` | id PK, collection_name, notes, created_at, updated_at |
| `collection_items` | id PK, collection_id FK, item_name, api_item_id, quantity, sort_order, created_at, updated_at |

- FK `ON DELETE CASCADE` declared but **SQLite FK enforcement is OFF** (no `PRAGMA foreign_keys=ON`) —
  manual child deletes in code do the real work (collections.js:193-194)
- Indexes: `idx_collection_items_collection_id`, `idx_frequent_items_last_searched`

### 3.3 External APIs (`backend/src/routes/search.js`)

| Purpose | URL | Cache | Notes |
|---|---|---|---|
| Item dump (all RS3 items) | `https://chisel.weirdgloop.org/gazproj/gazbot/rs_dump.json` | 1 h in-memory | Fields used: id, name, examine, members, icon, highalch, lowalch, limit, value, price, volume |
| Latest price | `https://api.weirdgloop.org/exchange/history/rs/latest?id=X` | **none** | Silent fallback to dump price on failure |
| 90-day history | `https://api.weirdgloop.org/exchange/history/rs/last90d?id=X` | **none** | Trimmed to last 30 points; silent empty catch |
| Icons | `https://runescape.wiki/w/Special:FilePath/<Item_Name>.png` | n/a | Synthesized from item name — source of the broken images in the UI |

- `User-Agent: RS-Calc/1.0 (contact@example.com)` — **placeholder contact**; WeirdGloop etiquette
  wants a real contact; risk of being blocked
- No rate limiting, no retry/backoff, no negative caching (upstream outage → every search hangs 30 s)

### 3.4 Endpoint inventory (all verified live 2026-10-06)

**Search**
- `GET /api/search?query=` — read-only: exact nickname matches first, then nickname prefixes,
  then case-insensitive substring matches on the catalogue item name, **capped at 50 results**
  (search.js:114); empty query → 400. It writes nothing. (The v1 route upserted `frequent_items`
  for `items[0]` ONLY — the first substring match in dump order, NOT the item the user clicked —
  and wrote the whole DB to disk on every search with results; a GET that wrote. The rebuild
  removed that write: the item view is recorded by `POST /api/frequent_items/:itemId/view` —
  see "Local API guard", Part A.)
- `GET /api/search/all?query=` — global search behind Ctrl+K: `{query, items, methods, guides}`,
  at most 8 of each, case-insensitive substring on the name. Items come from the cached
  catalogue, methods from the same rows `GET /api/methods` lists (visible seeds, custom and
  wiki-sourced; local seeding only), guides from the `guides` table. Empty query → 400. It
  never starts a wiki harvest or a guide sync. Declared before `/:itemId`.
- `GET /api/search/:itemId` — strict id match; 404 on absent/non-numeric. Adds live `/latest`
  price (fallback dump) + 30-point history. 2 upstream calls per request, uncached.

**Saved items** — `GET /` (group_name NULLS LAST, created_at DESC), `GET /groups`,
`POST /` (201; requires item_name+api_item_id; **no duplicate guard, no quantity type check**),
`PUT /:id` (quantity and/or group_name), `DELETE /:id`.

**Frequent items** — `GET /` (is_pinned DESC, last_searched DESC), `PUT /:id/pin` (toggle),
`DELETE /:id`, `DELETE /` (clears **unpinned** only).

**Collections** — `GET /` (N+1: one COUNT per collection, collections.js:16-26), `GET /:id`
(items by sort_order), `POST /`, `PUT /:id` (rename/notes; **`.trim()` throws 500 on non-string**,
collections.js:137), `DELETE /:id` (manual child delete), `POST /:id/items` (sort_order = MAX+1),
`PUT /:id/items/:itemId`, `DELETE /:id/items/:itemId`, `PUT /:id/reorder` (loop of UPDATEs;
**throws mid-loop on malformed elements**, collections.js:398-408).

**Backend computes NO price totals** — all money math is client-side.

---

## 4. Frontend architecture

### 4.1 Routing & shell
- `/` → redirect `/search`; `/search`, `/saved`, `/frequent`, `/collections`,
  `/collections/:id`, `*` → not-found (App.js:19-25), all inside `Dashboard` shell
- Dashboard: fixed 240 px sidebar (NavLink + theme toggle), `margin-left: 240px` content.
  At 768 px/480 px sidebar shrinks to a 60/50 px icon rail with **hidden text labels and no
  aria-labels** (Dashboard.css:128-179)

### 4.2 Data layer (fragile)
- `api.js` is **dead code** — zero importers. Each of the 5 pages copy-pastes
  `const API_BASE = process.env.REACT_APP_API_URL || 'http://localhost:3003'` and calls raw
  axios (no timeout). CRA `"proxy": "http://localhost:3001"` in package.json:37 is dead config
  pointing at the wrong port.
- Local `useState` per page; fetch-on-mount `useEffect`; update-after-await (not optimistic)
- Error handling: `console.error` + generic message; **sticky errors** — mutation failures set
  `error` that no success path clears (e.g. CollectionDetail.js:133-136)

### 4.3 Cost calculation (client-side only)
- Search: `total = (current.price || 0) × quantity`, `toLocaleString` formatting (Search.js:68-78).
  Price source = dump guide price.
- CollectionDetail: per-item `GET /api/search/:id` fan-out — **one HTTP request per item,
  re-firing after EVERY mutation** (add/qty/reorder all create new `items` array identity →
  effect refires, CollectionDetail.js:63-77, 92-96). Grand total = Σ price×qty (252-255).
- **Price divergence**: Search shows dump price; CollectionDetail shows live `/latest` price —
  the same item can display two different numbers.
- Failed price fetch and genuine 0 price are indistinguishable (`---`, contributes 0 to totals)
- Trend is hardcoded `'neutral'` by the backend (search.js:113) — the UI's ↑/↓ arrows can never fire

### 4.4 Features per page
- **Search**: submit-to-search (no debouncing/autocomplete), results list w/ icons+price, item
  detail panel (price, high/low alch, buy limit, members), quantity input (can't be cleared —
  NaN/<1 silently rejected, Search.js:54-59), save item
- **SavedItems**: group filter, inline group rename w/ datalist, inline delete confirm,
  export-to-JSON (Blob download)
- **FrequentItems**: pin/unpin, delete, clear-unpinned
- **Collections**: create/delete w/ confirm, item count + notes preview
- **CollectionDetail**: notes edit, embedded item search + add, click-Qty-span to edit quantity,
  remove item, up/down reorder (PUTs full order), export collection JSON
- **Theme**: `localStorage('runescape-calc-theme')`, default dark, `data-theme` attribute on
  `<html>`, CSS custom properties (index.css:2-40). Set in effect after first paint → brief
  FOUC for dark users; `prefers-color-scheme` never consulted. Vestigial `app ${theme}` class.

### 4.5 Accessibility gaps
Clickable `<li>` result rows and Qty spans have no role/tabIndex/keyboard handlers
(Search.js:137-141; CollectionDetail.js:362-367, 454-463); mobile nav emoji-only links have
empty accessible names.

---

## 5. Live test results (2026-10-06, full E2E run)

| Area | Result |
|---|---|
| `npm install` backend / frontend | ✅ both clean, no native build failures (npm audit: 47 / 105 vulns, mostly transitive) |
| Backend boot | ✅ on **3003** (README's 3001 is wrong unless `PORT=3001` set) |
| Search: normal, nonsense, special chars, common word | ✅ all 200; `rune` hits the 50-cap exactly |
| Search: missing/whitespace query | ✅ 400 |
| Item detail (valid/absent/non-numeric id) | ✅ 200 / 404 / 404, live price + history |
| Saved items full CRUD + validation + groups | ✅ correct statuses throughout |
| Frequent items: tracking, pin toggle, delete, clear-unpinned | ✅ (tracking confirmed: only first result counted) |
| Collections: full CRUD incl. items, reorder, malformed ids | ✅ correct statuses throughout |
| **Data persistence across kill+restart** | ✅ PASS — marker row, group, and frequent rows survived; mechanism = saveDatabase() after every write |
| `node test-api.js` / `test-search.js` | "Pass" but **assert nothing**; they probe the OSRS wiki API the app doesn't use — stale |
| `npm test` (backend) | ❌ **exits 1 — zero test files** |
| Frontend `CI=true npm run build` | ✅ compiles clean (74 kB JS gzip) |
| Frontend `npm start` dev server | ❌ **machine-specific failure**: this PC's Tailscale link-local adapter → react-scripts 5.0.1 allowedHosts validation bug. Production build unaffected. Workarounds: disable Tailscale adapter or `DANGEROUSLY_DISABLE_HOST_CHECK=true` |
| **Total** | **~40 scenarios, zero 500s, zero wrong status codes** (note: 500 paths ARE reachable via `reorder {item_orders:[null]}` and non-string collection_name — verified by the review agent) |

**Verdict: the app works as intended.** The risks are structural (data-loss window, validation,
rate limits), not functional breakage.

---

## 6. UI audit (v1 screenshots)

**Rating: 5.5/10** — clean, competent, generic admin-dashboard look; nothing says "RuneScape".

- Dark theme = designed navy palette; light theme = correct conversion but same accent blue
- **Worst defect: broken item images** across Frequent grid and item detail (name-derived wiki
  FilePath URLs fail); when they load, sprites are blurry (no `image-rendering: pixelated`)
- No tablet strategy: sidebar keeps ~230 px at 768 px (~30% of viewport)
- Emoji nav icons; bare text empty states; inline delete confirm with no danger styling;
  no loading skeletons; grand total not visually emphasized
- Default quantity shown as 1000 in old screenshots (now defaults 1 in code)

Top UI fixes (ranked): 1) fix item images + pixelated rendering, 2) responsive sidebar,
3) real icon set, 4) proper delete modal, 5) designed empty states + first-run dashboard,
6) elevate the grand total, 7) de-clutter rows, 8) tune light palette, 9) loading/toast states,
10) RuneScape visual identity (gold/osrs-yellow accents).

---

## 7. Issues ranked by severity (pre-refactor review)

### Critical
1. **Data-loss: whole-file non-atomic persistence in OneDrive** — `db.export()` +
   `writeFileSync` of the entire DB on every write (database.js:40-46). Crash mid-write
   truncates the file → sql.js refuses to load → app won't boot until file deleted (all data
   gone). OneDrive sync locks → EPERM 500s. Also blocks the event loop per write.
   **Fix: migrate to better-sqlite3 (real file DB, transactions, WAL).**

### Important
2. **No input validation** — `quantity: "abc"`, `-5`, `2.7` all accepted and persisted
   (verified live). Fatal for a calculator. Fix: validate integer ≥ 1, cap lengths, 422.
3. **Open CORS + 0.0.0.0 bind, no auth** — any LAN device or visited website can
   read/delete all data. Fix: `cors({origin:'http://localhost:3000'})`, bind 127.0.0.1.
4. **Uncached upstream calls + frontend refetch-all** — 2 WeirdGloop calls per item detail,
   re-fanned for every collection item after every edit → 429 rate-limit risk. Fix: server-side
   TTL price cache; fetch only changed items.
5. **Error middleware leaks internals** (verified: destructuring error string returned to
   client); upstream network errors → 500 instead of 502.
6. **Reorder loop partial-write** — mid-loop throw leaves in-memory DB mutated; next successful
   save bakes partial reorder to disk. Fix: validate first + wrap in transaction.
7. **Zero tests + dirty git tree** — no safety net for the refactor. Fix: supertest route
   tests on a scratch DB; commit/tag baseline first.

### Minor
8. Doc drift (README port/db driver); dead `api.js`; dead CRA proxy; N+1 collection counts;
   frequent-items tracks first match not clicked item; quantity input can't be cleared;
   FK pragma off vs CASCADE declared; CRA deprecated (→ Vite); stray harness files in repo;
   `'---'` conflates failure with 0; trend hardcoded neutral; misc dead code & wrong comments.

---

## 8. The RuneScape API ecosystem (what we could use)

### Tier 1 — foundational price APIs

| API | Base | Key data | Auth/limits | Freshness |
|---|---|---|---|---|
| **OSRS Wiki Real-time Prices v2** ⭐ | `prices.runescape.wiki/api/v2/osrs` | `/latest` instant buy+sell, `/5m`+`/1h` avg prices **+ traded volumes**, `/mapping` (incl. highalch, buy limit), `/timeseries` (6h→1y) | Descriptive User-Agent **required** (generic agents blocked); no hard limit, sustained abuse blocked | Real-time (RuneLite partnership — actual trades) |
| **WeirdGloop Exchange History** (current) | `api.weirdgloop.org/exchange/history/{rs\|osrs}` | `/latest` (≤100 ids!), `/last90d`, `/sample`, `/all`; also GE indices as ids | Descriptive UA | RS3 daily (guide price); OSRS daily |
| **WeirdGloop bulk dumps** (current) | `chisel.weirdgloop.org/gazproj/gazbot/` | `rs_dump.json`, **`os_dump.json`**, fsw dumps: price/alch/limit/volume per item | Descriptive UA | ~10 min refresh when Jagex updates |
| Official Jagex itemdb | `services.runescape.com/m=itemdb_rs` (+`_oldschool`) | `catalogue/*`, `detail.json`, `graph/X.json` (180 d) | none, no CORS (we proxy anyway) | daily |
| **Hiscores** (both games) | `services.runescape.com/m=hiscore_oldschool/index_lite.ws?player=X` (+json) | 24 skills, clue counts, **30+ boss kill counts** | none | live-ish |

### Tier 2 — money-making data
- **OSRS Wiki money-making guides** (280+ methods, profit/hr auto-computed with tax) —
  scrapeable via MediaWiki api.php; best as seed list, recompute with live prices
- **Drop tables**: osrsbox/osrs-reboxed-db `monsters-drops.json` (or wiki `Bucket:Dropsline`)
  → profit-per-kill when joined to prices
- **RuneLite LootTracker JSON export** (since 1.5.14) → user's actual GP/kill, GP/hr
- **RS3 wiki data modules**: `Module:GEPrices/data.json` etc. (alternative to chisel dump)

### Game-mechanics facts that shape the math
- **OSRS GE tax: 2% per sale, capped at 5M gp, none under 100 gp. RS3 GE tax: 2% of each sale, paid by the seller, rounded down per item; items under 50 gp and bonds are exempt.** *(Earlier drafts of this document incorrectly said RS3 had no GE tax.)*
- OSRS `high` = instant-buy, `low` = instant-sell → **margin = high − low − tax**.
  RS3 has a single guide price (no bid/ask) — margins must be heuristic.
- Buy limits available in both games' mappings.

### Competitor parity (what "good" looks like)
GE Tracker, flipping.gg, flipsmart (OSRS); rs3.exchange, GE Informer, ZephFlip (RS3):
margin screeners with volume/limit/ROI filters, watchlists, price alerts, portfolios,
"profit per buy limit", tax-net math.

---

## 9. Roadmap: path to "best money-making calculator"

**Foundation (do first — unblocks everything):**
F1. Migrate sql.js → **better-sqlite3** (+ move DB out of OneDrive path, or accept risk) — kills issue #1, #6
F2. Input validation layer + lock CORS/bind address — issues #2, #3
F3. Server-side **price cache with TTL** + batch price endpoint; stop frontend refetch-all — issue #4
F4. Clean error responses; 502/504 classification for upstream — issue #5
F5. Real test suite (supertest) + git baseline commit — issue #7
F6. Replace dead api.js/proxy with a single configured client; fix README

**Feature ladder (each maps to data sources in §8):**
1. **Game switcher RS3/OSRS** with unified item/price service (OSRS real-time API v2 + existing RS3 sources; per-game tax model)
2. **Flip/margin screener** — ROI = (high−low−tax)/low, volume/limit/price-band filters, profit-per-limit
3. **High-alch profit calculator** — highalch − GE price − nature rune price, ranked
4. **Profit-per-kill lookup** — drop tables × live prices × user kill rate
5. **Personalized methods** — hiscores boss KC → your realistic profit/hr; MMG seed list
6. **Buy-limit tracker + session portfolio** — positions, 4h timers, unrealized P/L
7. **Price alerts** — margin/ROI/price thresholds (poll job)
8. **Processing spreads** — decant/herb-clean/unfinished potions/planks/orbs, tax-aware
9. **Price history charts** with price/volume, 30/90/200-day moving averages and the 90-day median as toggles
10. **XP + profit hybrid methods**; 11. **RuneLite loot-log import**; 12. **Investing screener**
    (trend slope + volume stability); 13. **Tax-aware valuation toggle** everywhere;
14. **Item detail upgrade** (bid/ask, timestamps, volume, 180d chart); 15. **Market indices dashboard**

**UI track (parallel):** fix item images (pixelated rendering + fallbacks), responsive sidebar,
icon set, delete modal, empty states, elevated totals, RuneScape visual identity.

---

## 10. Open decisions (blocked on user input)

1. **Which game?** RS3-only (current), OSRS-only, or both behind a switcher? — determines the
   entire data layer. OSRS has strictly better price APIs (bid/ask + volume); RS3 has none.
2. **What does "money-making calculator" mean first?** Flip screener / high-alch / profit-per-kill /
   method ranking — sequencing matters.
3. **Foundation-first or feature-first?** Recommended: foundation first (~items F1-F6).
4. **Deployment target?** Local personal tool vs hosted public app — affects auth, DB choice,
   API-key etiquette (real contact in User-Agent), and rate-limit strategy.
