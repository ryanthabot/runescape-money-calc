# Recorded runs — beta release groundwork (#159, #160 dependency, #163, #164)

Machine: Windows 10.0.26300, Node 24.21.0, npm 11.19.0, Electron 44.5.1, electron-builder 26.15.3.
Paths below are shortened: `<repo>` is the session worktree, `<temp>` the system temp folder.

## 1. Does the plain-Node binary load under Electron? (#164, step 1)

After `npm install` (root) and `npm ci --prefix backend`, with a script outside the repository
that requires `backend/node_modules/better-sqlite3` by absolute path, opens `:memory:` and runs
`SELECT 1`:

```
> npx electron <temp>\opencode\abi-smoke\smoke.js
Downloading Electron binary...

[abi-smoke] electron   : 44.5.1
[abi-smoke] node       : 24.21.0
[abi-smoke] modules    : 149 (NODE_MODULE_VERSION of this runtime)
[abi-smoke] module dir : <repo>\backend\node_modules\better-sqlite3
[abi-smoke] require   : ok
[abi-smoke] SELECT 1  : {"one":1}
[abi-smoke] RESULT    : PASS - the plain-Node binary loads under Electron
(exit code 0)
```

The mismatch the issue expected is real, the package is simply immune to it:

```
> node -p "...better-sqlite3 version, node version, modules, napi"
"13.0.3" plain node v24.21.0 modules 137 napi 10

> findstr /m /c:"napi_register_module_v1" backend\node_modules\better-sqlite3\prebuilds\win32-x64.node
backend\node_modules\better-sqlite3\prebuilds\win32-x64.node      (matched: a Node-API module)
```

`binding.gyp` of better-sqlite3 13.0.3: `'defines': ['NAPI_VERSION=10', ...]` and
"npm's implicit node-gyp rebuild should do nothing when the package contains a prebuild for the host".

What an ABI failure looks like in the same probe, shown with a stand-in module that throws the
Node 24 vs Electron 44 error (outside the repository):

```
> npx electron scripts\better-sqlite3-electron-probe.js <temp>\opencode\abi-smoke\fake-better-sqlite3

Electron 44.5.1, Node 24.21.0, NODE_MODULE_VERSION 149, Node-API 10
FAIL: fake-better-sqlite3 did not load under Electron
Error: The module was compiled against a different Node.js version using NODE_MODULE_VERSION 137. This version of Node.js requires NODE_MODULE_VERSION 149. ...
    at Object.<anonymous> (<temp>\opencode\abi-smoke\fake-better-sqlite3\index.js:6:7)
    ...
Exit code: 1
```

## 2. What a forced @electron/rebuild does to better-sqlite3 13.0.3

```
> Get-FileHash backend\node_modules\better-sqlite3\prebuilds\win32-x64.node -Algorithm SHA256
Hash : E21E5EFD71FBA66578E95B62554D9028064A80DAFD7221BF8A8EF155DE8D240A

> node scripts/rebuild-native.js --force
rebuild-native: building better-sqlite3
rebuild-native: @electron/rebuild finished (Node API)
rebuild-native: rebuilt better-sqlite3 for Electron 44.5.1 (x64); the module loads.
  Electron 44.5.1, Node 24.21.0, NODE_MODULE_VERSION 149, Node-API 10
  PASS: better-sqlite3@13.0.3 loaded under Electron and SELECT 1 answered {"one":1}

> Get-FileHash backend\node_modules\better-sqlite3\prebuilds\win32-x64.node -Algorithm SHA256
Hash : E21E5EFD71FBA66578E95B62554D9028064A80DAFD7221BF8A8EF155DE8D240A
```

No `build/Release/*.node` appeared; only `build/Release/.forge-meta` was written. The same
rebuild through the command line the script builds:

```
> node node_modules\@electron\rebuild\lib\cli.js --force --only better-sqlite3 --module-dir backend --version 44.5.1 --arch x64
Searching dependency tree
Building modules: better-sqlite3
✔ Rebuild Complete
```

