// Pure link policy for the Electron shell. No Electron imports, so it runs
// under plain Jest (see backend/test/desktop-link-policy.test.js).
//
// Goal 3 / "Locked down": links to other sites open in the system browser,
// never in an app window; nothing but the app's own pages loads in a window.

// Only an explicit http(s) URL counts. Anything else (file:, javascript:,
// custom schemes, protocol-relative or relative URLs) is refused before it
// is ever parsed, so no parser quirk can turn it into a web address.
const ABSOLUTE_HTTP = /^https?:\/\//i;

// Same-origin paths that are never the app page: the backend's API.
const NON_APP_PATHS = ['/api/'];

function parseUrl(url) {
  if (typeof url !== 'string' || !ABSOLUTE_HTTP.test(url)) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname && !parsed.username && !parsed.password ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Where a navigation target points, relative to the app's own origin.
 *
 * - 'internal': http(s) on the app's own origin
 * - 'external': http(s) on another host, port or scheme
 * - 'blocked':  everything else (file:, javascript:, custom schemes,
 *               malformed or relative URLs, URLs carrying credentials)
 */
function classifyTarget(url, appOrigin) {
  const parsed = parseUrl(url);
  const app = parseUrl(appOrigin);
  if (!parsed || !app) return 'blocked';
  return parsed.origin === app.origin ? 'internal' : 'external';
}

/**
 * True when an `internal` URL is the app's own page: the same origin and
 * path as the loaded app, at most followed by a client-side route, without
 * a query or hash. Anything else on the same origin (the API under /api,
 * other paths) is not opened.
 */
function isAppRoute(url, appOrigin) {
  if (classifyTarget(url, appOrigin) !== 'internal') return false;
  const target = new URL(url);
  const appPath = new URL(appOrigin).pathname.replace(/\/+$/, '');
  const isAppPath =
    target.pathname === appPath ||
    target.pathname === `${appPath}/` ||
    target.pathname.startsWith(`${appPath}/`);
  const isApi = NON_APP_PATHS.some((prefix) => `${target.pathname}/`.startsWith(prefix));
  return isAppPath && !isApi && !target.search && !target.hash;
}

module.exports = { classifyTarget, isAppRoute };
