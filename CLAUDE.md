# CLAUDE.md

Working instructions for coding agents in this repository. Start by reading
`.codeden/vision.md`; when this file and the vision disagree, the vision wins.

## What the app is

RuneScape Money Calc 2.0 is a Windows desktop app: an Electron shell that runs an
Express + better-sqlite3 backend in-process and serves a React 18 + Vite single-page
app. It is single-user and local-first; the only network traffic is reads of public
RuneScape data APIs. User data lives in `%APPDATA%\runescape-calc\data`
(`runescape_calc.db`), overridden by `RS_CALC_DATA_DIR`.

Features: item search, saved items, frequent items, collections, a methods engine
(built-in seeds plus wiki-harvested recipes and money-making guides), wiki guides,
market screener, high-alch table, shop deals, custom methods with share links.

## Layout

- `backend/src/index.js` - Express app: CORS allow-list, routes, 404 and error handlers, `startServer()`.
- `backend/src/routes/` - one router per API area (`search`, `prices`, `savedItems`, `frequentItems`, `collections`, `methods`, `guides`, `shops`, `market`, `trades`, `itemSources`, `calculators`).
- `backend/src/services/` - upstream clients (`weirdgloop.js`, `wiki.js`, `wikiBucket.js`, `livePrices.js`) sharing one politeness budget (`upstreamLimiter.js`); catalogue parsing and merging (`itemData.js`); market history (`marketStore.js`, `poller.js`, `backfill.js`); seeding and harvests (`methodsSeed.js`, `wikiHarvest.js`, `guideSync.js`, `wikiRefresh.js`, `shopHarvest.js`); requirement title resolution (`wikiTitles.js`).
- `backend/src/schema/` - numbered, additive `.sql` migrations (`001_core.sql` to `008_trades.sql`), applied in filename order.
- `backend/src/middleware/validate.js` - input validation helpers for write endpoints.
- `backend/src/models/database.js` - opens the database, applies the schema, `run`/`getAll`/`getOne`.
- `backend/src/data/seed-methods.json` - the built-in seed methods.
- `backend/data/` - the fallback database directory; real user data lives in `%APPDATA%\runescape-calc\data` (or `RS_CALC_DATA_DIR`).
- `backend/scripts/` - `verify-seeds.js` (checks seeds against the live item catalogue) and `resolve-seed-wikis.js` (resolves their wiki pages).
- `backend/test/` - Jest + Supertest suites, `setup.js` (throwaway `RS_CALC_DATA_DIR`), `offlineGuard.js` + `offlineGuard.setup.js` (the global offline guard: `backend/jest.config.js` runs it before every suite and rejects any real outbound connection that is not loopback, so an unstubbed upstream call fails loudly instead of reaching the network), `weirdgloopMock.js`, `livePricesMock.js`, and `fixtures/` (recorded upstream JSON plus `upgrade/`, the previous schema for the upgrade test).
- `frontend/src/pages/` - one component per page, each importing its stylesheet from `frontend/src/styles/`.
- `frontend/src/components/` - shell (`Dashboard`: the navigation grouped Market / Money making / Yours, Quick find, the footer, the page frame, a skip link), global search palette (`GlobalSearch`), `ConfirmModal` (the danger wrapper over `Modal`), `Modal` (renders into `<body>` and keeps the page behind it still), `DetailDrawer` (the shared item detail drawer the market pages compose: backdrop, dialog frame, close button, Escape and focus, stat rows, history chart; its styles are `frontend/src/styles/DetailDrawer.css`), the form controls (`FormControls`: `Field`, `TextInput`, `Select`, `Checkbox`; `size="sm"` for dense toolbars), the design-system parts (`Badge`, `Stat`, `Card`, `Panel`, `Tabs`, `ErrorState` — one shape each, no alias props), `EmptyState`, `SkeletonList`, `ItemIcon`, `WikiLink`, `WikiAttribution`, SVG `icons`, `useMultiSort`.
- `frontend/src/trendClass.js` - the one signed-number → trend-class helper (`trend-positive`/`trend-negative`/`trend-neutral`); pages import it instead of defining a local copy.
- `frontend/src/components/` (design slices 7 and 10, `docs/design/direction.md` section 6) - `PageHeader` (the direction's page header: title, one-line subtitle, licence line, actions at the right), `Section` (a page region as a `Card`, a `Panel` or the Ledger layout's flat sheet), `ItemPicker` (a search field and the catalogue's answers as the shared `DataTable`; a row or its pick button picks the item), `MethodForm` (a method's fields, editable in the editor and read-only on the import page), `ShareLinkDialog` / `ShareLinkField` (a share link as a field with a Copy action), `SkeletonStats` (loading shaped like a strip of `Stat`s); `FormControls` also exports `TextArea` and `Fieldset`, and `Field` ties its label to the control by id (never wrapping it) with optional `id`, `action` (a button beside the control, outside the label) and `meta` (a chip at the end of the label row).
- `frontend/src/gpFigure.js`, `frontend/src/sortRows.js`, `frontend/src/clipboard.js`, `frontend/src/isWikiPage.js` - the gp-figure seam the shared `Money` replaces (direction section 5), in-memory sorting by a `DataTable` sort stack with missing figures last, the clipboard helper, and the frontend's one read of `shared/wikiUrl.js`.
- `frontend/src/styles/Section.css`, `PageHeader.css`, `ItemPicker.css`, `MethodForm.css`, `SkeletonStats.css`, `gpFigure.css` - the layout of the parts above; `DataTable` takes `sortable={false}` for a table in the page's order and `rowActionLabel` / `rowActionHeader` when a row's button is not "View details"; `Modal` takes `size="lg"` (`--dialog-width-lg`, a form with tables in it).
- `frontend/src/styles/` - per-page CSS, shared styles in `index.css` (the dialog frame), the shared components and the one button family (`.ds-btn`) in `components.css`, design tokens in `tokens.css`: the only file that defines a colour, and the whole vocabulary of size, radius, shadow and duration (the surface ladder `--bg-canvas`, `--bg-page`, `--bg-primary`, `--bg-secondary`, `--bg-tertiary`, `--bg-elevated`; the sans `--font-body` / `--font-display`; `--font-mono` for every figure; `--border-control`, the one line that outlines a control at 3:1).
- `docs/design/direction.md` - the design direction (the look takes after pricecheck.gg): what is taken from it, what differs and why, the tokens, the shell, the language of each surface, the three layouts, the page plan in build order, and the rules later sessions follow (what a page may not style, how a page is composed, when `react-hooks/set-state-in-effect` is switched on).
- `frontend/src/context/ThemeContext.js` - light/dark theme persisted in `localStorage`; `frontend/src/context/LayoutContext.js` - the Cards/Ledger/Panels layout persisted in `localStorage`, applied as `data-layout` on `<html>`, with arrangement CSS in `frontend/src/styles/layouts/<layout>/` (only the default layout is eager).
- `frontend/src/api.js` - the single axios client and every backend call; its base URL comes from `frontend/src/apiBaseUrl.js` (a pure function of `import.meta.env`: `VITE_API_URL` wins, else `http://127.0.0.1:3003` in the dev server, else a relative base, because a built app is served by its own backend on whatever port it won).
- `frontend/src/mockups/` - dev-only design mockups (`Mockups.js`, `directions/`, `sampleData.js`).
- `frontend/src/dev/` - dev-only shared-component showcase (`Components.js`, its chrome in `Components.css`), served at `/components` and `/dev/components`; its form sections take part in the layout setting through `frontend/src/dev/layouts/<layout>.css`, which travels with the dev chunk only.
- `frontend/src/__tests__/` - Vitest + Testing Library component tests; their setup is `frontend/src/test/setup.js`.
- `frontend/vite.config.js` - Vite config (JSX loader for `.js` pages) and the Vitest (jsdom) config; `frontend/.env.example` lists the Vite env vars; `frontend/index.html` and `frontend/public/favicon.svg` are the entry page and favicon.
- `frontend/src/components/DataTable.js` - the shared sortable data table (built on `useMultiSort`, `SortableTh` and `SortChips`) with a table and a cards arrangement from one column list; a page may override the `--data-table-max-height` CSS variable to size the scroll container (default `70vh`); `frontend/src/dev/DataTable.js` showcases it at `/components/data-table`.
- `shared/methodCodec.js` - isomorphic `RS3M1` share-link codec, used by the frontend and tests.
- `desktop/` - Electron main process (`main.js`), tray, single instance, `link-policy.js` (a pure module that classifies a link target as internal, external or blocked; it decides which links open in the system browser and is unit-tested from the backend's Jest setup in `backend/test/desktop-link-policy.test.js`), `updater.js` (the auto-update policy around electron-updater's `autoUpdater`, which it takes as a parameter: prerelease-aware, `check()` never throws, no network until it is called; unit-tested in `backend/test/desktop-updater.test.js`), `portable-updater.js` (the portable exe's self-updater, in the same injected-collaborator shape: it reads this repository's GitHub release list, downloads the `RuneScape-Money-Calc-<version>.exe` asset beside the launcher on an explicit request, verifies its SHA-256 against the release digest, swaps the two files by rename and relaunches through a detached helper; off unless `PORTABLE_EXECUTABLE_FILE` is an absolute `.exe` path; unit-tested with fakes in `backend/test/desktop-portable-updater.test.js`), `before-pack.js`, `build-icon.js`, `assets/icon.ico`, and its own `README.md`.
- `scripts/` - root scripts, CommonJS, each keeping its pure parts (`parseArgs` and the like) exported and tested from `backend/test/`: `build-desktop.js` (the five steps of `build:desktop`, stopping at the first failure; the electron-builder publish policy is `always` when `CI_COMMIT_TAG` is set or `RS_CALC_PUBLISH=always`, else `never`), `release-notes.js` (the Markdown release notes for the pull requests merged on `origin/master`; no GitHub token), `rebuild-native.js` with `better-sqlite3-electron-probe.js` (the installed Electron loads the backend's `better-sqlite3`, or `@electron/rebuild` rebuilds it; run between `build:backend` and electron-builder) and `smoke-packaged.js` with `packaged-backend-probe.js` (starts the packaged portable exe against a scratch data folder and a free port, polls `/api/health`, stops it, and on failure starts the packaged backend on its own to name the cause; run after electron-builder).
- `ATTRIBUTION.md` - the attribution and disclaimer page every release ships beside the executable (`build.extraFiles`). It may repeat only the README's "Attribution & disclaimer" wording plus the unsigned-builds line: the wording is the owner's decision, and `backend/test/release-config.test.js` keeps the two files aligned.
- `e2e/` - Playwright specs, `server.js` (the real backend with upstream mocked), `fixtures/`, `fixtures.js`, `data-dir.js`, `ports.js` (per-run free ports, `E2E_BACKEND_PORT`/`E2E_FRONTEND_PORT` override), `global-setup.js`.
- `playwright.config.js` - Playwright config; starts the backend and Vite itself on ports probed per run (`E2E_BACKEND_PORT`/`E2E_FRONTEND_PORT` pin them) against a throwaway data directory.
- `eslint.config.js` - ESLint flat config for `backend/src`, `backend/test`, `frontend/src`, `shared` and `scripts`.
- `.github/workflows/ci.yml` - CI: backend tests, frontend tests and build, lint, end-to-end, on every pull request and push to `master`.
- `docs/audits/` - dated audit notes.

Frontend files use `.js` with JSX; `frontend/vite.config.js` routes them through the JSX loader.

## Commands

- Install (once per checkout): `npm install` at the root, `npm install --prefix backend`, `npm install --prefix frontend`. `init.sh` does all three.
- Lint (ESLint flat config at the repo root): `npm run lint`. It covers `backend/src`, `backend/test`, `frontend/src`, `shared` and `scripts`.
- Backend tests: `npm test --prefix backend` (Jest + Supertest; upstream is mocked and the database is a throwaway directory, and the offline guard in `backend/jest.config.js` rejects any real outbound connection that is not loopback — a suite without an axios or whole-service stub fails with an offline-guard error instead of calling a live API).
- Frontend component tests: `npm test --prefix frontend` (Vitest + Testing Library in jsdom, one pass). New test files stub the api module through `mockApi` from `frontend/src/test/apiMock.js` (`vi.mock('../api', async (importOriginal) => { const { mockApi } = await import('../test/apiMock'); return mockApi(await importOriginal()); })`); a bare `vi.mock('../api')` or a hand-written factory fails `apiMockGuard.test.js`.
- End-to-end tests: `npm run test:e2e` from the repo root (install the browser once with `npx playwright install chromium`). Playwright starts both servers itself.
- Seed verification against the live item catalogue: `npm run verify:seeds --prefix backend` (network call; exits 1 on any problem). `npm run resolve:wikis --prefix backend` resolves the seed wiki pages (network call).
- Backend dev / start: `npm run dev --prefix backend` (nodemon), `npm start --prefix backend`. Listens on `http://127.0.0.1:3003` (`PORT`, `RS_CALC_HOST`).
- Frontend dev / build / preview: `npm run dev --prefix frontend` (Vite on `http://127.0.0.1:5173`), `npm run build --prefix frontend`, `npm run preview --prefix frontend`.
- Desktop dev: `npm run dev:desktop` from the repo root, with the backend and Vite dev servers already running. `npm run start:desktop` runs the Electron shell without the dev flag. Builds nothing.
- Packaging: `npm run build:desktop` from the repo root runs `scripts/build-desktop.js`: `build:frontend`, `build:backend`, `rebuild:native` (the installed Electron must load the backend's `better-sqlite3`; it is rebuilt with `@electron/rebuild` only when it does not), `electron-builder --win --publish <policy>` (builds and writes `latest.yml`; the policy is `always` when `CI_COMMIT_TAG` is set or `RS_CALC_PUBLISH=always`, and `never` otherwise, so a plain build uploads nothing) and `smoke:packaged` (starts the built portable exe on a scratch data folder and a free port, waits for `/api/health`, stops it); the first failing step ends the build with its exit code. A build whose app does not start fails. Output in `dist-desktop/` (NSIS installer and portable exe); `npm run icon` regenerates `desktop/assets/icon.ico`. The package must hold every folder the shipped code requires (`desktop/`, `backend/src/`, `backend/node_modules/`, `shared/`, `frontend/dist/`: `backend/src/middleware/validate.js` requires `shared/wikiUrl`), which `backend/test/packaged-requires.test.js` checks against `build.files`. `build:backend` leaves the backend with production dependencies only, so run `npm ci --prefix backend` before the backend tests again.
- Release notes: `node scripts/release-notes.js --since <previous-release-tag>` (run `git fetch origin --tags` first, on a full clone) prints the Markdown notes for the pull requests merged on `origin/master` after the tag; with no `--since` it lists every merged pull request. It needs no GitHub token.

The end-to-end suite starts the backend through `e2e/server.js`, which mocks every upstream
call from `e2e/fixtures/` with nock and runs against a throwaway `RS_CALC_DATA_DIR`.

## Conventions

- Validate write-endpoint input with the parsers in `backend/src/middleware/validate.js` and return 422 with `{ error: { message } }`. Errors are passed to `next()` so the shared handler formats them.
- Schema changes are new, numbered, additive `.sql` files in `backend/src/schema/`; `database.js` applies every file in filename order. Never edit an applied migration. The vision lists `001`-`005` and `database.js` as protected.
- Methods with `source` of `seed`, `wiki-recipe` or `wiki-mmg` are read-only: `routes/methods.js` answers 403 on update and delete. Only `custom` methods mutate.
- Profit is computed live on each request in `routes/methods.js` from current catalogue prices (`services/weirdgloop.js` through `services/itemData.js`); it is never stored. When any entry's price is unknown, decoration answers null `profitPerIteration`/`profitPerHour` with `prices_known: false` instead of folding the unknown in as 0, and the list's null-economics sort keeps such methods last on the profit keys. The wiki's own stated profit is stored separately (`profit_per_hour_stated` on guides, `stated_profit` on methods).
- The catalogue merges in `services/itemData.js`: per-item `/latest` data first, then the wiki bulk modules, and `routes/search.js` applies the item's `value` as the last price resort. `backend/test/itemData.test.js` pins it.
- Every outbound request goes through `services/upstreamLimiter.js` (at most 5 requests per second per install). The upstream clients (`services/weirdgloop.js`, `services/wikiBucket.js`, `services/wiki.js`) send an identifying `User-Agent` (`RS_CALC_CONTACT` supplies the contact), cache responses, and retry 429s with `Retry-After` or exponential back-off. Keep that behaviour.
- The server binds `127.0.0.1` by default and uses a CORS origin allow-list (`RS_CALC_ALLOWED_ORIGIN` adds entries). Both are owner decisions.
- 500 responses return a fixed "Internal server error"; the detail is only logged server-side. Upstream failures map to 502 or 504.
- The local API guard (`backend/src/index.js`) runs before every route: `Host` must be `127.0.0.1` or `localhost` (any port), and a write carrying an `Origin` must come from the request's own origin or the CORS allow-list. Keep reads read-only: an item view is recorded by `POST /api/frequent_items/:itemId/view`, never by `GET /api/search/:itemId`, the guides list (`GET /api/guides`) never starts a wiki sync, the methods list (`GET /api/methods`) never starts a harvest, and `GET /api/shops/deals` serves stored rows without starting a harvest — wiki work starts on `POST /api/guides/sync`, `POST /api/methods/harvest`, `POST /api/shops/harvest` and in the startup refresh.
- `shared/methodCodec.js` is protected: existing `RS3M1` links must keep decoding.
- A custom method's `wiki_url` is validated by `parseWikiUrl` in `backend/src/middleware/validate.js` against `shared/wikiUrl.js` (`isWikiPageUrl`); `WikiLink` renders nothing unless the href passes the same guard.
- A page stylesheet defines layout only (columns, gaps, the order of its panels) from the `--space-*`, `--font-size-*` and `--radius-*` tokens: never a colour, a font family, a pixel font size, a radius, a shadow or a duration of its own — those are tokens in `tokens.css` — and never a table, chart, chip, badge, button or field of its own when a shared part renders it (`docs/design/direction.md`, section 4).

## Safety rules

- Tests run against throwaway databases: `backend/test/setup.js` sets `RS_CALC_DATA_DIR` to a fresh temp directory and must be called before the app is required. New test files do the same.
- Tests never call live APIs: `backend/jest.config.js` runs the offline guard (`backend/test/offlineGuard.setup.js`) before every suite, which rejects any real outbound connection that is not loopback. Suites answer upstream from their own axios or whole-service stubs (loopback stays open for supertest); never remove or route around the guard.
- Never open, modify or delete the user's real database under `%APPDATA%\runescape-calc\data` from a script or tool. To run against a database, set `RS_CALC_DATA_DIR` to a scratch directory.
- Never commit secrets, personal paths, screenshots, logs, agent artifacts or databases.
- Every behaviour change comes with tests (backend: Jest + Supertest; frontend: Vitest + Testing Library via `npm test --prefix frontend`; end-to-end: Playwright via `npm run test:e2e`; regression test for bug fixes).
- One issue, one pull request. Update the docs in the same pull request when behaviour or architecture changes.
- Protected areas and out-of-scope items are listed in `.codeden/vision.md`; changes to them go to the owner.

## Docs status

`README.md` describes the current app. In `DOCUMENTATION.md`:

- Part A describes the state at the 2.0 rebuild and may lag later changes.
- Part B is v1 history (Create React App, sql.js, ports 3000/3001) and does not describe the current code.
- CI on `master`: a run is only a regression when a job concludes `failure`; `cancelled` means superseded (the workflow never cancels in-progress `master` runs).
