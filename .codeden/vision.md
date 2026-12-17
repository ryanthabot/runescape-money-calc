# Vision

RuneScape Money Calc is a free Windows desktop app for every RuneScape 3 player: the one place that answers "what is it worth?", "how do I make money?" and "how am I doing?". It runs entirely on the player's machine and bundles live Grand Exchange prices, trustworthy money-making methods, recipe and XP calculators, market tools, personal tools and PvM drop calculators.

Two bars define quality:

- **As informative as the RuneScape Wiki.** Everything in the app links to the wiki, and nothing in the app contradicts it without saying so.
- **As beautiful, clear and broad as pricecheck.gg — and broader.** Clean, dense, calm, data-first: a polished product a stranger can use without instructions.

When a piece of work and this document disagree, this document wins. When this document proves wrong or incomplete, fix it in the same pull request.

## Goals

What the next months must deliver, in order. A later goal does not start while an earlier one still has open issues, except where noted.

1. **Foundations.** Docs that describe the app as it is (README, CLAUDE.md, DOCUMENTATION.md); frontend test setup, lint and CI on every pull request; no screenshots, logs, databases or agent artifacts tracked in git; design mockups — the four key screens (Home/Market, Item page, Methods, Portfolio) built as real pages in two or three distinct visual directions for the owner to choose from.
2. **Content truth — ends duplicate and outdated methods structurally, not by a one-off cleanup.** One canonical *method* per wiki page, with its variants (level tiers, versions, locations, members/free) folded under it. The built-in seed methods become featured pointers to canonical methods. The `guides` table and the `wiki-mmg` methods merge into one thing. Plain item-page recipes (no hourly rate) move to a separate *Recipes & XP* area keyed by output item and variant, so Methods stays strictly about making money. Wiki harvests upsert by a stable identity (game + canonical wiki page title or page id + variant) and never leave orphaned or re-numbered rows. A review ledger gives every method, variant, guide and recipe a status — `verified` (with reviewer and date), `outdated` (with reason), `duplicate` (with the method it duplicates) or `unreviewed` — and every status change is recorded. Out-of-date detection combines wiki maintenance/obsolete flags, items that no longer resolve in the item catalogue, a superseding variant on the same page, and pages that are gone or redirected. Outdated and duplicate entries are hidden with their reason and can be revealed; nothing reviewed is silently deleted. Profit is computed live from current prices with editable assumptions (the player's own actions per hour), and the wiki's stated profit is shown beside it as a cross-check. Then the **full audit**: agents review every existing entry against its wiki page, in batches small enough for one pull request each, tracked so the work can resume. This goal is complete when every visible entry is `verified` with a review date and the duplicate count shown to the user is zero. (May proceed while the owner chooses a mockup.)
3. **Wiki everywhere.** Every item, skill, quest, monster, location, guide, boss and game update mentioned anywhere in the app — tables, cards, charts, detail views, drop tables, requirements, notifications — links to its canonical page on runescape.wiki and opens in the system browser. Item links come from the official item mapping, never from guessed slugs. Every detail view carries a "View on wiki ↗" action, and wiki-derived content shows the attribution "Data from the RuneScape Wiki".
4. **Design system and rebuild.** After the owner picks a direction: extract tokens (colour, type, spacing, radii, elevation) and shared components (table, card, badge, chart, form controls, modal, tabs, empty/loading/error states), then rebuild every page on them. No new page-specific styling.
5. **Market hub.** Item pages with price and volume charts (1W, 1M, 3M, 1Y, All; high, low and volume for the range; buy limit; alch values; update history); curated price tables (per-boss drops, rares, dyes, collections); global search (Ctrl+K) across items, methods and guides.
6. **Personal tools.** Watchlist and price alerts as desktop/tray notifications; portfolio and trade log with Grand Exchange tax taken off; a flip/margin finder suited to RS3's daily guide prices.
7. **Calculators.** PvM drop calculators (value per kill and per hour); skill XP calculators (cost per XP, XP per hour).
8. **Release pipeline.** Auto-update from GitHub Releases, an attribution and disclaimer page, generated release notes.

Later, only when the owner starts it: Old School RuneScape inside the same app.

Done means: zero visible duplicate methods; every visible entry `verified` with a review date; zero broken wiki links (checked automatically); a first-time user finds a profitable method and prices an item within a minute without instructions; the app starts quickly and pages respond in well under a second on an average laptop with the full dataset.

## Target users

- **Players deciding how to spend their time** ("what pays for my levels?"). They need ranked methods they can trust, filtered by their levels and quests, with honest assumptions.
- **Traders and merchants.** They need fast item pages, charts, a watchlist, alerts and a portfolio that shows what they actually kept.
- **PvMers.** They need drop tables priced live, and what a kill is worth.
- **Everyone, on an average laptop.** Fast, obvious and calm; light and dark themes; keyboard-friendly; no manual needed.

## Principles

- **Small, well-tested changes.** One issue, one pull request. Follow the surrounding code. Every behaviour change brings its tests.
- **One truth.** Every real-world thing exists once: an item, a method, a guide, a recipe. Tiers, versions and older revisions are variants folded under their parent, never separate entries that look like duplicates.
- **The wiki is the reference.** Wiki-derived content is attributed, links back to its source page and is refreshed from the wiki. When the app and the wiki disagree, the app shows both and says which is which.
- **Local-first and private.** All user data stays on the machine (`%APPDATA%\runescape-calc`). The only network traffic is polite, cached reads of public game-data APIs.
- **Honest numbers.** Every figure is labelled with what it is — live-computed, wiki-stated or user-entered — and what it assumes (hourly rate, price date). Never fake precision, never silently stale data.
- **Trusted over exhaustive.** A thousand verified methods beat ten thousand unreviewed ones. Content ships verified, or ships flagged unreviewed and out of the way.
- **Beautiful and fast.** One design system, shared components, no page-by-page styling. The bar is pricecheck.gg: neutral surfaces, strong typographic hierarchy, dense but breathable tables, tabular numerals, consistent money formatting (gp, with k/M/B abbreviations where appropriate), colour used only for meaning (profit green, loss red, RuneScape gold accent). Keep the gold accent, light and dark themes with equal polish, WCAG AA contrast, full keyboard navigation, layouts that work down to tablet width, and SVG icons (never emoji). One shared chart component for price and volume. Every state is designed: loading skeletons, empty states that teach the next action, error states that explain and offer a retry.
- **Stable identities.** A method, guide or recipe keeps the same identity across harvests. Share links that were already published keep working.
- **Ready for a second game.** All game-specific data access (item catalogue, price history, wiki harvest, shops) sits behind one adapter interface per game, and wiki-derived tables carry a game key. No Old School RuneScape code until the owner starts that work.
- **Docs stay true.** The pull request that changes behaviour or architecture updates the docs in the same pull request.
- **Polite upstream citizens.** Identify with a contact User-Agent, cache aggressively, honour 429 and Retry-After with back-off, never burst.

## Out of scope

The factory must never propose:

- A hosted web app, accounts, servers, or sync between devices.
- Ads, monetisation, paid tiers, selling or sharing user data, or telemetry that leaves the machine.
- Gameplay automation, bots, anything that touches the game client, or real-money-trading features.
- Old School RuneScape features or data (until the owner starts that work).
- Rewrites or migrations of the stack (TypeScript, another framework, another database), or renaming the product.
- Changing what existing `RS3M1` share links mean, or breaking their decoding.
- Deleting or reshaping user data irreversibly, including destructive database migrations.
- Undocumented, private or scraped game APIs, or anything the wiki's or the data providers' terms forbid.
- A Discord bot, browser extension or mobile app.

## Quality bar

A pull request is mergeable only when all of this holds:

- **Every behaviour change comes with tests.** Backend with Jest and Supertest; frontend with component tests plus end-to-end tests for the key flows (search → save → collection; methods list → detail → share link round trip; portfolio). Bug fixes come with a regression test.
- **CI is green before merge:** tests, lint and the frontend build.
- The app still launches and the core flows still work.
- Existing user data (saved items, frequent items, collections, custom methods, settings) and every share link survive. New migrations are numbered, additive files; a test proves that upgrading from the previous schema keeps the data.
- UI changes attach light and dark screenshots, use the shared components and design tokens, keep WCAG AA contrast and keyboard access, and add no page-specific styling once the design system exists.
- Numbers are labelled with their kind and assumptions; money formatting and profit/loss colours are consistent.
- Docs are updated in the same pull request when behaviour or architecture changes.
- No secrets, personal paths, large binaries or agent artifacts in git. Upstream requests keep their identification, caching and back-off, covered by tests.
- Performance holds: pages respond in well under a second on the full dataset, long tables are virtualised, and the tray poller is never blocked.

Releases:

- Semantic versioning. A release is cut when a milestone's pull requests are merged and CI is green, at most one per day; the owner can trigger one at any time.
- Each release ships the portable exe and the installer, release notes generated from the merged pull requests, the attribution and disclaimer page, and a README note that builds are unsigned until the owner provides a certificate.
- Never publish a release with failing checks or a known data-loss defect.

## Protected areas

Paths the factory never merges itself; changes to them go to the owner:

- `backend/src/models/database.js` — database open settings and the migration runner.
- `backend/src/schema/001_core.sql` — applied migration, immutable.
- `backend/src/schema/002_market.sql` — applied migration, immutable.
- `backend/src/schema/003_methods.sql` — applied migration, immutable.
- `backend/src/schema/004_guides.sql` — applied migration, immutable.
- `backend/src/schema/005_wiki_harvest.sql` — applied migration, immutable.
- `shared/methodCodec.js` — published share links must decode forever.
- `desktop/main.js` — local server binding, single instance and tray lifecycle.
- `.github/workflows/**` — the CI definition.
- `.codeden/**` — this vision and the project's checks.
- `LICENSE`

Topics that always need the owner's decision, wherever the code lives:

- Anything irreversible to user data: destructive migrations, deleting or rewriting saved user content.
- The share-link format or its compatibility.
- Secrets, credentials, API keys and code-signing certificates.
- New external services, accounts or paid resources, and anything that sends user data off the machine.
- The server's loopback binding and CORS allow-list.
- The licence, legal pages, attribution wording and monetisation.
- Starting Old School RuneScape work.
- Publishing a release outside the release policy.
