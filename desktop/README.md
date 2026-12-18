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

## Auto-update

`desktop/updater.js` is the shell's update policy, around
[electron-updater](https://www.electron.build/auto-update.html). It is a plain
module — it imports neither Electron nor `electron-updater` — so it is
unit-tested from the backend's Jest setup with a fake `autoUpdater`
(`backend/test/desktop-updater.test.js`). Nothing uses it yet: wiring it into
`desktop/main.js` is a protected-area change that follows.

### The contract

```js
const updater = createUpdater({
  autoUpdater, // required: electron-updater's `autoUpdater`
  version,     // required: the running version, app.getVersion()
  log,         // optional: { info, warn, error }; defaults to console
  notify,      // optional: ({ type, version, title, body }) => void
  onChange     // optional: (state) => void
});
```

| Member | Behaviour |
|---|---|
| `check()` | Asks the feed for a newer version and starts downloading when there is one. Returns a promise that **always resolves**, to `updater.state`. A failed check — offline, GitHub down, a bad feed — is logged and the app carries on. |
| `quitAndInstall()` | Installs the downloaded update and relaunches the app. Returns `false` unless an update is ready. The wiring calls it only for an explicit **Restart to update**; the module never calls it by itself. |
| `state` | `{ status, version, updateVersion, error }`, with `status` one of `idle`, `checking`, `downloading`, `ready`, `up-to-date` and `error`. |

Creating the module only configures `autoUpdater` and attaches its
listeners; there is no network activity until `check()`. The configuration:
`autoDownload` on, `autoInstallOnAppQuit` on, `allowPrerelease` from the
running version (below), `disableWebInstaller` on (the app ships as a full
installer, never `nsis-web`), and the given logger, so electron-updater's own
lines join the module's. Nothing this module does can throw, whatever its
logger and its callbacks do.

### How an update reaches the player

1. The wiring calls `check()`, typically once the window is up.
2. A newer version is found. It downloads in the background and `notify`
   receives `{ type: 'downloading', title: 'A new version is downloading', … }`.
3. The download is complete and verified. `state.status` becomes `ready` —
   the tray adds its **Restart to update** item from `onChange` — and `notify`
   receives `{ type: 'ready', title: 'Restart to update', … }`.
4. The update installs by itself when the app next quits normally: on the
   `quit` event with exit code 0, electron-updater starts the installer
   silently. `desktop/main.js` ends its quit path with `app.exit(0)`, which
   emits `quit` (it skips `before-quit` and `will-quit`), so that path
   counts. Choosing **Restart to update** installs at once and relaunches.

Each notification is shown once per version and app run: a later check that
finds the same version again says nothing new. A failed check after a download
is ready changes nothing — the update stays ready to install.

### The feed

The feed is this repository's GitHub Releases, and nothing else:

- At build time electron-builder writes `resources/app-update.yml` into the
  app (`provider: github`, `owner`, `repo`), detected from the checkout's git
  remote: the root `package.json` has neither a `repository` field nor a
  `publish` block. A release build needs that remote, as `actions/checkout`
  sets it up, or an explicit `publish` block.
- `npm run build:desktop` writes `latest.yml` beside the installer in
  `dist-desktop/`: the version, the installer's file name, size and SHA-512,
  and the release date. Publishing uploads it, with the installer and its
  `.blockmap` (for differential downloads), to the GitHub release of the
  version's tag.
- A check reads the public release list
  (`github.com/ryanthabot/runescape-money-calc/releases.atom`), fetches
  `latest.yml` from the release it picks, and downloads the installer that
  file names from the same release, checking its SHA-512.
- The portable `.exe` is not in `latest.yml`: electron-builder lists the NSIS
  installer only. A portable copy therefore has no feed of its own — were it
  to check, it would download and run the installer. The portable launcher
  sets `PORTABLE_EXECUTABLE_DIR`, which the wiring can test to skip checks
  there.
- An unpackaged app (`npm run dev:desktop`) does not check at all:
  electron-updater answers `null` without touching the network.
- Builds are unsigned until the owner provides a certificate, so for now an
  update is verified by its checksum, not by a publisher signature.

The module sends nothing itself. electron-updater's requests carry what GitHub
needs to serve them, plus one header of its own on its feed requests,
`x-user-staging-id`: a random id generated on the machine and kept as
`.updaterId` in Electron's user data folder. It exists for staged roll-outs,
which this repository does not use.

### Prereleases and the beta line

`allowPrerelease` is on only when the running version has a prerelease part —
`2.0.0-beta.1` has one, `2.0.0` has not — which is also electron-updater's
own default. The running version is the root `package.json`'s `version`, the
one `app.getVersion()` returns in the packaged app, so a beta is published
with it set to `2.0.0-beta.x`. With the GitHub provider that gives two
channels:

| Running | Follows | Never gets |
|---|---|---|
| `2.0.0-beta.x` | The newest release in the release list that is a release or a beta: `2.0.0-beta.2`, `2.0.1-beta.1`, and `2.0.0` itself once it ships, because a release sorts above its betas | Alpha builds (`2.0.0-alpha.1`) and anything older than what is running |
| `2.0.0` | GitHub's *Latest* release, which skips pre-releases | Beta builds |

So the first beta is updated by every later build, and a stable build never
steps onto the beta line. A beta may carry GitHub's *pre-release* flag: the
beta client reads the release list either way, and a stable client never sees
it — unless a beta is marked as the repository's *Latest* release, so never
mark one. For GitHub every release, beta or not, carries the same
`latest.yml` (a beta client that picks a beta asks for `beta.yml` first and
falls back to `latest.yml`), which is how electron-builder writes it. Three
things the release workflow must see to:

- **Publish the release; do not leave a draft.** electron-builder creates
  GitHub releases as drafts by default (a `publish` block with
  `releaseType: "release"` or `draft: false` changes that), and a draft is
  absent from the release list the updater reads.
- **Tag with the version.** The tag must be the semantic version,
  `v2.0.0-beta.2` or `2.0.0-beta.2`; in the beta list a tag that is not one is
  skipped.
- **Keep `latest.yml` in the release**, beside the installer: a release
  without it fails every check with `ERR_UPDATER_CHANNEL_FILE_NOT_FOUND`.

### Left to the wiring

The protected-area pull request that wires the module into `desktop/main.js`
decides when to check (at startup, and on what timer), how a notification is
shown (`notifyFirstHide()` there has the `Notification`-or-tray-balloon
pattern), and whether the portable build checks at all.

## Icon

`desktop/assets/icon.ico` is committed — builds do not regenerate it. To
regenerate (rarely needed): `npm run icon`, which hand-encodes a 256x256
gold-coin PNG and wraps it into the .ico with `png-to-ico`.