## 3. `npm run build:desktop`, run 1 — the smoke test finds a launch failure

```
> npm run build:desktop
> npm run build:frontend && npm run build:backend && npm run rebuild:native && electron-builder --win --publish never && npm run smoke:packaged

> runescape-calc-frontend@1.0.0 build
> vite build
... (160 modules transformed)
dist/assets/index-AFCJLdft.js          401.58 kB │ gzip: 123.40 kB
✓ built in 6.94s

> runescape-calc-backend@2.0.0 build:backend
> cd backend && npm ci --omit=dev
added 81 packages, and audited 82 packages in 5s

> runescape-money-calc@2.0.0-beta.1 rebuild:native
> node scripts/rebuild-native.js

rebuild-native: better-sqlite3 for Electron 44.5.1 (x64): the module already loads, nothing to rebuild
  Electron 44.5.1, Node 24.21.0, NODE_MODULE_VERSION 149, Node-API 10
  PASS: better-sqlite3@13.0.3 loaded under Electron and SELECT 1 answered {"one":1}
  • electron-builder  version=26.15.3 os=10.0.26300
  • loaded configuration  file=package.json ("build" field)
  • @electron/rebuild already used by electron-builder, please consider to remove excess dependency from devDependencies
[before-pack] backend dev dependencies are pruned (no jest/nodemon/supertest)
  • executing @electron/rebuild  electronVersion=44.5.1 arch=x64 buildFromSource=false workspaceRoot=<repo> projectDir=./ appDir=./
  • installing native dependencies  arch=x64
  • completed installing native dependencies
  • packaging       platform=win32 arch=x64 electron=44.5.1 appOutDir=dist-desktop\win-unpacked
  • downloaded      label=electron progress=100%
  • downloaded electron zip extracted successfully  output=<repo>\dist-desktop\win-unpacked
  • searching for node modules  pm=npm searchDir=<repo>
  • updating asar integrity executable resource  executablePath=dist-desktop\win-unpacked\RuneScape Money Calc.exe
  • building        target=nsis file=dist-desktop\RuneScape Money Calc Setup 2.0.0-beta.1.exe archs=x64 oneClick=true perMachine=false
  • building block map  blockMapFile=dist-desktop\RuneScape Money Calc Setup 2.0.0-beta.1.exe.blockmap
  • building        target=portable file=dist-desktop\RuneScape Money Calc 2.0.0-beta.1.exe archs=x64

> runescape-money-calc@2.0.0-beta.1 smoke:packaged
> node scripts/smoke-packaged.js

smoke-packaged: starting <repo>\dist-desktop\RuneScape Money Calc 2.0.0-beta.1.exe
smoke-packaged: data <temp>\rs-calc-smoke-data-ovxwva
smoke-packaged: profile <temp>\rs-calc-smoke-profile-W0lDjY, port 49395, timeout 90s
smoke-packaged: still waiting for http://127.0.0.1:49395/api/health (11 attempts, 5s, last error fetch failed)
...
smoke-packaged: still waiting for http://127.0.0.1:49395/api/health (167 attempts, 85s, last error fetch failed)
smoke-packaged: FAIL. The app exited before /api/health answered. It is single-instance: if your own copy is running under this profile, the new one hands over to it and quits at once.
smoke-packaged: 176 attempts, exit: it exited with code 1
  stdout: (nothing)
  stderr: (nothing)

Exit code 1
```

`dist-desktop` after this run: `latest.yml` (390 bytes), `builder-debug.yml`, the installer
(121,591,087 bytes) with its `.blockmap`, the portable exe (121,428,666 bytes), `win-unpacked/`
with `ATTRIBUTION.md` beside the executable and `resources/app-update.yml`.

Cause, found by starting the packaged backend on its own under the installed Electron:

```
FAIL while requiring the backend
Error: Cannot find module '../../../shared/wikiUrl'
Require stack:
- <repo>\dist-desktop\win-unpacked\resources\app.asar\backend\src\middleware\validate.js
- <repo>\dist-desktop\win-unpacked\resources\app.asar\backend\src\routes\savedItems.js
- <repo>\dist-desktop\win-unpacked\resources\app.asar\backend\src\index.js
```

