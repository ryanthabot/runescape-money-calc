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
fallback is expected in dev.

## Production build

```
npm run build:desktop
```

Chains: frontend build (`npm ci` + `vite build`), backend production deps
(`npm ci --omit=dev`), then `electron-builder --win`. Output in
`dist-desktop/`: an NSIS installer and a portable single .exe.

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
