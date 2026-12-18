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

```
npm run build:desktop
```

Chains: frontend build (`npm ci` + `vite build`), backend production deps
(`npm ci --omit=dev`), then `electron-builder --win`. Output in
`dist-desktop/`: an NSIS installer and a portable single .exe.

## Icon

`desktop/assets/icon.ico` is committed — builds do not regenerate it. To
regenerate (rarely needed): `npm run icon`, which hand-encodes a 256x256
gold-coin PNG and wraps it into the .ico with `png-to-ico`.