`build.files` never listed `shared/`; the require has been there since #98 (`4cd357c`).

## 4. The failure report against that broken build, with the diagnosis added

```
> node scripts/smoke-packaged.js --timeout 20
smoke-packaged: starting <repo>\dist-desktop\RuneScape Money Calc 2.0.0-beta.1.exe
smoke-packaged: data <temp>\rs-calc-smoke-data-EZWNL8
smoke-packaged: profile <temp>\rs-calc-smoke-profile-ryUAOA, port 52570, timeout 20s
smoke-packaged: still waiting for http://127.0.0.1:52570/api/health (11 attempts, 5s, last error fetch failed)
smoke-packaged: FAIL. The app exited before /api/health answered. It is single-instance: if your own copy is running under this profile, the new one hands over to it and quits at once.
smoke-packaged: 15 attempts, exit: it exited with code 1
  stdout: (nothing)
  stderr: (nothing)
smoke-packaged: the packaged backend, started on its own under the installed Electron:
  The packaged backend cannot be loaded:
  Cannot find module '../../../shared/wikiUrl'
  Require stack:
  - ...\resources\app.asar\backend\src\middleware\validate.js
  - ...\resources\app.asar\backend\src\routes\savedItems.js
  - ...\resources\app.asar\backend\src\index.js
  ...
      at Object.<anonymous> (...\resources\app.asar\backend\src\middleware\validate.js:63:27)

Exit code 1
```

Nothing left behind by either failing run: no app process, no `rs-calc-smoke-*` folder, no
unpacker folder under `<temp>`.

## 5. `npm run build:desktop`, runs 2 and 3 — blocked by the session harness, not by the app

Both runs passed `build:frontend`, `build:backend` and `rebuild:native` (same output as above)
and stopped in electron-builder:

```
  • packaging       platform=win32 arch=x64 electron=44.5.1 appOutDir=dist-desktop\win-unpacked
  • downloaded      label=electron progress=100%
  ⨯ EBUSY: resource busy or locked, unlink '<repo>\dist-desktop\win-unpacked\resources\app.asar'  failedTask=build stackTrace=Error: EBUSY: resource busy or locked, unlink '<repo>\dist-desktop\win-unpacked\resources\app.asar'
```

Who holds the file (Windows Restart Manager):

```
ProcessId       : 77776
Name            : CodeDen.exe
CreationDate    : 12/18/2026 4:17:33 AM
ExecutablePath  : ...\Programs\codeden\CodeDen.exe
CommandLine     : CodeDen.exe ...\resources\app\dist\server.js --home ... --port 4317
```

The session harness is an Electron app; an Electron process keeps any `.asar` it has opened open
until it exits, so the first build's archive cannot be deleted inside this session. The first
run had nothing to delete. Run 1's artifacts were removed afterwards except the two archives
the harness holds.

## 6. Verification with the fix — the same steps, output folder moved aside

Steps 1–3 of the chain are the ones shown in sections 3 and 5 (green in all three runs, on this
exact code). Steps 4 and 5 with the output folder outside the repository:

