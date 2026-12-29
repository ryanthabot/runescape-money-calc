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

Output in `dist-desktop/`: the NSIS installer
(`RuneScape-Money-Calc-Setup-<version>.exe`) with its `.blockmap`, the
portable single exe (`RuneScape-Money-Calc-<version>.exe`), `latest.yml` (the
update feed) and `win-unpacked/`, the unpacked app both are made from. In it,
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
[electron-updater](https://www.electron.build/auto-update.html), for the
installed app. It is a plain module — it imports neither Electron nor
`electron-updater` — so it is unit-tested from the backend's Jest setup with
a fake `autoUpdater` (`backend/test/desktop-updater.test.js`). The wiring is
in `desktop/main.js` (a protected area): it checks at startup and from the
tray menu. The portable exe has an updater of its own, below.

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
  installer only, so the installed app's updater cannot update the portable
  file — were it to check, it would download and run the installer. The
  portable launcher sets `PORTABLE_EXECUTABLE_DIR` and
  `PORTABLE_EXECUTABLE_FILE`, and the portable app updates itself through
  `desktop/portable-updater.js` (below).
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
  absent from the release list the updater reads. Expect more than one:
  electron-builder 26 runs one GitHub publisher per target (`nsis`, then
  `portable`) and the two race, each seeing no release for the tag and
  creating its own draft with the assets split between them. The release
  workflow's Publish step (`scripts/publish-release.js`) expects those
  drafts: it keeps the one holding the installer, the portable exe and
  `latest.yml`, uploads any asset that landed on another draft from the
  built `dist-desktop/`, discards the other drafts, and publishes the
  survivor by its release id — never by tag, which cannot be trusted while
  two releases carry it — and then fails the run if what is public lacks
  any of those assets.
- **Tag with the version.** The tag must be the semantic version,
  `v2.0.0-beta.2` or `2.0.0-beta.2`; in the beta list a tag that is not one is
  skipped.
- **Keep `latest.yml` in the release**, beside the installer: a release
  without it fails every check with `ERR_UPDATER_CHANNEL_FILE_NOT_FOUND`.
- **Ship the portable asset under its exact matcher name**,
  `RuneScape-Money-Calc-<version>.exe` (where `<version>` is the release's
  semantic version, e.g. `2.0.0-beta.2`): `portable-updater.js` only takes a
  release that carries an asset whose name equals that string
  (`assetNameFor`/`findAsset`), and a release without one is skipped entirely.
- **Publish a SHA-256 digest for that asset** in the release's `digest`
  field as `sha256:<hex>`: the portable updater refuses to download or swap
  without it, and a mismatched or missing digest deletes the download and
  leaves the launcher untouched. The size must match too.

### Left to the wiring

The wiring in `desktop/main.js` (a protected area) decides which of the two
updaters runs — the installed one, or the portable one when
`PORTABLE_EXECUTABLE_FILE` is set — and how a notification is shown
(`notifyFirstHide()` there has the `Notification`-or-tray-balloon pattern).
Checks run once at launch (installer line at `main.js:237`, portable line at
`main.js:260`) and again on the tray's explicit "Check for updates"
(`main.js:83`); there is no periodic timer. `PORTABLE_EXECUTABLE_DIR` alone
turns updates off for that build.

## The portable app updates itself

The portable exe is one file the player puts anywhere, so it replaces itself:
`desktop/portable-updater.js`. Like `updater.js` it is a plain module — no
Electron, no electron-updater — that takes its collaborators as parameters
(`fetch`, the file system and `spawn` included), so it is unit-tested from
the backend's Jest setup with fakes for all three
(`backend/test/desktop-portable-updater.test.js`); nothing in those tests
starts a process. Its wiring is in `desktop/main.js` (a protected area).

### How the portable file works

The portable exe is an NSIS launcher (`app-builder-lib`'s `portable.nsi`). It
unpacks the app under `%TEMP%` and runs it from there, so the running
`process.execPath` is not the player's file. The launcher puts two variables
in the environment: `PORTABLE_EXECUTABLE_FILE`, the player's file, and
`PORTABLE_EXECUTABLE_DIR`, its folder.

### The contract

```js
const updater = createPortableUpdater({
  currentVersion, // required: the running version, app.getVersion()
  launcherPath,   // required: PORTABLE_EXECUTABLE_FILE
  log,            // optional: { info, warn, error }; defaults to console
  notify,         // optional: ({ type, version, title, body, url }) => void
  onChange,       // optional: (state) => void
});
```

| Member | Behaviour |
|---|---|
| `cleanup()` | At start: removes a leftover `<launcher>.old` and an unfinished `<launcher>.download`, best-effort. Never throws. |
| `check()` | Reads the release list and puts the newest usable release on offer. Returns a promise that **always resolves**, to `updater.state`. At most one check every four hours per app run; `check({ force: true })` is the tray's explicit **Check for updates**. |
| `download()` | Downloads the release on offer into the launcher's folder and verifies it. **Always resolves.** The wiring calls it only for an explicit **Download update**. |
| `swap()` | Replaces the launcher with the verified download and starts the helper that relaunches the app; `swap({ restart: false })` replaces it and starts nothing, for a plain quit. Returns `true` when the swap happened, and the wiring quits the app then. Synchronous, so `before-quit` can call it. |
| `state` | `{ status, version, updateVersion, error, releaseUrl }`, with `status` one of `idle`, `checking`, `available`, `downloading`, `ready`, `swapped`, `up-to-date` and `error`. |

The tray shows **Download update** while the status is `available` and
**Restart to update** while it is `ready`. Without a semantic
`currentVersion`, without an absolute `launcherPath` ending in `.exe`
(`isSafeLauncherPath` is exported for the wiring) or without `fetch`, the
updater is off: every method is a logged no-op. Creating it touches nothing.

### What counts as an update

`check()` reads
`https://api.github.com/repos/ryanthabot/runescape-money-calc/releases?per_page=20`
— the owner and the repository are constants, never configuration — with
`Accept: application/vnd.github+json` and the User-Agent
`RuneScape-Money-Calc/<version> (https://github.com/ryanthabot/runescape-money-calc)`.
A release is taken when it is published (never a draft), newer than the
running version by semantic version precedence, and carries an asset named
`RuneScape-Money-Calc-<version>.exe`; the newest such release wins, whatever
the list order. A prerelease build (`2.0.0-beta.1`) takes prereleases and
finals — a final sorts above its own betas — and a final build takes finals
only.

### What is verified

Nothing downloads until the player asks. `download()` then fetches
`https://api.github.com/repos/ryanthabot/runescape-money-calc/releases/assets/<id>`
with `Accept: application/octet-stream` — GitHub answers with a redirect to a
storage host — following redirects by hand, so only `https` is ever followed.
The bytes stream into `<launcher>.download` in the launcher's own folder (the
same volume, so the swap is a rename) while their SHA-256 is computed, and it
must equal the `digest` the release lists for the asset (`sha256:<hex>`); the
size must match too. No digest, a malformed digest, a different digest or a
different size: the file is deleted, the tray keeps **Download update**, and
a notification says what happened. Nothing is ever run or swapped unverified.
A download that fails on the way, or delivers nothing for a minute, is
deleted the same way.

### The swap

Windows lets a running program be renamed but not overwritten, so the swap is
two renames, made only while the app is about to exit:

1. The launcher is renamed to `<launcher>.old`.
2. The verified download is renamed into the launcher's name — the name the
   player gave the file, whatever the version in it.
3. Unless `restart` is false, a detached helper is started:
   `cmd.exe /d /s /c "ping -n 3 127.0.0.1 >nul & start "" "<launcher>""`,
   with no stdio and a hidden window: a grace period of about two seconds —
   `desktop/main.js` forces `app.exit(0)` 1.5 seconds after `will-quit` —
   then the new file, once. (`ping`, not `timeout`: `timeout` exits at once
   when its standard input is redirected, as it is in a process with no
   console.)

Every failure leaves the current file as it was and is logged. If the
launcher cannot be renamed, the download is removed and nothing else changes.
If the download cannot be moved into place, the launcher gets its name back.
If the helper cannot be started, both files are put back and the verified
download waits for a retry. The next start's `cleanup()` removes the `.old`
file.

**A folder that cannot be written to.** Creating the download file is the
write test. Where that fails — a read-only folder, a write-protected stick,
a full disk — nothing is downloaded, a notification says a new version is
available and gives the release page, the tray keeps **Download update**, and
the swap is never attempted.

### What needs a real build

The tests replace `fetch`, the file system and `spawn` with fakes, so they
cannot show the real renames of a running launcher on Windows, the helper's
real `cmd.exe` run, or a download against GitHub's asset redirect. The first
release built with the wiring should be tried by hand: **Download update**
and **Restart to update** from the tray of the previous portable build, then
confirm the new version runs and the `.old` file is gone at the next start.

## Price alerts

When an alert the player armed fires, the backend hands it to the shell
through `priceAlerts.onFired`, and the wiring in `desktop/main.js` (a
protected area) subscribes once the backend is up, through the
`createAlertNotifier` factory there — an injected-collaborator module in the
shape `updater.js` uses, unit-tested with fakes from the backend's Jest setup
(`backend/test/desktop-alerts.test.js`). A fired alert becomes one desktop
notification per run — `Price alert: <item>`, the rule in words with its
figures (`Above 150,000 gp — now 151,020 gp`) — and, where the platform has
one (`tray.displayBalloon`, Windows), one tray balloon with the same text;
the tray tooltip carries a `(1 alert)`-style count until the window is next
shown. Clicking the notification or the balloon shows and focuses the window,
as the tray click does; navigating to the item is the Alerts page's job. The
notified ids are kept for the run, so a listener re-registration cannot
repeat one, and nothing is written to disk. The notifications setting is a
collaborator of the factory (`notificationsEnabled`): the app's settings live
in the renderer's localStorage and no backend settings route exists, so the
wiring answers on until a settings read the main process can reach exists —
the alerts still fire and are listed either way.

## Offer reader capture (the desktop half)

The offer reader turns an open Grand Exchange offer on screen into a
trade-log entry. The parse half lives in the backend (`POST /api/trades/offer-reader`,
see DOCUMENTATION.md Part A); this is the desktop capture half that feeds it.
Three files, each with one job:

- `desktop/preload.js` — the bridge, a protected path (`desktop/preload*.js`).
  It exposes exactly one thing to the app window:
  `window.rsDesktop.captureOfferScreens`. The window keeps
  `contextIsolation: true` and `nodeIntegration: false`; the renderer gets
  the one function, never `ipcRenderer`.
- `desktop/offer-capture.js` — the capture module, in the
  injected-collaborator shape `updater.js` uses. It imports nothing at all —
  not Electron, not a Node built-in — so the backend's Jest setup can run it
  with fakes (`backend/test/desktop-offer-capture.test.js`).
- `desktop/main.js` (a protected area) wires the two: one ipc channel,
  `offer-reader:capture-screens`, registered before the window exists and
  answered by the module. The handler passes the module no argument —
  nothing the renderer sends reaches the operating system.

### The contract

```js
const capture = createOfferCapture({ desktopCapturer, screen });
await capture.captureScreens();
// => { ok: true, screens: [{ id, name, width, height, png }, ...] }
// or { ok: false, reason }
```

`captureScreens()` takes no argument and **always resolves**: one capture of
the player's displays, one entry per screen, `png` the PNG bytes at the size
the capture came back at. The capture is requested at the largest display's
native pixel size — its DIP size times its `scaleFactor`, so a 150 % UI scale
reads cleanly. Every failure — no screens found, a rejected capture, an empty
thumbnail (a secure desktop such as a UAC prompt covers the screen), a
failing PNG encode — resolves `{ ok: false, reason }`, the reason a short
message that can never carry the captured bytes.

### The guarantees

- **Opt-in, one press, one capture.** Nothing is captured at startup, on a
  timer, on a hotkey or by polling: the module registers no listener of any
  kind, and the capture runs only when the renderer invokes the channel,
  once per invocation.
- **Never on disk, never off the machine.** The module makes no `fs` call
  and no network request, and keeps no cache. The PNG bytes live in memory,
  cross the bridge once and are dropped. The tests stub the file system, the
  network and Electron itself to throw and the capture still succeeds, and
  another walks the data directory before and after a capture and requires
  the listing unchanged. The page that crops the bytes and posts the crop to
  the local backend is the Trades page's dialog (see DOCUMENTATION.md Part A);
  the shell never talks to the network for this.
- **Screens only.** `desktopCapturer.getSources({ types: ['screen'] })`,
  never another application's window.

## Icon

`desktop/assets/icon.ico` is committed — builds do not regenerate it. To
regenerate (rarely needed): `npm run icon`, which hand-encodes a 256x256
gold-coin PNG and wraps it into the .ico with `png-to-ico`.
