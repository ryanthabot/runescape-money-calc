# RuneScape Money Calc

A self-contained **RS3 money-making calculator** for your desktop: live Grand Exchange
prices, ranked skilling methods, wiki money-making guides, a market screener, a
high-alch calculator, Invention machine, drop, skill XP, disassembly, Farming and
Archaeology (costs and disassembly) calculators, and your own custom methods with
one-click share links.

The app is its own server: open the `.exe`, everything runs locally. Close the window
and it minimizes to the **system tray**, where it keeps collecting market data hourly.
Quit from the tray menu when you're done.

## Getting the app

### Releases

Released builds are on [GitHub Releases](https://github.com/ryanthabot/runescape-money-calc/releases).
Each release ships the same two files, where `<version>` is the release's version:

| File | What it is |
|---|---|
| `RuneScape-Money-Calc-Setup-<version>.exe` | One-click installer (per-user, no admin) |
| `RuneScape-Money-Calc-<version>.exe` | **Portable** — single exe, run from anywhere |

The current line is a **beta**: expect rough edges, and for features to change between releases.

The builds are unsigned until the owner provides a code-signing certificate, so Windows
SmartScreen warns on first launch ("Windows protected your PC"): click **More info**, then
**Run anyway**. The attribution and disclaimer that ships beside the executable are in
[ATTRIBUTION.md](ATTRIBUTION.md).

The app keeps itself current: it checks GitHub Releases for a newer version when it starts,
and any time from the tray menu's **Check for updates** — that check reads GitHub Releases
and nothing else.

- **Portable** — a check only *finds* an update; nothing downloads until you pick
  **Download update** in the tray menu. The download is verified against the release's
  SHA-256 digest, and **Restart to update** swaps the new exe in (a verified download also
  installs itself when the app quits).
- **Installed** — electron-updater follows the release's `latest.yml` feed, downloads a new
  version in the background and installs it when the app quits, or at once from the tray's
  **Restart to update**.

Your data (database) lives at `%APPDATA%\runescape-calc\data\`. The **Settings** page shows
that folder with a Copy button, and how to back it up: close the app, then copy the folder
somewhere safe. The trade log takes
parsed Grand Exchange offers at `POST /api/trades/ingest`: each offer is keyed on its
item, side, quantity, price and placement time, so re-reading the same open offer (or
reading it again after a restart) answers the existing entry instead of counting it
twice. It takes parsed fields only - the offer reader's screenshot is never saved or
sent. The spreadsheet exports (the trade log's `GET /api/trades/export` and
the portfolio's `GET /api/portfolio/export`; the trade log also answers its older
`/export.csv` spelling) prefix any text cell beginning with
`=`, `+`, `-`, `@`, a tab or a carriage return with an apostrophe so it cannot run as a formula in Excel or
LibreOffice; a neutralized cell carries that apostrophe if you import the file
somewhere else.

Older trades can hold a timestamp in a looser spelling than the app now accepts
(`December 19, 2026`, `01/02/2026`). They are never rewritten: `GET /api/trades`
flags each one (`traded_at_iso`) and counts them (`non_iso_count`), and shows them
after the dated trades. A `from`/`to` filter cannot place them, so it leaves them
out and `non_iso_count` says how many; the CSV export names how many a date filter
dropped in its `X-Trades-Excluded-Non-Iso` response header.

Trades recorded before the app capped `quantity × price_each` at JavaScript's
safe-integer range (9007199254740991) can still hold a pair above it - a product
the portfolio's cost basis and P/L sums in float, where it silently loses
precision. Those rows are never rewritten either: every trade the API serves
carries `unsafe_product`, and when it is true and both stored fields are whole
numbers, the exact product as a decimal string, `quantity_times_price`. A row
stored before the app validated whole numbers can hold a rounded value instead:
it is still flagged, but no exact product is derivable, so the string is left
out rather than approximated. The CSV export carries both columns too, so a
spreadsheet never has to trust its own `quantity × price_each`. The flag is
consumed, not just served: the portfolio computes a flagged trade's cost from
the exact product, and the Trades page shows a flagged row's exact total
through the shared money figure - in the row, in its delete confirmation and in
the summary strip's sums, which add the exact products instead of giving up
past the safe range. A row with no exact product to serve shows the unknown
dash with a short **Too large to show** flag, and one note explains it: the
portfolio uses the rounded total instead. The note is the figure's and the
flag's accessible description, so the explanation is text on the page, never a
pointer-only tooltip.

### Build it yourself

```bash
npm install                # repo root — installs Electron tooling
npm run build:desktop      # builds frontend + backend, checks the database driver under Electron, packages the exe, smoke-tests it
```

The same two files land in `dist-desktop/`, next to `latest.yml` (the update feed).

## Features

### Money making
- **Methods** — 25 built-in seed skilling methods (fletching, herblore, crafting,
  summoning, smithing, runecrafting, cooking, firemaking, divination, gathering) plus
  wiki-harvested money-making guides, ranked by **live profit per hour**, with full
  input/output price breakdowns, XP rates, and requirements. A method with any unpriced
  entry shows no profit figure (—) rather than one built on a guessed zero. Grand Exchange
  outputs also carry the sale tax (2% per item, rounded down; items below 50 gp and bonds
  exempt) and their total after tax, and every method reports its profit per iteration and
  per hour after tax beside the before-tax figures. The list is a table (or cards): profit
  per hour after tax beside the before-tax figure and the figure the wiki states, each
  labelled with its kind, sortable by profit, profit per iteration, XP or name, filtered
  by source, skill and members. Open methods into the **Compare** panel — up to eight as
  tabs, flipped with the arrow keys, closed with its one Close button or Escape — which
  stays pinned over the foot of the page while the list scrolls on above it; each open
  method shows its figures with their kind (live-computed or wiki-stated), its inputs and
  outputs with the tax each sale pays, its requirements as chips linking to the wiki, and
  Duplicate / Share actions. Wiki-sourced methods and recipes also carry a review status
  from the method review ledger (`verified`, `outdated`, `duplicate` or `unreviewed`),
  re-applied after every harvest. `GET /api/methods?profile=<name>&can_do=1` narrows the
  list to what a stored character can do (see Player profile).
- **Guides** — money-making guides synced straight from runescape.wiki (a full pass over the
  index on first sync, refreshable). Modify any guide (the original is snapshotted), reset it back to the
  wiki version, or duplicate it into an independent copy. The list is a table (or cards) of
  the wiki's stated profit per hour, labelled as the wiki's own figure, with an em dash
  where a guide states none; picking a guide opens it in a reading pane beside the list and
  names it in the address (`/guides?guide=<id>`), so a refresh keeps it. The editor is a
  dialog on the app's form controls: the stated profit accepts the short forms (`500k`,
  `1.5m`), requirements are added and removed in place, and a failed save keeps the edit
  with a Retry. Wiki content never goes silently
  stale: on startup the app re-runs the methods harvest and guides sync that are older than
  7 days, and an interrupted sync resumes from where it stopped. Each synced guide carries the
  same review status as the methods above; a copy of yours carries none.
  `GET /api/guides?profile=<name>&can_do=1` narrows the list to what a stored character
  can do, and every listed guide then names what it needs that the character lacks
  (see Player profile).
- **Screener** — every tradeable RS3 item with price, volume, and — as the app keeps
  running — 7/30-day deviation stats that flag potential deals, plus per-item market
  signals (surge, dump, accumulation, wide spread, thin, alch, overpriced) that each state
  the figure that triggered them with its kind and age. Every row shows its signals as
  badges, and the toolbar's **Signals** chips narrow the list to items carrying any chosen
  signal (`signal=`); each badge's tooltip, and the item's details, say what triggered it.
  Click any item for a
  90-day price/volume chart with 30/90/200-day moving averages and the 90-day median as toggles;
  the legend reads the latest day, or any day under the pointer (arrow keys once the chart has focus).
  The page opens with the six wiki Grand Exchange market indexes (value, day change, each
  figure's own age — the day-change age only when the change is known, and read as the
  shared stale chip once its series is 48 hours or more old), served by `GET
  /api/market/indexes` from a cache the hourly poller keeps warm.
  Above the list, **Most traded** and **Potential deals** are two panels, then three more:
  **Guide price movers** (the largest moves over each item's stored history, with the two
  prices), **Live trade movers** (the 5-minute against the 1-hour reported average) and
  **Volume anomalies** (the last hour's trades against the stored average an hour) — each
  entry opens the item's own page, and each panel's chip says how old its figures are. Below
  them **100 most traded** ranks every item the app's own stored history has seen on its mean
  daily volume — the whole served list (up to 100) flows in columns one scroll away, each row
  carrying the window's total beside the mean and opening the item's page. The
  list filters
  by name, a minimum volume, a maximum price (`500k`, `2.5m`) and members; a failed load
  offers a Retry, and an empty screen shows the way out. The list loads in chunks as you
  scroll: a later chunk that fails leaves the rows on screen in place, with a Retry under
  them for that chunk.
- **High Alch** — every alchable item ranked by `high alch value − GE price − rune cost`,
  with buy limits and volumes. The nature and fire rune prices head the page, and the one
  assumption — fire runes per cast (0 with a fire staff) — is a stepper: every row's rune
  cost and profit follow it. An item without a Grand Exchange price shows dashes, never a 0,
  and a rune without one leaves the rune cost and profit unknown too, never free.
  The list loads in chunks as you scroll: a later chunk that fails leaves the rows on screen
  in place, with a Retry under them for that chunk.
- **Calculators** — Invention machine calculators at live prices: the alchemiser
  (`GET /api/calculators/alchemiser`) plus plank maker, automatic hide tanner and
  partial potion producer (`GET /api/calculators/machines/:machine`), each pricing
  every conversion, ranked by profit per hour. The Calculators page ships both: pick
  an item for the alchemiser, pick a machine and adjust its charge cost, and the
  conversions rank below with every figure's kind and age. The machine-charge cost is
  an editable
  assumption (defaulting to the wiki's estimate), profit is after the 2% Grand Exchange
  sale tax, and every figure carries its kind and age. When a price a conversion needs
  is unknown (its input, its secondary input or its output), the profit and every cost
  figure that depends on it are null with `prices_known: false`, never a fabricated 0.
  The documented constants live
  in `backend/src/data/invention-machines.json` with the wiki link and access date.
  `GET /api/calculators/machines` lists every machine with its Invention level. All
  three machine endpoints take `?profile=<name>` (see Player profile): each machine
  then carries `requirements: { met, missing }`, a missing requirement naming the
  skill (`Invention`), the level needed and the character's own, and `&can_do=1`
  keeps only the machines the character can build (a single machine it cannot build
  answers 404). An unknown profile is 404 and a malformed `profile`/`can_do` is 422.
- **Smithing profit** — `GET /api/calculators/smithing?metal=` transcribes the wiki's
  own Smithing profit calculator: profit per item and per XP for every row in
  `Module:Smithing profit calculator/Data`, priced live from the catalogue, with a
  scroll-of-efficiency variant (2% bars saved) and a high-alch cross-check. Rows are
  ranked best-first by profit per XP; unpriced rows stay listed with `prices_known: false`
  and rank last. Each row's high-alch figure is the catalogue's own `highalch`
  when the mapping states a finite one: a positive figure is labelled
  `wiki-stated`, while a non-positive one (0 means the item cannot be alchemised)
  answers no figure with `high_alch_kind: cannot be alchemised`. Only when the
  mapping states none does it fall back to the derived `floor(value × 0.6)`
  (`high_alch_kind` says so) — for a positive value, the same figure the High Alch
  table answers, so the two never disagree silently.
  Beside buying bars, the answer carries a from-scratch view: the wiki recipe
  bucket's ore → bar rows (harvested into Methods' stored recipes) priced at the
  same live prices, so each bar's row shows its ores, their cost, and the profit
  of smelting the bar yourself instead of buying it — smelting never fails at a
  furnace, and the recipe's wiki-stated level and XP ride along as a cross-check.
  The table lives in `backend/src/data/smithing-profit.json` with the wiki link and
  access date. The Calculators page now ships a Smithing screen over this route:
  pick a metal, see the ranked rows with profit per item and per XP, the
  high-alch cross-check, the from-scratch smelting table with its furnace
  assumption, and the route's not_covered list. `?profile=<name>`
  annotates every row — bought bars and from scratch alike — with what a stored
  character can do and `&can_do=1` keeps
  only the rows it can smith (see Player profile).
- **PvM drop value** — `GET /api/calculators/drops?monster=&kills_per_hour=` prices a
  monster page's harvested drop table at live prices: expected value per kill over the
  exactly-known lines, and value per hour at the player's own kill rate. Each line
  carries its price kind and age; a line it cannot price exactly (a word rarity, an
  unknown item, no price) is listed with its reason and never counted as 0, and the
  wiki's own Drop Value rides along as a wiki-stated cross-check (a stored non-positive value means
  the item cannot be alchemised, so no stated value; Coins are the wiki's pinned 1 gp exception,
  and any other positive Drop Value whose item resolves in the catalogue but has no positive
  high-alchemy value is treated as an altvalue in a currency the data does not record, labelled
  non-coin and kept out of the cross-check; an item the catalogue does not resolve is labelled
  `unverifiable (item absent from catalogue)` instead). Its coverage names the lines
  considered, the included count and every exclusion reason. `?profile=<name>`
  annotates each monster version with what a stored character can fight — its Slayer
  level — with a members-only monster reported as one the profile cannot check
  (membership is not stored), never filtered; `&can_do=1` keeps only the versions the
  character can fight. The Calculators page ships this as its PvM drop screen: name a
  monster, add your own kills per hour, and the priced drop lines rank under the
  per-kill and per-hour figures with their kinds and ages.
- **Farming money-maker** — `GET /api/calculators/farming?seed=&level=&compost=&seeds_planted=&secateurs=&amulet=&ring_of_whispers=&outfit=`
  prices one seed from the harvested `farming_seeds` store through the wiki's harvest-lives
  yield formulation: expected yield per patch, profit per patch-run and profit per hour. Seed,
  crop and every protection payment carry their price kind and age; an unknown price makes the
  affected figures null with `prices_known: false` and names the price. Predetermined-yield
  crops are answered as not covered with the reason and the store's wiki-stated yield. It
  complements Methods and never duplicates a Methods row. The Calculators page ships
  this as its Farming screen: name a seed, set the level, compost, seeds planted,
  outfit and the boost toggles, and the patch's figures and priced inputs render with
  their kinds and ages. `?profile=<name>` checks the
  seed's stored Farming level against a stored character (`&can_do=1` answers 404 for a
  seed the character cannot grow yet) and defaults the yield input to the character's
  own level, an explicit `?level=` still winning over it. Data from the RuneScape Wiki.
- **Archaeology collections** — `GET /api/calculators/archaeology?collection=` transcribes the
  wiki's own collection-cost table (`Module:Archaeology collection costs`, the cost table on
  the Chronotes page) over the harvested `archaeology_*` store: per collection the materials
  cost, the total chronotes and its live value, the profit/loss, the XP with the
  archaeologist's outfit, the cost per XP and the profit per XP, ranked by profit per XP. An
  unknown collection name answers 400; every priced figure carries its kind and the age of
  the source that answered it (a latest price the `/latest` feed's own instant — or no
  instant at all when the feed entry carries none, never the catalogue's; a catalogue
  price the catalogue snapshot's; an unknown price none), and each live-computed total
  ages by the stalest instant among the priced inputs that entered it — unknown when the
  total has no figure or an input carries no instant; an unknown price answers
  `prices_known: false` for the figures it affects, never a 0.
  It states what it does not cover (disassembly is a separate money-maker, no
  Methods row duplicates it, the Grand Exchange tax and the donation bin's 40% are not
  subtracted, only the outfit's flat XP buff). `?profile=<name>` checks each
  collection's stored Archaeology level against a stored character and `&can_do=1`
  keeps only what it can make. The Calculators page ships this as its Archaeology
  screen: every stored collection ranked by profit per XP, with the collection filter
  to narrow it. Data from the RuneScape Wiki.
- **Archaeology disassembly money-maker** — `GET
  /api/calculators/archaeology/disassembly?collection=&artefacts_per_hour=&invention_level=`
  prices excavating, restoring and disassembling each collection's artefacts for their
  components: the wiki's own Calculator:Archaeology/Disassembly profit arithmetic
  (Module:Restoration profit) over the two harvested stores. The guaranteed ancient
  components are expected from each artefact's stored special-material chances and
  quantities and priced through their tradeable material crates (the crate price less
  the Padded parts and Protective components that making one costs, per the crate's
  component count, the better crate winning), the normal Invention components at the
  disassembly chance table's per-category chances with the artefact's junk chance at
  the chosen Invention level, and the restoration materials cost (the artefact's
  stored recipe at live prices) subtracted — profit per artefact, and per hour at the
  player's own artefacts-per-hour assumption, ranked by profit per artefact. The
  wiki's own profit figure and the profile's stated materials cost ride beside the
  live ones; a collection's mean answers null (never a partial mean) when one of its
  artefacts cannot be priced, and an artefact with no disassembly profile is listed
  with its reason. Chronotes, excavation-speed mechanics and damaged artefacts are
  not covered. The Calculators page ships this as its Archaeology disassembly
  screen: every stored collection ranked by profit per artefact, with the collection
  filter, the artefacts-per-hour assumption and the Invention level to set. Data
  from the RuneScape Wiki.
- **Skill XP calculator** — `GET /api/calculators/xp?skill=&from=&to=` answers what
  reaching a level range in one skill costs and how long it takes. It takes a skill and
  a level range, converts it to XP with the shared XP curve, and ranks that skill's
  methods by cost per XP (negative when the method pays you to train) with hours to
  target and the estimated total cost. Every figure carries its kind (XP rate
  wiki-stated or user-entered by source; profit live-computed from daily guide prices)
  and the price snapshot's age; wiki-harvested methods also carry the wiki's own stated
  profit and XP per hour as a cross-check. A method whose prices or XP rate are unknown
  is excluded with its reason and never folded in as 0. It states what it does not
  cover (boosts and bonus XP, wastage, Grand Exchange tax, requirements) and leaves each
  method's own assumptions on that method. The Calculators page ships this as its
  Skill XP screen: pick a skill and a level range, and the skill's methods rank
  cheapest cost per XP first, with the wiki's stated profit beside the live one.
- **Traded volume and liquidity** — every calculator row that sells an output
  (the Invention machines, Smithing and its smelting view, the PvM drop lines, the
  skill XP methods, Disassembly, Farming, Archaeology and its disassembly) carries
  the output's traded volume and a verdict on whether the market takes what you
  make: `volume: { one_hour, five_minute, fetched_at }` from the reported-trade
  feed's 1-hour and 5-minute block averages (the same cached snapshots the item
  page reads — one bulk request per endpoint per calculator request, never per
  item), `output_per_hour` (what the row makes at your rate), `sell_through_minutes`
  (how long the market takes to absorb an hour of that output: 60 × output per
  hour ÷ the 1-hour volume) and `liquidity` — `liquid` when it is absorbed within
  the hour, `slow` within a day, `thin` longer than a day or with no volume data
  at all. These thresholds are the app's own rule, not the wiki's. An item the
  feed did not list did not trade in the hour: `volume` is null with
  `volume_reason` ("not traded in the last hour") and the verdict is `thin`, never
  a 0 in disguise; a feed that cannot answer, or an output the catalogue cannot
  name, answers no verdict with its reason. A row with no rate (the Smithing
  tables are per item) states its volume and no verdict — none is invented. A row
  with several outputs (a method, a disassembled artefact) is judged on the one
  carrying the most value. In every list the thin rows rank after the others,
  each group in the route's own order, and a row with no profit figure stays
  last. The alchemiser sells nothing on the exchange and carries none of these.
  The Calculators page shows the volume in the mono figure with its unit
  ("12.3k/h traded") and the verdict as a Liquid / Slow / Thin badge, the
  sell-through time in words as the tooltip ("~3 days to sell 10k at this rate").
- **Buy planner** — `GET /api/buy_plan?itemId=&quantity=` splits a target purchase
  across the item's 4-hour Grand Exchange buy-limit windows: what to buy now, how many
  windows it takes, the last window's size and the estimated cost at the current guide
  price. The price carries its kind and age, and the assumptions say the limit is the
  wiki's stated one and that no tax applies to buys. An item with no stored limit answers
  an explicit unknown-limit error instead of a guessed plan.
- **Player profile** — `POST /api/profile` imports a character by name from Jagex's
  documented hiscores API, fetching skill levels and XP, and from Jagex's documented
  Player Data API (the Adventurer's Log module) the quest snapshot: per-quest status
  (`NOT_STARTED` / `STARTED` / `COMPLETED`), title, difficulty, members flag, quest
  points and the `eligible` flag ("meets the requirements to do this quest"), beside
  the API's top-level quest points (`qp` and `qp_max`, served from Jagex's own value,
  never summed). `GET /api/profile` and `GET /api/profile/:name` serve the stored rows
  only (reads stay read-only; a name containing a percent answers 404 like any unknown
  profile), each answer carrying the snapshot's age and the note
  that the Adventurer's Log syncs on logout and caches responses up to ten minutes.
  Skills carry RS3's official names (the HP skill is Constitution). Re-importing a
  character updates the stored profile in place, keeping the original import date.
  Only the name leaves the machine, and only on an explicit import. `GET
  /api/methods?profile=<name>` annotates every method with what the character can do:
  `can_do`, `missing_requirements` (each skill below its label's level, by skill, needed
  level and current level; each quest not `COMPLETED`, by quest title and status) and
  `uncheckable_requirements` (items, quest labels no stored quest matches, and skill
  names the profile cannot check — they never filter, they are reported). Quest labels
  match the stored quest titles by name (case, punctuation and a leading "The" folded,
  parent labels spanning their subquests), so a method behind an uncompleted quest is
  reported and, with `&can_do=1`, dropped. Adding `&can_do=1` keeps only the methods the
  character can do; an unknown profile is 404. The guides list, the machine calculators
  and the four skill money-makers take the same parameters (see Guides, Calculators):
  the drop calculator's monster versions (a members-only monster is one the profile
  cannot check — membership is not stored — so it is reported, never filtered), the
  farming seed's stored level (the character's own level then defaults the yield
  input), the archaeology collections and the smithing rows. Item-possession filtering
  is out of scope: the app holds no inventory data. The profile's screen waits for the
  design lead.
- **What to offer** — `GET /api/market/offer_hint?itemId=` turns the live feed into a
  placement hint: the suggested buy is the lower of the instant-buy price and the
  5-minute buy average, the suggested sell the higher of the instant-sell price and the
  5-minute sell average, so neither crosses its block average. Every figure carries its
  kind and age; a stale or missing side answers null with the reason, never a guessed
  price. It also answers `margin` (suggested sell minus suggested buy) and
  `margin_after_tax` (that margin less the Grand Exchange sale tax on the suggested sell),
  each `profit_kind: live-computed` with the older of the two sides' ages, and both null
  while either side is. The item page shows it as **What to offer**: the two offers, the
  margin and the margin after tax — and the em dash with the route's reason for any of them
  it answers null.
- **Flip finder (backend)** — `GET /api/market/flips` ranks the catalogue by after-tax
  profit per 4-hour buy-limit window: buy at the instant-sell price, sell at the
  instant-buy price, the Grand Exchange sale tax off the sale, quantity = the item's
  wiki-stated buy limit. Each result carries a fill-time estimate per side from recent
  reported volume, `thin`/`erratic`/`stale` risk labels at stated thresholds, and items
  it cannot rank honestly (no stored limit, a missing quote side, a non-positive price)
  are excluded with a labelled reason. No screen yet.
- **Portfolio (backend)** — GET /api/portfolio computes per-item holdings from the trade log: quantity held (buys minus sells), average cost basis from the buys, realized P/L per sell (proceeds minus the Grand Exchange sale tax from `geTax.js`, minus cost basis at the average), unrealized value at the position's current price with its kind and age - a live `/latest` price carries the feed's own instant and age - or `fetched_at`/`age_seconds` null when the feed entry carries no readable instant, never the catalogue's - a catalogue-priced one the catalogue snapshot's, an unknown one `fetched_at`/`age_seconds` null - and a break-even sale price after tax; plus totals (invested, realized, unrealized, net worth). A position's name is the catalogue's current name when its item id resolves in the item catalogue, else the newest trade's stored item name, else the bare item id - a renamed holding shows the catalogue name, not the stale log name (the break-even's and each sale's bond exemption resolve their names the same way, so realized P/L agrees too). The replay's oversell conventions: a sale that takes the holding negative still realizes its whole sold quantity at the going average and leaves no basis behind, and a later buy's covering units - the ones that just close the short - carry no cost basis, only the units beyond the cover do. The response's summary `price` meta names the price kinds the held positions actually used (`latest`, `guide price (daily)`, or `mixed (latest + guide price (daily))`) with the stalest instant's age - or `unknown` with no instant when nothing was priced (a cold catalogue, an unpriced holding, an empty book) or no used price carries a readable instant. An item with an unknown price answers `prices_known: false` with null price-dependent figures. When the catalogue read fails cold the snapshot still answers 200 - every position priced unknown, and no `/latest` fetch at all, since with the empty mapping every quote would be discarded - never a 502. Read-only GET; no harvest. Its spreadsheet export (`GET /api/portfolio/export`, attached as `portfolio.csv`) carries the same figures (so the same resolved names and oversell conventions): one row per position with its item id and name, quantity held, average cost, realized P/L, unrealized value and P/L, break-even, price with its kind and age, and `prices_known`, then a totals row (invested, realized, unrealized, net worth). An unpriced holding leaves the price-dependent cells empty with `prices_known` false, never a 0; a signed figure stays a number, while a text cell beginning with a formula character is neutralized as in the trade log's export. GET /api/portfolio/networth?from=&to= replays the same trades day by day with the same oversell conventions (one shared position logic, `services/positions.js`, each sale's bond exemption resolved from its own row's item id - the stored name only when it resolves to nothing, from the cached catalogue and never a fetch; a stored item id spelling is canonicalized before pricing) over the stored daily price history: per-UTC-day invested, realized (cumulative), unrealized and net worth, with a carried-forward price labelled by its age in days and a never-priced holding answering null price-dependent figures with `prices_known: false`. Defaults serve the stored window (capped at 366 daily points; a wider explicit window answers 422). Stored data only — no upstream call. A light read of the same replay (`listHeldItems`) answers just the still-held items (id, stored name, quantity) with no catalogue or price call, for the update warnings. No screen yet.
- **Shop deals** — every profitable shop line from the wiki (buy from an NPC shop, sell on the
  Grand Exchange): profit per unit, margin and profit per restock after the Grand Exchange
  sale tax, sorted on the server; a line whose item the live price catalogue no longer
  prices stays hidden until it is priced again, never shown with made-up figures; the
  item's and the shop's names link to the wiki and a row's details button opens the deal with
  a 90-day price chart. The page header says how old the shop prices are (the harvest's stamp,
  amber once stale or after a failed harvest) and offers **Harvest shop prices**; a line sold
  for another currency names it. A failed load offers a Retry, and filters that match nothing
  offer Clear filters. The list loads in chunks as you scroll: a later chunk that fails leaves
  the rows on screen in place, with a Retry under them for that chunk.
- **My Methods + Share links** — build your own methods (any inputs → any outputs),
  then share them: one click produces a link (`…/share#RS3M1.…`) that encodes the entire
  method. Anyone using this app can open that link and save the method. No server involved.
  The Wiki URL field takes runescape.wiki page addresses only; a share link whose
  address is not one is left out when importing. An oversized link (or pasted code)
  is refused before it is decoded, and so is one carrying a field or number past the
  caps the encoder writes. Links are built to that limit: invisible characters that
  would bloat the link (pasted formatting) are left out of it, and a method that is
  still too large to travel in a link is refused with a clear message — never handed
  out as a link the app itself would refuse to import.
  The list is a table (or cards) of your methods with the profit each makes an hour at live
  prices; the editor opens as a dialog, and a share link is copied from a dialog with one click.
  A list longer than one page (200 methods) loads the rest in chunks as you scroll, with a
  line naming how many are on screen, and a method just created, imported or moved is brought
  into view — the list scrolls to it — even when it ranks past the pages already shown.

### Core calculator
- **Search** — live RS3 item search with icons, alch values, buy limits, price history. Search
  matches nicknames too: the community's short names (`sgs`, `fsoa`, `ezk`, …) ship in
  `backend/src/data/item-nicknames.json` (checked against the live catalogue with
  `npm run verify:nicknames --prefix backend`), the short names you add yourself are stored
  locally through `POST /api/item_nicknames`, and each result says how it matched
  (`matched_by: 'nickname' | 'name'`). The market home searches the Grand Exchange; a result
  opens the item's own page (`/search?item=<id>`): both sides of the live market with their
  trade ages, the margin after tax and what to offer, the price chart with 7D / 1M /
  3M / 6M / 1Y ranges (each chip fetched at its own window, out to what the app has
  stored), a **Replay** mode that rewinds the chart to a stored day for paper trading —
  step day by day or play it forward to today, the position held in the address
  (`&replay=YYYY-MM-DD`); paper buys and sells at the shown day's stored price keep their
  unrealized and realized P/L (after the Grand Exchange sale tax) in a strip that lives
  only for the session, nothing stored, every figure labelled as a replay figure and never
  a live price (the decisions in `docs/design/direction.md`, section 6.22; the mode lands
  with issue #1315's build), a **Set an alert** action that arms one of the five price
  alerts from the page itself — the shared dialog prefills the item, and after saving a
  quiet note says the alert is active and links to the Alerts page — the facts (guide
  price, High Alch, Low Alch, buy limit,
  members), a quantity or
  budget calculator, and **Where it comes from**: the shops that sell the item (cheapest
  first, from the harvested wiki storeline stock) and the methods that make it (shipped
  seeds, wiki-harvested recipes and your own custom methods), each row deep-linking into the
  method. Served by `GET /api/items/:itemId/sources` from the app's own tables — no extra
  upstream traffic. Beside the search sit the curated price tables — rares, dyes, each boss's
  drops and each collection the app has harvested, and Jagex's Grand Exchange categories —
  as chips over the shared table, priced live from the catalogue (`GET /api/market/tables`).
  The list loads in chunks as you scroll: a later chunk that fails leaves the rows on screen
  in place and the count and sort as they were, with a Retry under them for that chunk. A row
  opens its item; a row without an item id is listed unpriced and offers no action.
- **Equipment stats** — an item's equipment bonuses as the RuneScape Wiki states them
  (combat class, slot and type, weapon damage/accuracy/style/speed and range, armour, life
  points, style bonuses, tier and the rest), served by `GET /api/items/:itemId/bonuses`
  from the harvested wiki store with the age of the harvest that supplied them. An item
  with no stored bonuses answers an empty list, never zeros. No screen yet.
- **Global search (Ctrl+K)** — one palette from any page over items, methods and guides, with
  items found by name or nickname; arrow keys move, Enter opens the result, and the resulting
  URL (`?item=`, `?method=`, `?guide=`) can be refreshed or shared. While a modal dialog is
  open the shortcut is ignored: nothing takes focus above a dialog, and the palette returns
  once the dialog is closed.
- **Saved items** — the items you saved side by side: each at its guide price with a line
  total, the guide price total of the rows the group filter shows, and how many of them have
  a price. Filter by group, edit a row's quantity and group in place, export. An unpriced
  item's figures are the em dash in the muted ink, never 0.
- **Watchlist** — the items you track, in the order you choose: add them through the item
  search, move a row up or down, keep a note on each, and read every price with its kind and
  its age. The item's name opens its item page; the link beside it opens the wiki page.
- **Alerts** — the price rules you have armed, under **Yours**: one row per alert, newest
  first, the rule in words with its threshold (`Above 150k gp`, `Moves 5% up`, `Stops
  falling 10%`, `On 2027-01-15`), its state as a badge, the guide price the rule was armed
  from (its age is the header's guide-prices chip), and for a fired alert the price it
  crossed at and when. Filter by state (all / active / triggered), re-arm a row — it
  returns to active with today's guide price as the new base — and delete behind the
  confirm. **Add alert** opens the shared dialog: search the item, pick the kind (the
  five), and the dialog asks only for the fields that kind needs — a gp threshold
  (`500k`, `2.5m` work), a percent and a direction for a move, a percent for stops
  falling, a day for on a date — validating inline with the route's own messages and
  retrying a failed save. The item page's **Set an alert** opens the same dialog with the
  item prefilled. The rules behind the feature live in the `price_alerts` table (schema
  029) and are served by `GET/POST /api/price_alerts` (each alert answering its item's
  catalogue name and wiki page), `DELETE /api/price_alerts/:id` (404 when missing),
  `POST /api/price_alerts/:id/rearm`, which returns a fired alert to `active` with
  today's guide price as the new base price, and `POST /api/price_alerts/evaluate`,
  which runs the evaluation the poller runs, now (the app's own on-demand-work pattern;
  no screen calls it — the end-to-end suite does).
  Five kinds: `above`/`below` a gp threshold, `percent_move` (a move of at least the percent
  from the armed price, `direction: up|down`), `stops_falling` (at least the percent below
  the armed price AND up on the last stored close) and `on_date` (fires on its `YYYY-MM-DD`,
  price or not). Bad input is 422 `{ error: { message } }`; an item outside the catalogue is
  404; a cross-site write is refused by the local API guard. The hourly poller evaluates
  every active alert right after each successful market snapshot
  (`backend/src/services/priceAlerts.js`, pure `evaluateAlert` + `runAlerts`): today's
  stored price — or the catalogue's guide price — against the rule; a firing alert becomes
  `triggered` once with its time and price and is handed to every listener registered
  through `priceAlerts.onFired` (the hook the desktop notification pull request registers
  with) after its write commits; an alert whose item has no price is skipped, and a failure
  is logged without ever stopping the snapshot. Thresholds are parsed by the new
  `parsePositiveNumber` (`backend/src/middleware/validate.js`), which accepts fractions and
  goes past `parsePositiveInteger`'s 1,000,000,000 cap — item prices reach 2,147,483,647.
  A fired alert reaches the desktop shell (`desktop/main.js`): one notification per fired
  alert per run with the rule in words and the figures, a Windows tray balloon with the
  same text, and a `(1 alert)` tray-tooltip count until the window is next shown —
  clicking either shows the window.
- **Frequent items** — the items you looked at most recently, pinned ones first, each at its
  guide price. Pin, remove, or clear everything that is not pinned.
- **Collections** — items grouped into a named collection (a gear set, a quest kit) and
  totalled in one figure: the list shows each set's item count, notes and total at guide
  prices, and a set's own page is a ledger of its items — reorder them, edit a quantity, add
  items through the item search, set notes, export the set. The guide-prices chip in each
  page's header ages its figures once. An unpriced item's figures are the em dash in the
  muted ink, never 0. A failed prices request is an error with a Retry on both pages that
  price from it, and the failed loads of Collections, Frequent Items and Collection Detail
  render with a Retry as well.
- **Trades** — your trade log, under **Yours**: every Grand Exchange buy and sell you
  record, at the prices you enter (nothing on the page is a live price). Pick the item
  from the catalogue, choose the side, enter the quantity and the price (`500k`, `2.5m`,
  `1b` work), the day and - if you know it - the time; the dialog shows the total as you
  type. The list is newest first, with what the loaded trades bought and sold above it;
  filter it to one item and a From/To range of days, and **Export CSV** takes exactly what
  the filters match (`GET /api/trades/export`, the server's own file). Each row's item
  links to its wiki page when the catalogue knows its id. A trade recorded before the app
  read dates strictly shows the spelling it was given with an **Unreadable date** flag:
  open it, choose the day it happened and save it to fix the date. A trade whose
  exact total cannot be shown (a stored quantity or price is not a whole number)
  shows a dash with a **Too large to show** flag, explained in a note: the portfolio
  uses the rounded total. Deleting asks first and names the trade.
- **Offer reader** - the opt-in reader that turns an open Grand Exchange offer on screen into a
  trade-log entry, from one press on the Trades page. Press **Read an offer** and a dialog walks
  you through it. Nothing is captured until you press, and nothing is ever re-read on a timer: the
  app looks at the pixels you chose to show it, once per press. The desktop capture rides the
  shell's `window.rsDesktop.captureOfferScreens` bridge: one press, a short countdown so you can
  bring the game forward, then one in-memory capture of your screens shown as previews - screens
  only, never another application's window, nothing saved and nothing sent. When a bridge capture
  fails, its reason is said and the screenshot **file** path is right there: a PNG of one offer
  slot chosen in the dialog - the always-offered fallback, and the whole flow in the browser dev
  server, where there is no bridge. You draw a box around ONE offer slot on
  the preview - by dragging, by clicking two corners, or with the keyboard alone (the arrow keys
  move the box, Shift with an arrow resizes it) - and the crop is cut at the capture's own pixels,
  so the OCR reads clean text. The read runs entirely on the machine and answers either the trade
  fields for you to confirm - item resolved against the catalogue, side, quantity, price each,
  every one of them labelled as read from your screenshot, with nothing filled in that the reader
  did not read - or an honest reason: below the confidence floor (80 of 100, the weakest OCR word
  behind the recorded fields), a number that fails the grouped-digits grammar, a total that
  disagrees with `quantity x price`, an item the catalogue does not know. Nothing is recorded on a
  refused read: the reason shows and the box stays on screen, so you can adjust it and read again.
  The one field you supply is **when the offer was placed** - the offer screen does not carry it;
  it defaults to the moment the screenshot was taken and is yours to change. Confirming posts the
  fields to `POST /api/trades/ingest`, which keys the entry on item, side, quantity, price and that
  instant, so re-reading the same open offer cannot count it twice: the answer says it was already
  logged and adds nothing. The screenshot is never saved and never sent anywhere: the captures and
  the crop live in the dialog's memory only - no file, no storage, no download - and are released
  when the dialog closes; the only bytes that ever leave the window are the crop you confirm, sent
  to the app's own backend. The route stores nothing itself: the data directory gains no file
  (pinned by a test that hashes every file before and after), and the OCR engine's language model
  ships inside the app (about 3 MB of bundled English trained data plus the wasm runtime it loads
  from the app's own files - about 58 MB unpacked across the packaged app's `node_modules` as
  installed, wasm core 43.2 MB and 13.2 MB of trained data, of which the reader uses the 2.8 MB
  model, no runtime download). Requests must be `image/png` no larger than 8 MB: anything else -
  or a body that is not a PNG - answers 415, an oversized body 413, and the header is validated by
  a walk over the whole chunk list before anything is decoded: a body whose PNG header declares
  more than 4096 x 4096 pixels, or carries a second IHDR header chunk, is refused 413 before it is
  decoded, an interlaced body 415, and a cross-site request is refused by the local API guard like
  every write.
- **Settings** - the look of the app and what it knows about its data. Choose the light or dark
  theme and switch between the Cards (default), Ledger and Panels layouts - each shown as a
  small preview of a page - applied at once everywhere and saved on this machine; the
  sidebar's theme switch does the same. A strip shows how fresh each kind of price is (live
  prices, guide prices, price history) with its own age and how often the app reads it, and a
  failed refresh is said once, in the page's header. **Your data** shows the folder everything
  is kept in (read from `GET /api/storage`) with a Copy button and how to back it up, and
  **Sources** names where the numbers come from. There is no refresh button and no interval
  to set: the app refreshes on its own schedule. A data page (Shop deals, High Alch, Saved,
  Frequent, the Watchlist, Alerts, Trades, Collections) opens on its layout's own arrangement - the
  dense table in Ledger and Panels, the card grid in Cards - and a Table | Cards switch beside
  its sort controls flips it. The Screener opens the same way.

### Look and feel
- The look takes after pricecheck.gg: warm charcoal surfaces in the dark theme and warm paper
  in the light one, a sans voice with small tracked labels, every figure in a mono face with
  tabular numerals, and one gold accent for the brand, the selection and the primary action.
  Green and red mean profit and loss only. The decisions, the rules pages follow and the
  page-by-page plan are in [docs/design/direction.md](docs/design/direction.md).
- The navigation is grouped by the question you bring — **Market**, **Money making**, **Yours**
  — with **Quick find** (`Ctrl K`) at its top, and `Tab` once gives **Skip to content**.
- The sidebar's footer says how fresh the app's prices are — **Live · updated 12:04**,
  **Stale · 3 days** once they are 48 hours old, or **Refresh failed** with the age of the
  figures still on screen — read from `GET /api/market/status`, a read that never starts a
  refresh itself. Beside it, once the app's own hourly price archive has captured, an
  **Archive** chip ages that capture the same way, so a history that has gone quiet shows
  even when nothing else failed; hovering it says how far back the archive reaches —
  **Archive covers 12 days · 3,410 items**, or **Archive is empty** — and the Settings
  page carries the same line under Your data. A page whose own figures are older says so
  in its header, and the Settings page breaks the status down into a tile for each kind of
  price. An unknown figure is a dash, never a zero.

### Experience curve
- **XP and levels** — `shared/xpCurve.js` is the one implementation of RuneScape's
  experience curve: level for an XP total, XP for a level (1-99 and the virtual levels
  above), and exact XP between two points. The skill XP calculators read it; nothing
  else computes the curve.

### Wiki links & attribution
- Every item name in a table, list or chip links to its runescape.wiki page (detail views
  too), built from the official item mapping's exact name (never a guessed slug). Saved
  items, frequent items, the watchlist and collections get the link from the server, which
  resolves each stored item id against the catalogue. In Shop deals the shop's name is a link
  to its page too. On the Watchlist the item's name opens the item's own page and the link
  beside it the wiki page. Every view showing wiki-derived data carries the
  "Data from the RuneScape Wiki" line its CC BY-NC-SA 3.0 licence requires.
- Method and guide detail views: input and output item names are wiki links built from the
  catalogue's name, and any requirement the API has resolved (`wiki`) links to its canonical
  page; unresolved requirements stay plain text.

## Data sources

- [RuneScape Wiki item mapping](https://prices.runescape.wiki/api/v2/rs/mapping) — the item
  catalogue: id, name, examine, members, icon, high/low alch, buy limit, value (cached 1 hour).
- [Grand Exchange](https://runescape.wiki/w/Grand_Exchange) (Trade tariff) — the sale tax
  rule: 2% of each sale, paid by the seller, rounded down per item, with items traded below
  50 gp and bonds exempt. Implemented as the pure module `backend/src/services/geTax.js`,
  which the methods economics uses for its after-tax figures.
- [RuneScape Wiki GE bulk data](https://runescape.wiki/w/RuneScape:Grand_Exchange_Market_Watch/Usage_and_APIs) —
  `Module:GEPricesByIDs/data.json` (price) and `Module:GEVolumes/data.json` (daily volume),
  the two fields the mapping does not carry.
- [RuneScape Wiki reported-trade feed](https://prices.runescape.wiki/api/v2/rs) — the live
  market: instant-buy and instant-sell prices with the time each side last traded (`/latest`)
  and 5-minute/1-hour averages with per-side volumes (`/5m`, `/1h`). One bulk request per
  endpoint per refresh, shared by every caller. While the app is in use (a read of a
  live-prices route after the endpoint's interval) `/latest` refreshes about once a minute
  and `/5m`/`/1h` about every 5 minutes; the unref'd 15-minute timer started from
  `startServer()` keeps the idle cadence (`startLiveRefresh()` / `stopLiveRefresh()` for
  tests), so reads and the timer never duplicate a request. Served by
  `GET /api/prices/live` with the snapshot's `fetchedAt` and a `stale` flag once an
  endpoint is past its own interval. The item detail page renders both sides of this market
  in the `LivePricesPanel` (instant buy and instant sell with their trade ages,
  5-minute and 1-hour averages with per-side volumes and block start times in one fixed
  clock format), always shows the snapshot's age, and marks a stale snapshot "may be out
  of date" with a Refresh button beside it, above the daily guide-price rows. A Refresh
  keeps the current figures on screen until the next snapshot arrives, and tells assistive
  technology what the refresh changed. Two more consumers read the same cached snapshots:
  `GET /api/market/offer_hint` turns one item's quotes into a what-to-offer hint, and the
  flip finder `GET /api/market/flips` ranks the catalogue by after-tax profit per 4-hour
  buy-limit window with fill-time estimates and risk labels.
- [WeirdGloop exchange history](https://api.weirdgloop.org/exchange/history/rs) — per-item
  `/latest` prices and `/last90d` history (RS3's daily guide prices; the reported-trade feed
  above is the live bid/ask-like view). Its index ids (`GE Common Trade Index`, `GE Food
  Index`, `GE Herb Index`, `GE Log Index`, `GE Metal Index`, `GE Rune Index`) supply the six
  market indexes the wiki's Market Watch shows: one `/latest` request for all six and each
  index's `/last90d` series, cached in `backend/src/services/marketIndexes.js`, refreshed on
  the hourly poller tick and served by `GET /api/market/indexes`. Each served index names
  the moment its own 90-day series was last fetched (`series_fetched_at`), so a day change
  from a backed-off series carries its own age rather than the response's `fetched_at`. A
  read refreshes only what is due (a cold cache, a price the feed has not answered — a
  fetched-null price holds for the 5-minute refresh interval, then is probed once per
  interval, never per read — a series past its 30-minute TTL or failure back-off), so one
  unavailable index series is marked stale
  instead of re-running the whole refresh on every read; only an empty cache turns an
  upstream failure into a 502/504.
- [runescape.wiki](https://runescape.wiki) MediaWiki API for the money-making guides, shops,
  drop tables, equipment stats, Farming seed data, Archaeology collections and Invention
  disassembly.
- [Jagex's Grand Exchange catalogue](https://runescape.wiki/w/Application_programming_interface#Catalogue)
  — the documented taxonomy of the GE Database (RS3): `catalogue/category.json`'s per-letter
  item counts and `catalogue/items.json`'s 12-item pages per (category, letter). The 51
  category ids (0 Miscellaneous … 50 Skip tickets) ship as the wiki-documented constants in
  `backend/src/data/geCatalogueCategories.js` — the bare `catalogue.json` list path answers
  404, so nothing is guessed. The walk (`backend/src/services/geCatalogue.js`) reads only the
  numeric game id, name and members flag per item (roughly 3.4k page requests, one at a time
  under the politeness budget), and the harvest (`backend/src/services/geCatalogueHarvest.js`,
  schema `021_ge_catalogue.sql`) stores one membership row per (category, item); prices are
  never stored — the tables routes join the item catalogue per request. The same harvest
  labels what the exchange lost: after each full successful sweep the app's wiki catalogue
  is diffed against the fresh membership (`backend/src/services/exchangeStatus.js`, schema
  `022_exchange_status.sql`) — an item the walk lacked is stored `removed` in
  `item_exchange_status` with the stated reason and the sweep timestamp as its age, a
  present item `active`; the search and market item views carry it as the additive
  `exchange_status` field (`{status, reason, sweep_at}` or null). A failed sweep writes
  nothing (stored labels keep their ages), an item no successful sweep ever covered
  carries no status at all, and the label is about the exchange, not the game — items can
  return.
- [Alchemiser](https://runescape.wiki/w/Alchemiser) — the Mk I machine's documented constants
  (8 items/hour, 65 machine charges/hour, 1 nature + 5 fire runes per item, the 500,000 gp GE
  cap, and the wiki's ~161.9 gp charge cost per item), stored attributed in
  `backend/src/data/invention-machines.json` (read 2026-12-18) and served by
  `GET /api/calculators/alchemiser`.
- [Farming](https://runescape.wiki/w/Farming) — the skill page's harvest-yield formulation
  and its tables (harvest lives, low/high pair bonuses, outfit saves), transcribed as a pure
  module in `backend/src/services/farmingYield.js` (read 2026-12-20) and pinned to the page's
  own worked example in `backend/test/farmingYield.test.js`. The per-seed low/high stat pair
  comes from the wiki's own calculator table,
  [Module:SkillUtils/SeedData](https://runescape.wiki/w/Module:SkillUtils/SeedData) (read
  2026-12-20), stored attributed in `backend/src/data/farming-seed-yields.json`; the Farming
  money-maker `GET /api/calculators/farming` composes both over the seed store.
- The app stores its own market history: hourly snapshots of every traded item, so trend
  and deviation analytics improve the longer it runs (leave it in the tray!).
  `GET /api/market/summary` turns it into a dashboard digest: the busiest items, potential
  deals, the 100 most traded from the stored daily volume, the biggest guide-price movers
  over the stored window, the biggest live-average movers, and volume anomalies (live 1h
  volume at least twice the stored daily average per hour) — every figure with its kind
  and age, and items without enough history never flagged. The live
  reported-trade feed is archived too: every hour the feed's instant buy/sell prices are
  captured **change-only** into a compressed local store (`live_price_archive`, schema 013,
  400-day retention — beyond the wiki's longest series), so intraday history accumulates
  past the wiki's own window; one item's series is served by
  `GET /api/market/archive/:itemId` with the kind and age of every figure (its optional
  `from`/`to` window is inclusive, and a date-only `to` covers that whole UTC day). The
  archive's coverage — rows, distinct items, first and last capture and the span in days
  (`{ rows, items, first_captured_at, last_captured_at, span_days }`, nulls and `rows: 0`
  when empty) — is answered by `GET /api/market/status` from four indexed reads, and shown
  in the app as the Archive chip's tooltip and a line on the Settings page, so how far a
  month of use has reached can be read off the app. Both
  it and the history read answer local-first: the stored rows serve even when
  the wiki is unreachable (the item's name shows only when the catalogue
  happens to be cached, and stays null otherwise), while an id the app holds
  nothing for and the catalogue does not know still answers 404.
  The history path reads it back: `GET /api/market/history/:itemId?days=N` (1 to 400,
  the archive's retention) serves the last N UTC days from the app's own stores — per
  day the archive's hourly captured rows when it has any, else that day's daily row
  (inside the wiki's 90-day window the backfill can fill those from upstream), with
  `gaps` labelling uncovered spans as `no stored data` rather than interpolating or
  0-filling them — a stored day whose price is unknown (missing or 0: a row is
  stored when price > 0 or volume > 0) is labelled a gap too, never served as a
  0 quote. Every point carries its kind and age, and the chart overlays are
  counted in stored UTC days, never in served points: they are computed over
  one point per stored day — the long ranges' downsampling — over a span
  warmed 199 days before the asked window, so a short range still shows
  genuine 30/90/200-day averages and the 90-day median when stored history
  reaches back that far, then mapped onto the served points by day (every
  capture of a day carries its day's overlay value), over priced points only:
  a window with no priced day answers null instead of averaging 0s in. The
  archive read is bounded: ranges up
  to the default 90-day window serve every hourly row (guarded at the capture's
  hourly worst case), longer ranges answer one point per UTC day — that day's newest
  capture — so a densely captured item's response holds a bounded point count, with
  fewer, coarser points the only visible difference. Without `days` the response is
  the legacy last-90 view — the last 90 priced quotes, read across the
  store's whole depth so the 200-day average covers the window even when
  stored unknown-price days sit among the newest rows, while `days_stored`
  still counts every stored day. The item page's chart reads the ranged
  half: every range chip (7D, 1M, 3M, 6M, 1Y) fetches its own window, so a
  range reaches past the wiki's 90-day window onto the daily rows.
- Seasonal patterns are measured, not tipped. The Double XP and holiday event calendar ships
  as attributed game data (`backend/src/data/seasonal-events.json`, from the RuneScape Wiki),
  and `GET /api/market/seasonal` lists the current and upcoming windows with their wiki
  links. The holiday history reaches back to each family's first dated event on the wiki
  (Halloween 2001, Christmas and Easter 2005), the year lists taken from the wiki's Events
  navbox; a year whose page states no end date is skipped rather than guessed.
  `POST /api/market/seasonal/refresh` re-reads the event types' wiki listings - for
  Halloween and Easter, whose listing pages carry no dates, the newest year page named in
  the wiki's Events page, taking that page's Infobox Event release and end dates - and
  stores the windows it finds, merged under the shipped file and never replacing or
  deleting it, so the calendar keeps rolling past the file's last window; the startup
  refresh runs the same harvest when the stored one is missing or older than a week, so
  the calendar keeps itself without a click. `GET /api/market/seasonal/harvest-status` reports
  the latest refresh's lifecycle (status, a failure's own stamp) with the last success's
  stamp and counters under `last_success`, so no figure is read as a failed or running
  run's own, and starts no work; a run that lands some types but not others answers
  `partial` and names the empty ones instead of claiming success. A failed refresh
  answers 502 (504 on a timeout) and leaves the calendar as it was. Every other harvest's
  status read answers the same shape (`services/harvestStatus.js`): the latest run's
  lifecycle with the last success under `last_success` and a running run's progress
  beside it. With `api_item_id` it adds that item's track record from the app's own archive:
  for every observed occurrence the pre-window run-up, the during-window move and the
  post-window drift, each figure with its kind and age; occurrences the archive does not
  cover are listed as unobserved, never as 0. Each event type is labelled `holding`,
  `broken` or `insufficient_history` (at least three observations, and a hold rate of 0.6
  to hold) - a broken pattern is labelled and never recommended. No screen yet.
- Wiki harvests are stored locally too. Archaeology collections fill
  `archaeology_collections`, `archaeology_collection_artefacts`, `archaeology_artefacts`
  and `archaeology_artefact_materials` with each collection's chronotes, level, collector
  and repeated fields, its ordered artefacts, and each artefact's chronotes, Archaeology
  level/XP and materials, joined to the item catalogue by name. `POST /api/archaeology/harvest`
  re-harvests them and `GET /api/archaeology/harvest-status` reports progress; the startup
  refresh runs it when the stored stamp is older than 7 days. The market tables routes serve
  the store as curated price tables — one per collection, its artefacts priced live from the
  item catalogue with their wiki-stated chronotes (unresolved or unpriced artefacts stay
  listed with `prices_known: false`); the collection calculator comes next.
- Invention disassembly profiles fill `disassembly_items` from the wiki's `disassembly`
  bucket — every item's disassembly category, Invention level, material rolls and the
  wiki's resolved profile (weights, master modifier, junk chances) as verbatim JSON, joined
  to the item catalogue by name. One item can carry several profiles (level tiers,
  categories), keyed by name + level + a content hash, so repeated bucket rows collapse.
  `POST /api/disassembly/harvest` re-harvests it and `GET /api/disassembly/harvest-status`
  reports progress; the startup refresh runs it when the stored stamp is older than 7 days.
  The wiki's per-category chance table
  ([Module:Disassembly material calculator/data](https://runescape.wiki/w/Module:Disassembly_material_calculator/data))
  is stored attributed in `backend/src/data/disassembly-chances.json` (read 2026-12-20) and
  derived by `backend/src/services/disassemblyChances.js`. `GET /api/calculators/disassembly?component=&invention_level=`
  serves the store: every stored profile that gives the component is ranked by cost per material
  (unknowns last) with its expected materials, cost per material and materials per hour. Junk is
  the row's own junk table at the tier the player's Invention level unlocks, so the default (level 1,
  no research) answers the wiki calculator's base numbers and a higher level applies the research
  tiers; augmented items have no junk and four times the materials. A special material reads the
  bucket's chance object. Each row carries its price with kind and age and `prices_known`; an
  unknown price leaves the figures null (never 0), and an unknown component or an out-of-range level
  is a 400. It covers neither disassembly XP, augmented item levels beyond the ×4 rule, machine
  specials, nor a special's materials per hour beyond the wiki module's 3000 disassemblies an hour.
  The Calculators page ships this as its Disassembly screen: name a component, set your
  Invention level, and the items giving it rank cheapest cost per material first with
  their chances and their price's kind and age.
  Data from the RuneScape Wiki.
- Farming seed data fills `farming_seeds` from the wiki's `infobox_seed` bucket: each seed
  page's level, patch list, seed amount, growth cycles and their length, the wiki-stated
  yield text, experience, the harvested crop names resolved to item-catalogue ids where
  possible (an unresolved crop keeps a null id and is counted, never dropped), and the
  wiki's raw `protections_json`/`crop_json` verbatim (payments with their gemw marker,
  flower protections and crops). `POST /api/farming/harvest` re-harvests it and
  `GET /api/farming/harvest-status` reports progress; the startup refresh runs it when the
  stored stamp is older than 7 days. `GET /api/calculators/farming` serves the store (it
  reads it only, never starting a harvest). Data from the RuneScape Wiki.
- Curated price tables (Goal 5): Jagex's own GE category taxonomy fills `ge_category_items` —
  every tradeable item's membership in exactly one of the 51 documented categories —
  harvested from the Grand Exchange catalogue when the startup refresh finds the stored
  stamp older than `RS_CALC_GE_CATALOGUE_MAX_AGE_MS` (default 7 days; invalid values fall
  back), and on demand via `POST /api/market/tables/harvest` (202, or 409 while running);
  `GET /api/market/tables/harvest-status` reports progress. `GET /api/market/tables` lists
  every documented category plus rares, dyes, one table per boss in the drop store and one
  per Archaeology collection in the collection store, each
  with its stored count, and `GET /api/market/tables/:slug`
  serves that table's members priced live from the item catalogue — every price carrying
  its kind and age (a shared `price_meta` object of kind `guide price (daily)` with the
  catalogue snapshot's
  `fetched_at` and `age_seconds`), unpriced members listed with `prices_known: false` (a
  collection artefact whose item id never resolved or whose catalogue row is unpriced stays
  listed), each collection row carrying the artefact's wiki-stated `chronotes`.
  Boss and collection ids are unique per list even when two page names share their first
  64 slug characters: the first keeps the plain slug, later ones carry a short hash suffix,
  and each id opens its own table.
  The rares and dyes tables are hand-transcribed from the wiki's discontinued-items and
  dyes pages and shipped as attributed data files (`backend/src/data/rares.json`,
  `dyes.json`), each carrying its source page, access date, licence and the
  "Data from the RuneScape Wiki" line as data fields beside its items.
  The market home shows them beside the item search: rares, dyes, boss drops and collections
  as chips with their counts, Jagex's categories as one select, and the open table as the
  shared table priced at the guide price.
- Items Jagex removes from the exchange are labelled (Goal 5): after each full successful
  catalogue sweep the app's wiki catalogue is diffed against the fresh membership
  (`backend/src/services/exchangeStatus.js`, schema `022_exchange_status.sql`) — an item the
  walk lacked is stored `removed` with the stated reason ("absent from Jagex's catalogue walk
  of <sweep timestamp>") and the sweep timestamp as its age, a present item `active`; a failed
  sweep writes nothing, so stored labels keep their original ages, and an item no successful
  sweep ever covered carries no status at all. The search (`GET /api/search`,
  `GET /api/search/:itemId`) and market (screener, alch, summary) item views expose it as the
  additive `exchange_status` field (`{status, reason, sweep_at}` or null). The label is about
  the EXCHANGE, not the game: it does not prove an item left the game — items can return, and
  a later sweep containing the item flips the label back to `active`. No UI badge yet: it
  waits for the design lead.
- [Jagex's official RuneScape news feed](https://secure.runescape.com/m=news/latest_news.rss)
  (RSS 2.0) fills `news_items` with each announcement's `guid` (the feed sets it equal to the
  canonical news page link), title, category, summary, link, RFC-822 publication date and
  enclosure image. `GET /api/news` serves them newest first with category and from/to date
  filters (a date-only `to` covers that whole UTC day) and pagination; `POST /api/news/harvest` re-harvests and
  `GET /api/news/harvest-status` reports progress. The startup refresh runs it when the stored
  stamp is older than the feed's own `<ttl>` (30 minutes by default). The store only
  accumulates: an announcement that drops off the feed's recent window keeps its row.
  `GET /api/news/:id/impact` measures how one stored announcement moved prices: a 7-day
  pre-window (the run-up) and a 7-day post-window (the actual move) over the app's own
  live-price archive and daily price store, ranked by absolute post-window move with item
  id breaking ties. It answers `impact_unavailable` while the post window has not elapsed
  (a Future Update) and `insufficient_coverage` with the covered range named when the
  announcement falls outside the stored history, never a fabricated figure.
- **Update warnings** — the wiki's Update index (`update` bucket, every wiki Update page back
  to 2004) harvests into `wiki_updates` (schema 024); each stored announcement joins to its
  wiki Update page by exact match on the official news post address (the feed's
  `secure.runescape.com/m=news/<slug>` and the page's `rs.runescape.com/news/<id>-<slug>` are
  the same post, matched on the shared slug — never keyword scoring), fetching and caching the
  page's rendered text politely. `GET /api/news/warnings` answers the watched (`watchlist`) and
  held (the trade log's replayed positions, never a price read) items a joined
  announcement's page mentions, newest first, each
  labelled `match` or `candidate` (short or common-word names are candidates, never asserted),
  with the announcement and the wiki Update page linked; a held or watched item whose id
  resolves in the cached catalogue matches on the catalogue's current name (the stored trade
  name may additionally match) and is labelled with it, so a holding logged under a stale
  name still warns; announcements with no joined page
  surface as unjoined, never guessed. The harvest starts on
  `POST /api/news/updates/harvest` (`GET /api/news/updates/harvest-status` reports progress)
  and the startup refresh (older than 7 days) - never on a GET. No UI yet.

`getItemMapping()` merges the sources into one item shape in
`backend/src/services/itemData.js` (`mergeItemData`): the mapping supplies everything except
price and volume. Price is the per-item `/latest` price first (cached five minutes, so it only
wins for items looked up recently; a non-positive price is treated as absent, never a quote)
and the wiki's bulk price module second; volume is `/latest`,
then the last `/last90d` point, then the bulk volume module. The item's `value` is not part of
that merge: the routes use it as the last resort for a price (`backend/src/routes/search.js`).
An item no source prices — no `/latest` entry, no catalogue price, no value — gets `price: null`
with `source: 'unknown'` from the batch price endpoint (`GET /api/prices`), never a fabricated
0 gp. When the catalogue fetch fails and nothing is cached, the negative cache answers 502
"Item data unavailable (upstream failed recently)" for the next 5 minutes instead of retrying
on every request.
`backend/test/itemData.test.js` pins this precedence.

## Development

```bash
# Lint backend, frontend, shared, scripts and the e2e suite (ESLint flat
# config at the repo root). react-hooks/set-state-in-effect is on for the
# frontend, and any warning fails.
npm install        # once, at the repo root
npm run lint

# Backend (Express + better-sqlite3) — http://127.0.0.1:3003
npm install --prefix backend
npm run dev --prefix backend       # nodemon; or: npm start --prefix backend

# Frontend (Vite + React 18) — http://127.0.0.1:5173
npm install --prefix frontend
npm run dev --prefix frontend

# Tests (backend: routes, market math, wiki parser, share codec; upstream is
# mocked, and an offline guard rejects any real outbound connection)
npm test --prefix backend

# Frontend component tests (Vitest + Testing Library, one pass)
npm test --prefix frontend

# End-to-end tests (Playwright drives the real UI against the real backend;
# it starts both servers itself, on a throwaway database, and builds the
# frontend once per run — one spec browses that built bundle served by the
# backend, as the packaged app runs it)
npx playwright install chromium   # once per machine
npm run test:e2e

# Verify seed methods against the live item catalogue
npm run verify:seeds --prefix backend

# Desktop dev (needs backend + vite running)
npm run dev:desktop
```

Useful env vars: `PORT`, `RS_CALC_HOST`, `RS_CALC_DATA_DIR` (database location),
`RS_CALC_ALLOWED_ORIGIN`, `RS_CALC_CONTACT` (upstream API contact),
`VITE_API_URL` (the backend the UI calls; unset, the dev server uses
`http://127.0.0.1:3003` and a built app calls the origin that serves the page).

### The wiki content audit (Goal 2)

The full audit reviews every wiki-sourced entry against its wiki page, about 30
entries per pull request that adds one batch file under
`backend/src/data/method-reviews/`, so batches merge without conflicts (one
file each). The ledger is the main file
(`backend/src/data/method-reviews.json`) plus that folder: the app reads the
main file, then every `*.json` batch file in the folder in file-name order,
and validates the whole before applying any of it — a duplicate identity that
spans two files fails, and one bad batch file fails the whole ledger. Batch
ownership is pinned to identityKeys, not row numbers (issue #1439): batch `n`
owns every row from just after the previous merged batch's last identityKey
through the boundary its own `batch-<n>.json` records, so a row the wiki adds
or removes mid-audit (issue #1424 restored a setup and shifted every later row
by one) moves no merged batch's rows. A batch cut before its predecessor
merges would cut the same rows twice — cut batch `n` only after batch `n-1`
has merged; batches still validate independently in any merge state. The
tooling is `backend/scripts/review-batch.js`; the ledger itself is described
under Methods above and in DOCUMENTATION.md Part A.

The fast path is `backend/scripts/review-sweep.js`, the audit's scanner. After
the step-1 harvest it sweeps every wiki-sourced row against its live wiki page
through the app's own client and politeness budget — a census of every
balanced template invocation for the six maintenance flags (`{{Obsolete}}`,
`{{Outdated}}`, `{{Cleanup}}`, `{{Under construction}}`, `{{Incomplete}}`,
`{{Rfd}}`), every balanced `{{Mmgtable}}` block for `Exclude = Yes` (all
blocks read, the #1415 tabbed-page rule; an invocation that never closes is
skipped and recorded — page, position, the opening up to a bounded length —
in the scan report and the check output, the census continuing past it, the
#1459 rule, so a malformed opening never blinds the sweep to a block below
it), the live
`Category:Obsolete money making guides` membership with its price branch
(the batch-018 precedent), and the pages the wiki answers as missing — and
emits the wrapper-shaped batch files that finish the audit, chained from the
previous merged batch's boundary and inventing nothing: every emitted file
validates exactly like a hand-written one, and rows belonging to in-flight
batch pull requests are excluded by name. `review-sweep.js check` is the
acceptance re-run: over the combined ledger, every `verified` entry must sit
on a page with no maintenance flag, no `Exclude` block, no unexplained
obsolete-category listing, and the page must still exist and be readable. One
exception, by design: a status a hand batch wrote outranks the scanner (issue
#1449) — the census still runs over the entry's page, but a mechanical
disagreement with a hand-written review is named in the check report's
`handReviewStanding` list, never a violation and never a flip; the hand
review stands until a hand review changes it — except when the entry's page
is gone or unreadable (issue #1455): the hand review was of a page that no
longer exists, so it no longer describes anything, and a vanished page
violates a hand-verified entry like any other. How the check tells a hand
review from the sweep's own verdict: every entry the scanner emits carries
`reviewer: "review-sweep"` (issue #1456), and `check` reads that field
alone — never the history notes, which stay evidence (the sweep's open with
"sweep verdict (…)"), so a hand note that opens the same way is still hand
and a sweep entry whose note is edited is still the sweep's. A hand review
that re-reviews a row the sweep owns rewrites the entry: it puts its own
reviewer in the field and appends its own history record, which is what
hands the row to the standing rule. (The sweep batches 045–162 written
before the field existed were marked by
`backend/scripts/mark-sweep-entries.js`, a mechanical rewrite through the
scanner's own file renderer — statuses, notes, histories and formatting
unchanged.) `review-sweep.js compare` is the field-by-field re-read the
sweep's "page exists, no flag" check narrowed away: over the combined
ledger it re-reads each sweep-verified **method** entry's page live through
the harvest's own Bucket client (one request per page), compares the stored
row against it field by field — page id, name, category, members flag,
stated profit, requirements, with a redirect's target named — and reports
drifted rows for a hand review, never flipping a status and writing no
ledger file (issue #1458). The hand procedure
below is the same audit one batch at a time; the scanner is how the whole
remaining list goes in one pass. One pass:

1. **Harvest by hand.** Point `RS_CALC_DATA_DIR` at a scratch directory, start the
   backend once, and let the startup refresh run the methods harvest and the
   guides sync against the live wiki (or POST `/api/methods/harvest` and
   `/api/guides/sync` yourself). Stop the server. The audit never writes the
   live data directory. (Pointing `RS_CALC_REVIEW_LEDGER` at a folder-less copy
   of the main ledger during this step keeps the harvest's ledger apply from
   marking rows reviewed, so the list below stays the full one.)
2. **Count the work.** `node backend/scripts/review-batch.js list` prints one JSON
   line per entry that still needs review (methods, their variants, recipes and
   guides — never seeds, custom methods or guide copies), ordered by kind, page
   and version, the same order on every machine.
3. **Cut a worksheet.** `node backend/scripts/review-batch.js batch <n>` prints
   batch `n` as one JSON document — when the folder already holds
   `batch-<n>.json`, exactly that file's own range (a re-key reproduces the
   batch's rows even though the list has moved); otherwise the next 30 rows
   (`--size` to change) after the previous merged batch's last identityKey.
   The worksheet carries its `afterIdentityKey` and `lastIdentityKey`; paste it
   into the batch's issue. A ledger entry that verifies a row must carry
   the row's `wikiRevisionId` fingerprint from the worksheet.
4. **Write the batch file.** The pull request adds exactly one file,
   `backend/src/data/method-reviews/batch-<n>.json` - a JSON object with an
   `entries` array holding the batch's entries in the worksheet's order, one
   entry per line, plus the worksheet's `lastIdentityKey` - and touches nothing
   else under `backend/`. A guide whose
   `Mmgtable` carries `Exclude` is `outdated` - the wiki files it under
   obsolete money-making guides. The Exclude check reads every balanced
   `{{Mmgtable}}...}}` block on the page, not only the first - a tabbed
   page's later block can carry the flag the first lacks (batch-008's
   revision, issue #1415, is the precedent). A hand review that revises an
   entry the sweep wrote puts its own reviewer in the entry's `reviewer`
   field - the field `review-sweep.js check` reads to tell its verdicts
   from hand ones - and appends its own history record.
5. **Validate, then open the pull request.**
   `node backend/scripts/review-batch.js validate backend/src/data/method-reviews/batch-<n>.json --batch <n> --shipped`
   applies the shipped ledger — the main file plus every batch file in the
   folder, the file under review included once whether or not it already sits
   in the folder — to a copy of the data directory (never the live one) and
   reports batch rows still `unreviewed`, the batch's `outdated` and
   `duplicate` rows, entries that matched no row, entries whose source
   changed since the review, and the duplicate count. Batch `n`'s rows are the
   ones between the previous merged batch's boundary and the boundary
   `batch-<n>.json` records (a file without the field — every batch merged
   before #1439 — derives it from its entries), so the report is about the
   rows the file reviews, whatever the list now looks like. A batch is
   complete when every row is reviewed; `outdated` and `duplicate` are review
   results, not failures. Exit code 1 means a row is still `unreviewed`, an
   entry matched nothing, or the ledger does not hold together (a duplicate
   identity across files, a batch file that does not parse); 2 means a usage
   error (there is no `batch-<n>.json` in the folder or by name — a batch
   validates only as its own written file; `batch <n>` is how an uncut
   batch's worksheet is seen); 0 clears it for the pull request. `validate
   <ledger-file> --batch <n>` without `--shipped` still validates one
   whole-ledger file on its own, the n-th `--size` slice of the list.

A batch worksheet cut before a fingerprint-convention change is re-keyed
against master's current writer before its pull request merges: run the
harvest and sync again on a scratch directory, confirm each page's reviewed
content is unchanged since the audit, and write the freshly recorded
`wikiRevisionId` values into the batch (batch 012's re-key, issue #1387, is
the precedent).

## Local API

The backend is a loopback-only server for this machine, and it checks who is calling
before any route runs:

- **Host** must be `127.0.0.1` or `localhost`, with any port. The packaged app moves
  off port 3003 at launch when something else holds it, and its UI follows: a built app
  calls the backend on the origin that served the page, never a fixed port. Any other
  host is refused with `403`.
- **Writes** (anything but GET, HEAD and OPTIONS) that carry an `Origin` header must come
  from the app's own origin or an allow-listed origin; `RS_CALC_ALLOWED_ORIGIN` adds one.
  Requests without `Origin` (tests, command-line tools) pass.

So a web page open in the player's browser cannot post to the local API, even though
browsers treat `127.0.0.1` as a secure address. Reads are read-only: opening an item
records the view through `POST /api/frequent_items/:itemId/view`, never through the
detail GET.

## Project layout

```
├── desktop/        # Electron main process, tray, packaging, app icon
├── backend/        # Express API
│   └── src/
│       ├── routes/     # search, prices, market, methods, guides, saved, frequent, collections, archaeology, calculators
│       ├── services/   # weirdgloop client, market store + poller, wiki client, seeds
│       ├── schema/     # numbered .sql files (modular migrations)
│       └── middleware/ # input validation (422s)
├── frontend/       # Vite + React SPA
│   └── src/
│       ├── money.js    # the one money formatter: gp, compact k/m/b, parseGp
│       ├── dateTime.js  # the one date/time formatter: en-US pinned, chart days in UTC
│       ├── components/ # shared shell and controls (MoneyInput, EmptyState, …)
│       └── pages/      # Search, Saved, Watchlist, Alerts, Frequent, Collections, Methods, Guides,
│                       # Screener, HighAlch, Calculators, MyMethods, ShareImport, Trades
└── shared/         # isomorphic method share codec (used by frontend + tests)
```

`DOCUMENTATION.md` has the full architecture breakdown and history.

## Attribution & disclaimer

This is an unofficial, fan-made app and is not affiliated with or endorsed by Jagex.

Item and price data come from the RuneScape Wiki (WeirdGloop) APIs. Content derived from the RuneScape Wiki belongs to its editors and is used under the wiki's content licence, [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/) (Creative Commons Attribution-NonCommercial-ShareAlike 3.0).

[ATTRIBUTION.md](ATTRIBUTION.md) is the copy of this page that ships inside the app, beside the executable.

## License

MIT
