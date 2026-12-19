Raw output of the verification commands, captured on the finished branch
(codeden/ui-direction-shared-figures-data-b813, head 33d1be5: the second slice,
with #302 (slices 7 and 10) merged in c5b8109, origin/master merged in 69b8c65
(master's tip e971c7e, #300, #294, #287, #275 and #273), and one fix 33d1be5).

  backend.txt       npm test --prefix backend
  frontend.txt      npm test --prefix frontend
  lint.txt          npm run lint
  build.txt         npm run build --prefix frontend
  e2e.txt           npm run test:e2e
  lint-rule.txt     eslint with react-hooks/set-state-in-effect at error on every
                    file the pull request touched (this slice's and #302's)
  lint-rule-all.txt the same rule over the whole of frontend/src: what is left
  axe-after.txt     what axe found on each captured screen (readable)
  summary.txt       the exit codes of the captured runs

All six were run in sequence on that head: backend 63 suites / 812 tests,
frontend 70 files / 860 tests, e2e 57 passed of 57, lint clean, build passing,
lint-rule zero findings.

One run of the backend suite, on the tree before the fix commit, failed two
tests of test/guidesSyncResume.test.js on Jest's 5 s timeout, with other
sessions sharing the machine. That suite and the service it covers are
byte-identical to origin/master (git diff --stat is empty for wiki.js,
guideSync.js, guides.js and the test). Run alone it passed in 2.9 s, and it
passed in both later full runs above. Nothing was changed for it.

The others were captured by ../run-checks.js, which runs each command exactly
as the brief lists it.
