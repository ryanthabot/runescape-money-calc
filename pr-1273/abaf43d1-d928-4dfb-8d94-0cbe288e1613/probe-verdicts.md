# Reproduction probe — issue #1257 (scratch, not committed)

Probe shape: build a clean bundle → inject a frontend-only defect into
`frontend/src/components/WikiLink.js` (renders nothing for every href — the
surface symptom the #951-class guard exists for) → do NOT rebuild → run the
bare command `node node_modules/playwright/cli.js test e2e/built-bundle-interop.spec.js`
(equivalent to `npx playwright test`) → record exit code → rebuild (bundle now
carries the defect) → run the same bare command again → restore WikiLink.js
byte-identical.

## Before the fix (master 94642d03)

```
[probe step1] dist asset hash (stale, pre-defect): YCY9FEFr
[probe step3] bare npx playwright test of the built-bundle spec (no build first)
  ok 1 [chromium] › e2e\built-bundle-interop.spec.js:73:1 › the built bundle renders wiki links on the market screener (4.5s)
  ok 2 [chromium] › e2e\built-bundle-interop.spec.js:97:1 › the built bundle decodes and imports a pasted share link (2.3s)
  2 passed (30.8s)
[probe step3] exit 0
[probe step4] dist asset hash (fresh, with defect): BoSZpdWL (stale was YCY9FEFr)
  2 failed
    [chromium] › e2e\built-bundle-interop.spec.js:73:1 › the built bundle renders wiki links on the market screener
    [chromium] › e2e\built-bundle-interop.spec.js:97:1 › the built bundle decodes and imports a pasted share link
[probe step4] exit 1

=== VERDICT ===
step3 (stale dist, defect in source): exit 0 (GREEN — defect NOT caught)
step4 (fresh dist, defect in source): exit 1 (RED — defect caught)
REPRODUCED: the bare run went green against the stale bundle while the
same spec, same source, went red against the fresh build — the guard
silently tests whatever frontend/dist holds when the build is skipped.
```

## After the fix (this PR)

```
[probe step1] dist asset hash (stale, pre-defect): YCY9FEFr
[probe step3] bare npx playwright test of the built-bundle spec (no build first)
[WebServer] (!) Some chunks are larger than 500 kB after minification.  <- the webServer's own build ran
  2 failed
    [chromium] › e2e\built-bundle-interop.spec.js:78:1 › the built bundle renders wiki links on the market screener
    [chromium] › e2e\built-bundle-interop.spec.js:102:1 › the built bundle decodes and imports a pasted share link
[probe step3] exit 1
[probe step4] bare npx playwright test of the built-bundle spec against the fresh bundle
  2 failed
[probe step4] exit 1

=== VERDICT ===
step3 (stale dist, defect in source): exit 1 (RED)
step4 (fresh dist, defect in source): exit 1 (RED — defect caught)
NOT REPRODUCED: the bare run already fails with a stale dist (exit 1).
```

Step 3's red IS the fix: the bare run rebuilt through the backend webServer
command before the backend mounted dist, so the bundle on disk could not hide
the defect in source.

## Regression pin (backend/test/e2e-build-order.test.js)

Against master's shape (config/script changes stashed):

```
Tests:       3 failed, 3 total
```

With the fix applied:

```
√ builds frontend/dist in the backend webServer command, before e2e/server.js
√ gives the backend webServer time to hold the build plus the boot
√ does not build in the test:e2e script: the webServer owns the build
Tests:       3 passed, 3 total
```