```
> npx electron-builder --win --publish never --config.directories.output=<temp>\opencode\abi-smoke\dist-verify
  • electron-builder  version=26.15.3 os=10.0.26300
  • loaded configuration  file=package.json ("build" field)
[before-pack] backend dev dependencies are pruned (no jest/nodemon/supertest)
  • executing @electron/rebuild  electronVersion=44.5.1 arch=x64 buildFromSource=false ...
  • completed installing native dependencies
  • packaging       platform=win32 arch=x64 electron=44.5.1 appOutDir=...\dist-verify\win-unpacked
  • downloaded electron zip extracted successfully  output=...\dist-verify\win-unpacked
  • searching for node modules  pm=npm searchDir=<repo>
  • building        target=nsis file=...\dist-verify\RuneScape Money Calc Setup 2.0.0-beta.1.exe archs=x64 oneClick=true perMachine=false
  • building block map  blockMapFile=...\RuneScape Money Calc Setup 2.0.0-beta.1.exe.blockmap
  • building        target=portable file=...\dist-verify\RuneScape Money Calc 2.0.0-beta.1.exe archs=x64
(exit code 0)

> node scripts/smoke-packaged.js --dist <temp>\opencode\abi-smoke\dist-verify
smoke-packaged: starting ...\dist-verify\RuneScape Money Calc 2.0.0-beta.1.exe
smoke-packaged: data <temp>\rs-calc-smoke-data-G0RuL9
smoke-packaged: profile <temp>\rs-calc-smoke-profile-QY7fvO, port 52173, timeout 90s
smoke-packaged: http://127.0.0.1:52173/api/health answered 200 after 10 attempts (4.6s): {"status":"ok","message":"Runescape Calc API is running"}
smoke-packaged: the app is stopped (it exited with code 1); scratch folders removed.
smoke-packaged: PASS
```

