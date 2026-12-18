# Desktop shell (Electron)

Single process runs the Express backend (`backend/src/index.js`, in-process)
and serves the built React UI from `frontend/dist`. Closing the window hides
the app to the system tray — the backend keeps running; quit from the tray
menu. Database lives at `%APPDATA%/runescape-calc/data/`.

## Dev workflow

`npm run dev:desktop` builds nothing — start the two dev servers yourself
first:

```
# terminal 1 — API on 127.0.0.1:3003
cd backend && npm run dev
# terminal 2 — Vite on 127.0.0.1:5173
cd frontend && npm run dev
# terminal 3 — repo root (one-time: npm install)
npm run dev:desktop
```

`dev:desktop` sets `RS_CALC_DEV=1` so Electron loads the Vite dev URL
(`VITE_DEV_URL` overrides the default `http://127.0.0.1:5173`) instead of
`frontend/dist`. Electron still starts its own in-process backend; since
terminal 1 already holds port 3003, it retries on an ephemeral port — that
fallback is expected in dev. The packaged UI follows whichever port the
backend wins: a built app calls the backend on the origin that served the page
(`frontend/src/apiBaseUrl.js` resolves to a relative base unless `VITE_API_URL`
is set), never a fixed port. Only the dev server, which serves the page from
5173, defaults to `http://127.0.0.1:3003`.

## Production build

```bash
npm run build:desktop
```

`scripts/build-desktop.js` runs five steps, each only when the one before it
succeeded; the first failure ends the build with that step's exit code:

1. `build:frontend` — frontend build (`npm ci` + `vite build`).
2. `build:backend` — backend production deps (`npm ci --omit=dev`).
3. `rebuild:native` — `scripts/rebuild-native.js` makes sure
   `backend/node_modules/better-sqlite3` loads inside the installed Electron.
   The backend runs in-process, so Electron's own Node loads the module, and a
   binary compiled for plain Node's ABI fails there with `NODE_MODULE_VERSION`
   (Node 24 reports 137, Electron 44 reports 149). `better-sqlite3` 13 ships a
   Node-API binary in its npm package (`prebuilds/<platform>-<arch>.node`);
   Node-API is ABI-stable, so that file loads in both. The script therefore
   checks first — it starts the installed Electron on
   `scripts/better-sqlite3-electron-probe.js` (require the module, `SELECT 1`;
   with a scratch Chromium profile, so the build writes nothing to
   `%APPDATA%`) — and runs `@electron/rebuild` (`better-sqlite3` only, forced) only when that
   check fails, then checks again. `npm run rebuild:native -- --force` rebuilds
   regardless; `-- --dry-run` prints the options and command it would use.
4. `electron-builder --win --publish <policy>` — packages the two executables
   and writes `latest.yml`. It is the root dependency's binary, started
   through npm: `npm exec -- electron-builder --win --publish <policy>`. The
   policy comes from the environment: `always`
   when `CI_COMMIT_TAG` is set (the release workflow runs on a tag) or
   `RS_CALC_PUBLISH` is `always`, and `never` otherwise. It is always stated,
   because with a `publish` block in the configuration an unflagged
   electron-builder 26 uploads on its own whenever it finds a release tag or
   runs on a CI machine (there it would create a draft release): a plain
   build has to say `never` as much as a release has to say `always`.
   Everything else in the environment — `EP_DRAFT`, the tokens — passes
   through to electron-builder untouched. `npm run build:desktop -- --dry-run`
   prints the policy and the five commands without running them.
5. `smoke:packaged` — `scripts/smoke-packaged.js` starts the portable exe from
   `dist-desktop/` and polls `http://127.0.0.1:<port>/api/health` until it
   answers 200 (90 seconds). The app gets a scratch `RS_CALC_DATA_DIR` and a
   Chromium profile under the system temp folder — never `%APPDATA%` — and a
   free `RS_CALC_PORT`; the profile gives this copy a single-instance lock of
   its own, so it runs beside the user's own copy. It is then stopped by
   ending the process on that port, which lets the portable unpacker remove
   its files and exit. A build whose app does not start fails here, and the
   report names the cause: the packaged backend is started once more under
   the installed Electron, straight from the built archive
   (`scripts/packaged-backend-probe.js`), because the shell itself reports a
   backend that cannot start only in a dialog.
   `npm run smoke:packaged -- --dist <dir> --timeout <seconds>` overrides the
   defaults.

Output in `dist-desktop/`: the NSIS installer (`RuneScape Money Calc Setup
<version>.exe`) with its `.blockmap`, the portable single exe
(`RuneScape Money Calc <version>.exe`), `latest.yml` (the update feed) and
`win-unpacked/`, the unpacked app both are made from. In it,
`ATTRIBUTION.md` sits beside the executable (`build.extraFiles`) and
`resources/app-update.yml` tells `electron-updater` where the feed is.

What goes into the app is `build.files`: `desktop/`, `backend/src/`,
`backend/node_modules/`, `shared/` and `frontend/dist/`. The backend requires
`shared/wikiUrl`, so a package without `shared/` fails at launch — as every
build did from #98 until the smoke test caught it.
`backend/test/packaged-requires.test.js` checks every `require` in the
shipped code against `build.files` without building.

Two things to know:

- `build:backend` installs the backend's production dependencies only, so
  the backend tests need `npm ci --prefix backend` again afterwards.
- If electron-builder stops with `EBUSY ... unlink ...\win-unpacked\resources\app.asar`,
  a program is holding the previous build's archive open (an Electron-based
  tool that has listed it keeps it open until it exits). Build to another
  folder with `--config.directories.output=<dir>`, or close that program.

## Icon

`desktop/assets/icon.ico` is committed — builds do not regenerate it. To
regenerate (rarely needed): `npm run icon`, which hand-encodes a 256x256
gold-coin PNG and wraps it into the .ico with `png-to-ico`.
