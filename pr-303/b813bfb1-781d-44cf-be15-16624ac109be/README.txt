Raw output of the verification commands, captured on the finished branch
(codeden/ui-direction-shared-figures-data-b813, head 1379bc0, with origin/master
already an ancestor of it).

  backend.txt     npm test --prefix backend
  frontend.txt    npm test --prefix frontend
  lint.txt        npm run lint
  build.txt       npm run build --prefix frontend
  e2e.txt         npm run test:e2e
  lint-rule.txt   eslint with react-hooks/set-state-in-effect at error on every
                  file the slice touched
  summary.txt     the exit codes of the captured runs

e2e.txt is the full run the harness streamed while the suite ran, copied
unchanged. The others were captured by ../run-checks.js, which runs each
command exactly as the brief lists it.