The package: `latest.yml` (version 2.0.0-beta.1, the installer's url/sha512/size, releaseDate),
`app-update.yml` (provider github, owner ryanthabot, repo runescape-money-calc),
`ATTRIBUTION.md` beside the executable, `shared\wikiUrl.js` and `shared\methodCodec.js` in
`app.asar` (1315 entries against 1312 before the fix), `node_modules\electron-updater` in
`app.asar`, and the eight `better-sqlite3` prebuilds in `app.asar.unpacked` (about 17 MB, of
which `win32-x64.node` is the 2 MB one the app loads).

Two copies of the portable exe started at once, each with its own scratch folders and port
(so the smoke test does not need the owner's own copy closed):

```
smoke-packaged: profile <temp>\rs-calc-smoke-profile-FAz0Ye, port 50706, timeout 60s
smoke-packaged: http://127.0.0.1:50706/api/health answered 200 after 12 attempts (5.9s): {"status":"ok","message":"Runescape Calc API is running"}
smoke-packaged: the app is stopped (it exited with code 1); scratch folders removed.
smoke-packaged: PASS

smoke-packaged: profile <temp>\rs-calc-smoke-profile-CPxRXv, port 50707, timeout 60s
smoke-packaged: http://127.0.0.1:50707/api/health answered 200 after 12 attempts (5.7s): {"status":"ok","message":"Runescape Calc API is running"}
smoke-packaged: the app is stopped (it exited with code 1); scratch folders removed.
smoke-packaged: PASS
```

(The unpacker exits with code 1 after a forced stop: its script sets the exit level to the
app's.) After every run: no app or Electron process left, no `rs-calc-smoke-*` folder left, no
unpacker folder left under `<temp>`.

## 8. `build:desktop` through `scripts/build-desktop.js` (the last two commits)

The release workflow (PR #166) runs `npm run build:desktop` with `CI_COMMIT_TAG`, `EP_DRAFT`
and the tokens, expecting electron-builder to upload the draft release. The script chain is
therefore replaced by a runner whose electron-builder step states a publish policy read from
the environment: `always` when `CI_COMMIT_TAG` is set or `RS_CALC_PUBLISH` is exactly
`always`, `never` otherwise. electron-builder is started as the root dependency's binary:
`npm exec -- electron-builder --win --publish <policy>`.

Dry runs (no step started):

```
> npm run build:desktop -- --dry-run
build-desktop: publish policy "never" (neither CI_COMMIT_TAG is set nor RS_CALC_PUBLISH is "always"). Would run:
  [1/5] npm run build:frontend
      "...\node.exe" "...\node_modules\npm\bin\npm-cli.js" run build:frontend
  [2/5] npm run build:backend
  [3/5] npm run rebuild:native
  [4/5] npm exec -- electron-builder --win --publish never
      "...\node.exe" "...\node_modules\npm\bin\npm-cli.js" exec -- electron-builder --win --publish never
  [5/5] npm run smoke:packaged

> node "...\npm\bin\npm-cli.js" exec -- electron-builder --version
26.15.3

environment                                             policy
CI_COMMIT_TAG=v2.0.0-beta.1, EP_DRAFT=true, tokens      always   (CI_COMMIT_TAG is set (v2.0.0-beta.1))
RS_CALC_PUBLISH=always                                  always   (RS_CALC_PUBLISH is "always")
RS_CALC_PUBLISH=ALWAYS                                  never
CI_COMMIT_TAG= (empty)                                  never
CI=true                                                 never
```

The real chain in this session (the harness still holds the previous archives), which is a
real run of "the first failure ends the chain with that step's exit code" — electron-builder's
own failure and its exit code come back through `npm exec`:

```
build-desktop: [1/5] npm run build:frontend
build-desktop: [2/5] npm run build:backend
build-desktop: [3/5] npm run rebuild:native
rebuild-native: better-sqlite3 for Electron 44.5.1 (x64): the module already loads, nothing to rebuild
  PASS: better-sqlite3@13.0.3 loaded under Electron and SELECT 1 answered {"one":1}
build-desktop: [4/5] npm exec -- electron-builder --win --publish never
  ⨯ EBUSY: resource busy or locked, unlink '<repo>\dist-desktop\win-unpacked.tmp\resources\default_app.asar'
build-desktop: electron-builder failed with exit code 1; the remaining steps are not run.
(exit code 1; the smoke test was not started)
```

The same runner through all five real steps, started directly (so npm comes from the PATH,
through a shell), with electron-builder's output folder moved aside and the smoke test
pointed at it:

```
build-desktop: [1/5] npm run build:frontend
build-desktop: [2/5] npm run build:backend
build-desktop: [3/5] npm run rebuild:native
rebuild-native: better-sqlite3 for Electron 44.5.1 (x64): the module already loads, nothing to rebuild
  PASS: better-sqlite3@13.0.3 loaded under Electron and SELECT 1 answered {"one":1}
build-desktop: [4/5] npm exec -- electron-builder --win --publish never --config.directories.output=<temp>
build-desktop: [5/5] node scripts/smoke-packaged.js --dist <temp>
smoke-packaged: profile <temp>\rs-calc-smoke-profile-I70sTP, port 53138, timeout 90s
smoke-packaged: http://127.0.0.1:53138/api/health answered 200 after 10 attempts (4.7s): {"status":"ok","message":"Runescape Calc API is running"}
smoke-packaged: the app is stopped (it exited with code 1); scratch folders removed.
smoke-packaged: PASS
build-desktop: all steps succeeded.
(exit code 0)
```

Nothing left behind afterwards: no app or Electron process, no `rs-calc-smoke-*` folder, no
unpacker folder under `<temp>`.

## 7. Gates on the final branch

All re-run after merging `origin/master` (which brought in #162, the per-run e2e ports;
`CLAUDE.md` was the only conflict, two adjacent lines, both sides kept), and the backend suite,
lint and the real probe again after the last commits (the probe's scratch Chromium profile;
the `build-desktop.js` runner):

```
> node scripts/rebuild-native.js
rebuild-native: better-sqlite3 for Electron 44.5.1 (x64): the module already loads, nothing to rebuild
  Electron 44.5.1, Node 24.21.0, NODE_MODULE_VERSION 149, Node-API 10
  PASS: better-sqlite3@13.0.3 loaded under Electron and SELECT 1 answered {"one":1}
```

- `npm test --prefix backend`: 43 suites, 536 tests passed (110 new: release-notes 24,
  release-config 8, rebuild-native 20, smoke-packaged 33, packaged-requires 5,
  build-desktop 20).
- `npm test --prefix frontend`: 50 files, 446 tests passed (8 new, one of them the stub guard's
  per-file test).
- `npm run lint`: clean (`scripts` is now a lint target).
- `npm run build --prefix frontend`: green (123.40 kB gzipped JS); it also ran green as the
  first step of each desktop build.
- `npm run test:e2e`: 34 passed, 1 skipped (an existing `test.fixme`), 0 failed — run after the
  #163 change, so the `VITE_API_URL` override still drives the cross-origin setup.
