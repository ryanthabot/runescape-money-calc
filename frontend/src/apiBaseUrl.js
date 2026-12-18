// Where the app's API lives, decided once when the HTTP client is created.
//
// - `VITE_API_URL`, when set, always wins: the end-to-end suite points the
//   UI at its own backend with it, and so can a developer with a separate
//   backend.
// - The Vite dev server serves the page from 5173 and proxies nothing, so
//   without the variable the UI talks to the backend on its default port.
// - A built app is served by the backend itself: desktop/main.js loads
//   `http://127.0.0.1:<port>/` from the port the backend actually won (it
//   moves off 3003 when something else holds it). So the calls are relative
//   and land on the page's own origin, whatever port that is. A fixed port
//   here would send the packaged UI to another backend's data, or to none.

export const DEV_API_URL = 'http://127.0.0.1:3003';

/**
 * The axios `baseURL` for the app's API client.
 *
 * @param {{ DEV?: boolean, VITE_API_URL?: string }} env  `import.meta.env`.
 * @returns {string}  An explicit address, the dev server's default, or ''
 *   (relative: the page's own origin).
 */
export function resolveApiBaseUrl(env) {
  const configured = typeof env?.VITE_API_URL === 'string' ? env.VITE_API_URL.trim() : '';
  if (configured) return configured;
  return env?.DEV ? DEV_API_URL : '';
}
