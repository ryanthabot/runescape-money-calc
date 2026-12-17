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
- `backend/src/routes/` - one router per API area (`search`, `prices`, `savedItems`, `frequentItems`, `collections`, `methods`, `guides`, `shops`, `market`).
- `backend/src/services/` - upstream clients (`weirdgloop`, `wiki`, `wikiBucket`), market history (`marketStore`, `poller`, `backfill`), seeding and harvests (`methodsSeed`, `wikiHarvest`, `shopHarvest`).
- `backend/src/schema/` - numbered `.sql` files (`001_core.sql` to `006_wiki_identity.sql`).
- `backend/src/middleware/validate.js` - input validation helpers for write endpoints.
- `backend/src/models/database.js` - opens the database, applies the schema, `run`/`getAll`/`getOne`.
- `backend/src/data/seed-methods.json` - the built-in seed methods.
- `backend/test/` - Jest + Supertest tests, `setup.js`, `weirdgloopMock.js`.
- `frontend/src/pages/` - one component per page, each importing its own stylesheet.
- `frontend/src/components/` - shell (`Dashboard`), global search palette (`GlobalSearch`), `ConfirmModal`, `EmptyState`, `SkeletonList`, `ItemIcon`, SVG `icons`, `useMultiSort`.
- `frontend/src/context/ThemeContext.js` - light/dark theme persisted in `localStorage`.
- `frontend/src/api.js` - the single axios client and every backend call.
- `shared/methodCodec.js` - isomorphic `RS3M1` share-link codec, used by the frontend and tests.
- `desktop/` - Electron main process (`main.js`), tray, single instance, icon, `before-pack.js`, and `link-policy.js`, a pure module that classifies a link target as internal, external or blocked (it decides which links open in the system browser; unit-tested from the backend's Jest setup in `backend/test/desktop-link-policy.test.js`).

Frontend files use `.js` with JSX; `frontend/vite.config.js` routes them through the JSX loader.

## Commands

- Lint (ESLint flat config at the repo root): `npm run lint` after `npm install` at the root. It covers `backend/src`, `backend/test`, `frontend/src` and `shared`.
- Backend tests: `npm test --prefix backend` (202 Jest + Supertest tests).
- Seed verification against the live item dump: `npm run verify:seeds --prefix backend` (network call; exits 1 on any problem).
- Backend dev / start: `npm run dev --prefix backend` (nodemon), `npm start --prefix backend`. Listens on `http://127.0.0.1:3003` (`PORT`, `RS_CALC_HOST`).
- Frontend dev / build: `npm run dev --prefix frontend` (Vite on `127.0.0.1:5173`), `npm run build --prefix frontend`.
- Desktop dev: `npm run dev:desktop` from the repo root, with the backend and Vite dev servers already running. Builds nothing.
- Packaging: `npm run build:desktop` from the repo root; output in `dist-desktop/` (NSIS installer and portable exe).

Frontend component tests run with Vitest + Testing Library in jsdom: `npm test --prefix frontend` (config lives in `frontend/vite.config.js`, setup in `frontend/src/test/setup.js`).

End-to-end tests run with Playwright: `npm run test:e2e` from the repo root (install the browser once with `npx playwright install chromium`). `playwright.config.js` starts the Vite dev server and the real backend through `e2e/server.js`, which mocks every upstream call from `e2e/fixtures/` with nock and runs against a throwaway `RS_CALC_DATA_DIR`.

## Conventions

- Validate write-endpoint input with the parsers in `backend/src/middleware/validate.js` and return 422 with `{ error: { message } }`. Errors are passed to `next()` so the shared handler formats them.
- Schema changes are new, numbered, additive `.sql` files in `backend/src/schema/`; `database.js` applies every file in filename order. Never edit an applied migration. The vision lists `001`-`005` and `database.js` as protected.
- Methods with `source` of `seed`, `wiki-recipe` or `wiki-mmg` are read-only: `routes/methods.js` answers 403 on update and delete. Only `custom` methods mutate.
- Profit is computed live on each request in `routes/methods.js` from the item dump; it is never stored. The wiki's own stated profit is stored separately (`profit_per_hour_stated` on guides, `stated_profit` on methods).
- The upstream clients (`services/weirdgloop.js`, `services/wikiBucket.js`, `services/wiki.js`) send an identifying `User-Agent` (`RS_CALC_CONTACT` supplies the contact), cache responses, and retry 429s with `Retry-After` or exponential back-off. Keep that behaviour.
- The server binds `127.0.0.1` by default and uses a CORS origin allow-list (`RS_CALC_ALLOWED_ORIGIN` adds entries). Both are owner decisions.
- 500 responses return a fixed "Internal server error"; the detail is only logged server-side. Upstream failures map to 502 or 504.
- The local API guard (`backend/src/index.js`) runs before every route: `Host` must be `127.0.0.1` or `localhost` (any port), and a write carrying an `Origin` must come from the request's own origin or the CORS allow-list. Keep reads read-only: an item view is recorded by `POST /api/frequent_items/:itemId/view`, never by `GET /api/search/:itemId`.
- `shared/methodCodec.js` is protected: existing `RS3M1` links must keep decoding.

## Safety rules

- Tests run against throwaway databases: `backend/test/setup.js` sets `RS_CALC_DATA_DIR` to a fresh temp directory and must be called before the app is required. New test files do the same.
- Never open, modify or delete the user's real database under `%APPDATA%\runescape-calc\data` from a script or tool. To run against a database, set `RS_CALC_DATA_DIR` to a scratch directory.
- Never commit secrets, personal paths, screenshots, logs, agent artifacts or databases.
- Every behaviour change comes with tests (backend: Jest + Supertest; frontend: Vitest + Testing Library via `npm test --prefix frontend`; regression test for bug fixes).
- One issue, one pull request. Update the docs in the same pull request when behaviour or architecture changes.
- Protected areas and out-of-scope items are listed in `.codeden/vision.md`; changes to them go to the owner.

## Docs status

`README.md` and `DOCUMENTATION.md` partly describe older states and are being brought up to date (Goal 1 in the vision). Known stale claims:

- "155 backend tests" (README, DOCUMENTATION Part A): the suite now has 202.
- "25 built-in skilling methods" (README, DOCUMENTATION Part A): correct for `seed-methods.json` only; the Methods list also shows wiki-harvested methods, so the visible count is higher and changes with harvests.
- DOCUMENTATION Part A describes the state at the 2.0 rebuild and may lag later changes.
- DOCUMENTATION Part B is v1 history (Create React App, sql.js, ports 3000/3001) and does not describe the current code.
- `init.sh` prints old ports (3000/3001) and a `npm start` for the frontend that does not exist.
