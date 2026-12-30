#!/usr/bin/env node
'use strict';

// The upgrade end-to-end check (issue #1474, Goal 10's done-when): installs
// the PREVIOUS published release, lets it acquire user data and an RS3M1
// share link, then applies the NEW release through
// desktop/portable-updater.js's own path and verifies both survive.
//
//   node scripts/upgrade-smoke.js --from v2.0.0-beta.2 [--to v2.0.0-beta.3]
//                                 [--timeout <seconds>] [--keep]
//
// 1. Reads this repository's public GitHub release list (no credentials) and
//    finds the `--from` release and the release to upgrade to. Without --to
//    the target is what the portable updater itself would offer from the
//    previous version — findRelease's own rule (desktop/portable-updater.js).
// 2. Downloads the previous release's portable exe
//    (RuneScape-Money-Calc-<version>.exe) the way the updater does — the
//    asset API behind https redirects — and checks its SHA-256 against the
//    release's digest before anything runs it.
// 3. Starts it against a scratch RS_CALC_DATA_DIR, a scratch Chromium
//    profile and a free port, like scripts/smoke-packaged.js does, and waits
//    for /api/health. The user's database under %APPDATA%\runescape-calc\data
//    is never opened.
// 4. Seeds user data through the app's own API: a saved item, a
//    frequent-item view, a collection with two items, and a custom method
//    whose RS3M1 share link is built and decoded through
//    shared/methodCodec.js — the same codec the app's Share button uses.
// 5. Stops the app, hands the downloaded previous exe to a real
//    createPortableUpdater (currentVersion = the previous version,
//    launcherPath = the downloaded file) and drives its own path: check()
//    offers the new release, download() verifies the SHA-256 against the
//    release digest, swap() renames it into place and starts the detached
//    helper that relaunches the app. The helper's environment carries the
//    scratch data dir and a second free port, so the relaunched app is the
//    new release on the SAME scratch data.
// 6. Waits for /api/health again, reads every seeded row back through the
//    API and compares: a lost or changed row is named, and the share link
//    built from the upgraded method must still encode to the very code held
//    before the upgrade. Any problem exits 1; a clean run exits 0.
//
// The app is single-instance per Chromium profile. The first app gets a
// profile of its own and runs beside your copy; the relaunched app takes the
// default profile, exactly as a real update relaunches — close your own copy
// of the app first.
//
// The pure parts (argument parsing, the release lookups, the asset download,
// the seeder, the share payload, the survival comparison, the updater driver)
// are exported and tested in backend/test/upgrade-smoke.test.js with fakes
// and a loopback server; nothing in this file starts a process at require
// time.

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MethodCodec = require('../shared/methodCodec');
const {
  createPortableUpdater,
  compareVersions,
  findRelease,
  parseVersion
} = require('../desktop/portable-updater');
const {
  findFreePort,
  healthUrl,
  parsePortOwner,
  pollUntilHealthy,
  removeScratchDir,
  startApp,
  stopApp
} = require('./smoke-packaged');

const OWNER = 'ryanthabot';
const REPOSITORY = 'runescape-money-calc';
const API = `https://api.github.com/repos/${OWNER}/${REPOSITORY}`;
// Wider than the updater's own check: the --from tag may sit below the
// newest twenty releases.
const RELEASES_URL = `${API}/releases?per_page=100`;
const PRODUCT = 'RuneScape-Money-Calc';
const SHA256 = /^sha256:([0-9a-f]{64})$/i;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
// A seed call or a verify read may be the request that warms the app's cold
// item catalogue (mapping and two wiki bulk modules): they are allowed to
// take a while, and a download of a 120 MB exe gets its own longer window.
const REQUEST_TIMEOUT_MS = 120000;
const DOWNLOAD_TIMEOUT_MS = 300000;
const RETRYABLE_STATUSES = [502, 503, 504];
const GET_RETRIES = 3;
const RETRY_PAUSE_MS = 3000;

const DEFAULT_TIMEOUT_SECONDS = 90;
const USER_AGENT = `RuneScape-Money-Calc-upgrade-smoke/${require('../package.json').version}`;

// The seeded data. Real catalogue item ids (Logs, Oak logs, Plank): the
// frequent-item view and the custom method are validated against the live
// item catalogue, exactly as they are for a player.
const SEED = {
  savedItem: { item_name: 'Upgrade smoke logs', api_item_id: 1511, quantity: 42, group_name: 'upgrade-smoke' },
  frequentItemId: 1511,
  collection: { collection_name: 'Upgrade smoke collection', notes: 'Seeded by scripts/upgrade-smoke.js' },
  collectionItems: [
    { item_name: 'Logs', api_item_id: 1511, quantity: 3 },
    { item_name: 'Oak logs', api_item_id: 1521, quantity: 1000 }
  ],
  method: {
    name: 'Upgrade smoke plank maker',
    skill: 'Construction',
    category: 'processing',
    members: false,
    description: 'Seeded by scripts/upgrade-smoke.js to prove an upgrade keeps user data.',
    intensity: 'Low',
    requirements: [{ type: 'skill', label: 'Construction 20' }],
    inputs: [{ id: 1511, name: 'Logs', quantity: 1 }],
    outputs: [{ id: 960, name: 'Plank', quantity: 1 }],
    base_xp: 40,
    iterations_per_hour: 900,
    wiki_url: 'https://runescape.wiki/w/Money_making_guide'
  }
};

const USAGE = `Usage: node scripts/upgrade-smoke.js --from <previous-tag> [--to <new-tag>] [--timeout <seconds>] [--keep]

Installs the previous release's portable exe, seeds user data and an RS3M1
share link through its API, then applies the new release through the portable
updater's own path (download, SHA-256 verification, rename swap, detached
relaunch) and asserts every seeded row and the share link survive.

  --from <tag>          The release to upgrade FROM, for example v2.0.0-beta.2.
  --to <tag>            The release to upgrade TO (default: the newest
                        published release the updater itself would offer).
  --timeout <seconds>   How long to wait for /api/health, before seeding and
                        after the relaunch (default ${DEFAULT_TIMEOUT_SECONDS}).
  --keep                Keep the scratch folders (data, profile, downloads)
                        for inspection instead of removing them.
  --help                This text.

Exit code 0 when every seeded row and the share link survived the upgrade;
1 otherwise, naming the row that did not. Reads the public GitHub release
list and the RuneScape item catalogue; nothing else leaves the machine, and
your own database under %APPDATA%\\runescape-calc\\data is never touched.
Close your own copy of the app first: the relaunched app takes the default
Chromium profile, as a real update's relaunch does.`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Arguments --------------------------------------------------------------

/**
 * @param {string[]} argv  The arguments after the script path.
 * @returns {{ fromTag: string, toTag: string | null, timeoutMs: number, keep: boolean, help: boolean }}
 */
function parseArgs(argv) {
  const options = { fromTag: null, toTag: null, timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000, keep: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const equals = arg.indexOf('=');
    const name = equals === -1 ? arg : arg.slice(0, equals);
    const value = () => (equals === -1 ? argv[i + 1] : arg.slice(equals + 1));

    if (name === '--from' || name === '--to') {
      const tag = value();
      if (!tag || tag.startsWith('--')) throw new Error(`${name} needs a release tag, for example v2.0.0-beta.2`);
      options[name === '--from' ? 'fromTag' : 'toTag'] = tag;
    } else if (name === '--timeout') {
      const seconds = Number(value());
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error('--timeout needs a number of seconds greater than 0');
      }
      options.timeoutMs = seconds * 1000;
    } else if (arg === '--keep') {
      options.keep = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
    if (equals === -1 && (name === '--from' || name === '--to' || name === '--timeout')) i += 1;
  }
  if (!options.help && !options.fromTag) {
    throw new Error('--from is required: the tag of the release to upgrade FROM, for example v2.0.0-beta.2');
  }
  return options;
}

// --- Release lookups --------------------------------------------------------

// The name the portable exe of `version` carries in a release's assets.
function assetNameFor(version) {
  return `${PRODUCT}-${version.raw}.exe`;
}

/**
 * The published release carrying the portable exe of `tagInput` — the same
 * shape the portable updater's describeRelease builds: the version, the
 * asset's address (built from its id), the SHA-256 digest its download must
 * match and the size it should have.
 *
 * @param {Array<object>} releases  The GitHub release list.
 * @param {string} tagInput  A tag with or without its leading v.
 * @returns {object | null}  Null when the tag is unknown, a draft, not a
 *   semantic version, or carries no portable asset with a usable id.
 */
function findPortableReleaseByTag(releases, tagInput) {
  const wanted = String(tagInput || '').trim().replace(/^v/i, '');
  if (!Array.isArray(releases)) return null;
  const release = releases.find((it) => {
    if (!it || it.draft) return false;
    const tag = String(it.tag_name || '').trim().replace(/^v/i, '');
    return tag === wanted;
  });
  if (!release) return null;
  const version = parseVersion(release.tag_name) || parseVersion(release.name);
  if (!version || !Array.isArray(release.assets)) return null;
  const asset = release.assets.find((it) => it && it.name === assetNameFor(version));
  if (!asset) return null;
  const { id } = asset;
  const numbered = typeof id === 'number' && Number.isInteger(id) && id > 0;
  if (!numbered && !(typeof id === 'string' && /^\d+$/.test(id))) return null;
  const digest = typeof asset.digest === 'string' ? SHA256.exec(asset.digest.trim()) : null;
  return {
    tag: wanted,
    version,
    assetName: asset.name,
    assetUrl: `${API}/releases/assets/${id}`,
    digest: digest ? digest[1].toLowerCase() : null,
    size: typeof asset.size === 'number' && asset.size > 0 ? asset.size : null,
    releaseUrl: typeof release.html_url === 'string' ? release.html_url : `${API}/releases`
  };
}

/**
 * The release to upgrade to: the requested `--to` tag when given (it must be
 * a published release with a portable asset), otherwise the newest published
 * release newer than `previous` that the portable updater itself would offer
 * — its own findRelease rule decides, so the script tests the update a real
 * player is offered.
 *
 * @param {Array<object>} releases
 * @param {object} previous  findPortableReleaseByTag's answer for --from.
 * @param {string | null} requestedTag
 * @returns {object}  findPortableReleaseByTag's answer for the target.
 * @throws when no target exists, or the requested tag is not one.
 */
function chooseTargetRelease(releases, previous, requestedTag) {
  if (requestedTag) {
    const chosen = findPortableReleaseByTag(releases, requestedTag);
    if (!chosen) {
      throw new Error(
        `--to ${requestedTag}: no published release with a portable exe (RuneScape-Money-Calc-<version>.exe) carries that tag`
      );
    }
    if (compareVersions(chosen.version, previous.version) <= 0) {
      throw new Error(`--to ${requestedTag} (${chosen.version.raw}) is not newer than --from (${previous.version.raw})`);
    }
    return chosen;
  }
  // The updater's own pick: the newest published, newer, line-fit release
  // carrying the portable asset.
  const found = findRelease(releases, previous.version.raw);
  if (!found) {
    throw new Error(
      `no release newer than ${previous.version.raw} carries a portable exe — the updater would offer nothing to upgrade to`
    );
  }
  const chosen = findPortableReleaseByTag(releases, found.version.raw);
  if (!chosen) throw new Error(`the updater offered ${found.version.raw}, but the release list carries no portable asset for it`);
  return chosen;
}

// --- Downloads --------------------------------------------------------------

// Why a finished download cannot be used, or null when it can: the same
// rules the portable updater's verificationProblem applies.
function verificationProblem({ digest, size }, actualDigest, bytes) {
  if (!digest) return 'its release lists no SHA-256 digest, so it cannot be verified';
  if (digest !== actualDigest.toLowerCase()) return 'does not match the SHA-256 digest of its release';
  if (size !== null && size !== bytes) return `is ${bytes} bytes where its release lists ${size}`;
  return null;
}

/**
 * Downloads `url` into `destPath` the way the updater does: one request,
 * following only https redirects by hand. Streams while hashing, so the
 * digest of what landed comes back with it.
 *
 * @param {{
 *   url: string,
 *   accept: string,
 *   destPath: string,
 *   fetch?: (url: string, init: object) => Promise<object>,
 *   maxRedirects?: number
 * }} params
 * @returns {Promise<{ bytes: number, sha256: string }>}
 * @throws on a non-2xx answer, a redirect off https, or a write error.
 */
async function downloadAsset({
  url,
  accept,
  destPath,
  fetch: request = globalThis.fetch,
  maxRedirects = MAX_REDIRECTS,
  timeoutMs = DOWNLOAD_TIMEOUT_MS
}) {
  let target = url;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await request(target, {
      headers: { Accept: accept, 'User-Agent': USER_AGENT },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (REDIRECT_STATUSES.includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error(`HTTP ${response.status} without a location`);
      const next = new URL(location, target);
      if (next.protocol !== 'https:') {
        throw new Error(`refused a redirect to ${next.protocol}//${next.hostname}`);
      }
      target = next.href;
      continue;
    }
    if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`);
    if (!response.body) throw new Error('the answer carries no body');
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    const handle = await fs.promises.open(destPath, 'w');
    try {
      for await (const chunk of response.body) {
        hash.update(chunk);
        await handle.write(chunk);
        bytes += chunk.length;
      }
    } finally {
      await handle.close();
    }
    return { bytes, sha256: hash.digest('hex') };
  }
  throw new Error(`more than ${maxRedirects} redirects`);
}

// --- API calls --------------------------------------------------------------

// One JSON request with a plain failure naming the route and the body.
async function requestJson(fetchImpl, url, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        'User-Agent': USER_AGENT,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (err) {
    throw new Error(`${method} ${url} failed: ${err && err.message ? err.message : err}`);
  }
  const text = await response.text();
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${method} ${url} answered ${response.status}: ${text.trim().slice(0, 400) || '(no body)'}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${method} ${url} answered ${response.status} with a body that is not JSON`);
  }
}

// A GET that retries the failures a cold catalogue can produce: the routes
// read live upstream through the app, and one wiki hiccup must not fail a
// run whose data is fine. A 4xx is the app's own answer and is not retried.
async function getJsonWithRetry(fetchImpl, url, { attempts = GET_RETRIES, pauseMs = RETRY_PAUSE_MS, sleep: pause = sleep } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await requestJson(fetchImpl, url);
    } catch (err) {
      lastError = err;
      const match = err && typeof err.message === 'string' ? /answered (\d{3})/.exec(err.message) : null;
      const retryable = !match || RETRYABLE_STATUSES.includes(Number(match[1]));
      if (attempt === attempts || !retryable) throw err;
      await pause(pauseMs);
    }
  }
  throw lastError;
}

// --- Seeding ----------------------------------------------------------------

/**
 * The payload the app's Share button encodes (frontend/src/pages/Methods.js's
 * toSharePayload): exactly the fields the RS3M1 codec carries, taken from the
 * decorated method the API serves, with the decoration (prices, wiki links,
 * review fields) left out.
 *
 * @param {object} method  A decorated method from GET /api/methods.
 */
function toSharePayload(method) {
  return {
    name: method.name,
    description: method.description || '',
    skill: method.skill || '',
    members: !!method.members,
    intensity: method.intensity || '',
    requirements: (method.requirements || []).map((r) => ({ type: r.type, label: r.label })),
    inputs: (method.inputs || []).map((i) => ({ id: i.id, name: i.name, quantity: i.quantity })),
    outputs: (method.outputs || []).map((o) => ({ id: o.id, name: o.name, quantity: o.quantity })),
    base_xp: method.base_xp ?? 0,
    iterations_per_hour: method.iterations_per_hour ?? 0,
    wiki_url: method.wiki_url || ''
  };
}

// The RS3M1 share link for a decorated method, at the app's own origin.
function shareLinkFor(method, origin) {
  return MethodCodec.buildShareUrl(toSharePayload(method), origin);
}

/**
 * The first field where two share payloads disagree, named so a lost row says
 * what it lost; null when they are equal.
 *
 * @param {object} before
 * @param {object} after
 * @returns {string | null}
 */
function firstPayloadDifference(before, after) {
  for (const field of ['name', 'description', 'skill', 'members', 'intensity', 'base_xp', 'iterations_per_hour', 'wiki_url']) {
    if (before[field] !== after[field]) {
      return `${field}: ${JSON.stringify(before[field])} became ${JSON.stringify(after[field])}`;
    }
  }
  const lists = [
    ['requirements', (entry) => `${entry.type}:${entry.label}`],
    ['inputs', (entry) => `${entry.name || entry.id} ×${entry.quantity}`],
    ['outputs', (entry) => `${entry.name || entry.id} ×${entry.quantity}`]
  ];
  for (const [field, describe] of lists) {
    const was = before[field] || [];
    const now = after[field] || [];
    if (was.length !== now.length) {
      return `${field}: ${was.length} entries became ${now.length}`;
    }
    for (let i = 0; i < was.length; i += 1) {
      if (JSON.stringify(was[i]) !== JSON.stringify(now[i])) {
        return `${field}[${i}] (${describe(was[i])}): ${JSON.stringify(was[i])} became ${JSON.stringify(now[i])}`;
      }
    }
  }
  return null;
}

// The decoded codec shape, as firstPayloadDifference reads it: the codec
// decodes items compactly ({id, n, q}), the share payload is friendly.
function decodedPayload(decoded) {
  const items = (list) => (list || []).map((entry) => ({ id: entry.id, name: entry.n, quantity: entry.q }));
  return {
    name: decoded.name,
    description: decoded.description,
    skill: decoded.skill,
    members: decoded.members,
    intensity: decoded.intensity,
    requirements: (decoded.requirements || []).map((entry) => ({ type: entry.type, label: entry.label })),
    inputs: items(decoded.inputs),
    outputs: items(decoded.outputs),
    base_xp: decoded.base_xp,
    iterations_per_hour: decoded.iterations_per_hour,
    wiki_url: decoded.wiki_url
  };
}

/**
 * Seeds every kind of user data through the app's own API and reads it back,
 * so the "before" rows are what the app serves, not what it was sent. The
 * share link is built from the served method and decoded once, proving the
 * link is a valid RS3M1 code before the upgrade touches anything.
 *
 * @param {{ origin: string, fetch?: Function }} params
 * @returns {Promise<object>}  The seeded rows, in the shape survivalProblems
 *   and main read: { savedItem, frequentItem, collection, method, shareCode }.
 */
async function seedUserData({ origin, fetch: request = globalThis.fetch }) {
  const post = (route, body) => requestJson(request, `${origin}${route}`, { method: 'POST', body });

  // A saved item.
  const savedAnswer = await post('/api/saved_items', SEED.savedItem);
  if (!savedAnswer.item || savedAnswer.item.api_item_id === undefined) {
    throw new Error('POST /api/saved_items answered without the saved item row');
  }
  const savedItem = savedAnswer.item;

  // A frequent-item view (the route resolves the item through the catalogue).
  const frequentAnswer = await post(`/api/frequent_items/${SEED.frequentItemId}/view`, {});
  if (!frequentAnswer.item || !frequentAnswer.item.api_item_id) {
    throw new Error('POST /api/frequent_items/:itemId/view answered without the frequent-item row');
  }
  const frequentItem = frequentAnswer.item;

  // A collection with two items.
  const collectionAnswer = await post('/api/collections', SEED.collection);
  if (!collectionAnswer.collection || !collectionAnswer.collection.id) {
    throw new Error('POST /api/collections answered without the collection row');
  }
  const collectionId = collectionAnswer.collection.id;
  for (const item of SEED.collectionItems) {
    const added = await post(`/api/collections/${collectionId}/items`, item);
    if (!added.item || added.item.api_item_id === undefined) {
      throw new Error(`POST /api/collections/${collectionId}/items answered without the collection-item row (${item.item_name})`);
    }
  }
  const collectionDetail = await requestJson(request, `${origin}/api/collections/${collectionId}`);
  const collection = {
    id: collectionDetail.id,
    collection_name: collectionDetail.collection_name,
    items: (collectionDetail.items || []).map((item) => ({
      item_name: item.item_name,
      api_item_id: item.api_item_id,
      quantity: item.quantity
    }))
  };

  // A custom method, then the RS3M1 link the app itself would build for it.
  const methodAnswer = await post('/api/methods', SEED.method);
  if (!methodAnswer.method || !methodAnswer.method.id) {
    throw new Error('POST /api/methods answered without the method');
  }
  const method = methodAnswer.method;
  const shareUrl = shareLinkFor(method, origin);
  const shareCode = shareUrl.slice(shareUrl.indexOf('#') + 1);
  const difference = firstPayloadDifference(toSharePayload(method), decodedPayload(MethodCodec.decodeMethod(shareUrl)));
  if (difference) {
    throw new Error(`the seeded share link does not decode to the method it was built from: ${difference}`);
  }

  return { savedItem, frequentItem, collection, method, shareUrl, shareCode };
}

/**
 * Reads every seeded row back through the upgraded app's API.
 *
 * @param {{ origin: string, seeded: object, fetch?: Function }} params
 * @returns {Promise<object>}  The after rows in the shape survivalProblems
 *   reads, with `collection` and `method` null when they are gone.
 */
async function readSeededRows({ origin, seeded, fetch: request = globalThis.fetch }) {
  const saved = await getJsonWithRetry(request, `${origin}/api/saved_items`);
  const frequent = await getJsonWithRetry(request, `${origin}/api/frequent_items`);
  const collections = await getJsonWithRetry(request, `${origin}/api/collections`);
  // A 404 is the row being gone, not a failed read: the kept() lookups below
  // treat null as "the row did not survive".
  const methodAnswer = await requestJson(request, `${origin}/api/methods/${seeded.method.id}`).catch(() => null);
  const keptCollections = collections.collections || [];
  return {
    savedItems: saved.items || [],
    frequentItems: frequent.items || [],
    collection: keptCollections.find((it) => it && it.id === seeded.collection.id) || null,
    method: methodAnswer && methodAnswer.method ? methodAnswer.method : null
  };
}

/**
 * Every seeded row the upgrade lost or changed, each problem a sentence
 * naming the row; empty when everything survived.
 *
 * @param {object} seeded  seedUserData's answer.
 * @param {object} after   readSeededRows's answer.
 * @returns {string[]}
 */
function survivalProblems(seeded, after) {
  const problems = [];

  const saved = seeded.savedItem;
  const found = (after.savedItems || []).find(
    (it) => String(it.api_item_id) === String(saved.api_item_id) && it.group_name === saved.group_name
  );
  if (!found) {
    problems.push(
      `the saved item "${saved.item_name}" (api_item_id ${saved.api_item_id}, group "${saved.group_name}") is gone`
    );
  } else if (found.item_name !== saved.item_name || Number(found.quantity) !== Number(saved.quantity)) {
    problems.push(
      `the saved item "${saved.item_name}" (api_item_id ${saved.api_item_id}) lost its name or quantity ` +
        `("${found.item_name}" ×${found.quantity})`
    );
  }

  const frequent = seeded.frequentItem;
  const seen = (after.frequentItems || []).find((it) => String(it.api_item_id) === String(frequent.api_item_id));
  if (!seen) {
    problems.push(`the frequent-item view of "${frequent.item_name}" (api_item_id ${frequent.api_item_id}) is gone`);
  }

  const collection = seeded.collection;
  const kept = after.collection;
  if (!kept) {
    problems.push(`the collection "${collection.collection_name}" (id ${collection.id}) is gone`);
  } else {
    for (const item of collection.items) {
      const keptItem = (kept.items || []).find((it) => String(it.api_item_id) === String(item.api_item_id));
      if (!keptItem) {
        problems.push(
          `the collection "${collection.collection_name}" lost its item "${item.item_name}" (api_item_id ${item.api_item_id})`
        );
      } else if (Number(keptItem.quantity) !== Number(item.quantity)) {
        problems.push(
          `the collection "${collection.collection_name}" changed the quantity of "${item.item_name}" ` +
            `(${item.quantity} → ${keptItem.quantity})`
        );
      }
    }
  }

  const method = seeded.method;
  const keptMethod = after.method;
  if (!keptMethod) {
    problems.push(`the custom method "${method.name}" (id ${method.id}) is gone`);
  } else {
    if (Number(keptMethod.id) !== Number(method.id)) {
      problems.push(`the custom method "${method.name}" moved from id ${method.id} to id ${keptMethod.id}`);
    }
    const difference = firstPayloadDifference(toSharePayload(method), toSharePayload(keptMethod));
    if (difference) {
      problems.push(`the custom method "${method.name}" (id ${method.id}) changed: ${difference}`);
    }
    const keptCode = shareLinkFor(keptMethod, 'http://127.0.0.1').slice('http://127.0.0.1/share#'.length);
    if (keptCode !== seeded.shareCode) {
      problems.push(`the RS3M1 share link of "${method.name}" (id ${method.id}) changed after the upgrade`);
    }
  }
  return problems;
}

// --- Stopping an app this script does not own -------------------------------

function taskkill(pid) {
  const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result.status;
}

function portOwner(port) {
  const result = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return parsePortOwner(result.stdout, port);
}

/**
 * Ends whatever listens on `port` — the relaunched app is the detached
 * helper's child, so it is stopped through the port it owns, as
 * smoke-packaged's stopApp ends an app whose exit it does watch. Resolves
 * true when the port is free, false when something still holds it.
 *
 * @param {number} port
 * @param {{
 *   ownerOf?: (port: number) => number | null,
 *   kill?: (pid: number) => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   attempts?: number
 * }} [effects]  Replaced in tests.
 * @returns {Promise<boolean>}
 */
async function stopByPort(port, effects = {}) {
  const ownerOf = effects.ownerOf || portOwner;
  const kill = effects.kill || taskkill;
  const pause = effects.sleep || sleep;
  const attempts = effects.attempts || 10;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const owner = ownerOf(port);
    if (owner === null) return true;
    try {
      kill(owner);
    } catch {
      // Reported by the next probe: the port either frees or it does not.
    }
    await pause(500);
  }
  return ownerOf(port) === null;
}

// --- The updater's own path -------------------------------------------------

/**
 * Merges the scratch data dir and the helper port into the environment the
 * updater's detached helper is started with, so the relaunched app opens the
 * SAME scratch data instead of the player's own. The command line the
 * updater builds is passed through untouched.
 *
 * @param {Function} baseSpawn  child_process.spawn.
 * @param {{ dataDir: string, port: number }} target
 * @returns {Function}  A spawn(file, args, options) with the environment set.
 */
function helperSpawnWithEnv(baseSpawn, { dataDir, port }) {
  return (file, args, options) =>
    baseSpawn(file, args, {
      ...(options || {}),
      env: { ...process.env, ...((options && options.env) || {}), RS_CALC_DATA_DIR: dataDir, RS_CALC_PORT: String(port) }
    });
}

/**
 * Drives a real createPortableUpdater through its own path: check puts the
 * expected release on offer, download verifies it against the release
 * digest, swap renames it into place and starts the detached helper. Every
 * step is asserted: the updater's refusals (a digest mismatch, a download
 * that cannot be saved) are named failures, never ignored.
 *
 * @param {{ updater: object, expectedVersion: string }} params
 * @returns {Promise<{ state: object }>}  The updater's state, 'swapped'.
 * @throws naming the step and the updater's own error message.
 */
async function driveUpdater({ updater, expectedVersion }) {
  const checked = await updater.check({ force: true });
  if (checked.status !== 'available' || checked.updateVersion !== expectedVersion) {
    throw new Error(
      `the update check offered ${checked.updateVersion || checked.status} where ${expectedVersion} was expected ` +
        `(the updater's own error: ${checked.error || 'none'})`
    );
  }
  const downloaded = await updater.download();
  if (downloaded.status !== 'ready') {
    throw new Error(
      `the download of ${expectedVersion} was not kept: ${downloaded.error || `the state is ${downloaded.status}`}`
    );
  }
  if (!updater.swap()) {
    throw new Error(`the rename swap failed: ${updater.state.error || 'the updater answered false'}`);
  }
  return { state: updater.state };
}

// --- The run ----------------------------------------------------------------

/**
 * @param {string[]} [argv]
 * @returns {Promise<number>}  The process exit code.
 */
async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    console.error(`upgrade-smoke: ${err.message}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (process.platform !== 'win32') {
    console.error('upgrade-smoke: the portable app is built for Windows; run this on Windows.');
    return 1;
  }

  let runDir = null;
  let previousExe = null;
  let firstPort = null;
  let ownedApp = null;
  let secondPort = null;
  const onInterrupt = () => {
    // Ctrl-C: stop whichever app is current through its port and go. The
    // unpacker of a stopped portable exe cleans up after its app by itself.
    const port = secondPort !== null ? secondPort : firstPort;
    if (port !== null) {
      try {
        const owner = portOwner(port);
        if (owner !== null) taskkill(owner);
      } catch {
        // Nothing more can be done from an interrupt handler.
      }
    }
    process.exit(130);
  };
  process.once('SIGINT', onInterrupt);

  try {
    // 1. The release list is public: no credentials, no gh, no token.
    console.log(`upgrade-smoke: reading the release list of ${OWNER}/${REPOSITORY}`);
    const releases = await requestJson(globalThis.fetch, RELEASES_URL);
    const previous = findPortableReleaseByTag(releases, options.fromTag);
    if (!previous) {
      console.error(`upgrade-smoke: FAIL. No published release with a portable exe carries the tag ${options.fromTag}.`);
      return 1;
    }
    const target = chooseTargetRelease(releases, previous, options.toTag);
    console.log(`upgrade-smoke: upgrading ${previous.version.raw} → ${target.version.raw}`);

    // 2. The previous exe, downloaded the way the updater does and verified
    //    against its own release digest before anything runs it.
    runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-calc-upgrade-'));
    previousExe = path.join(runDir, 'downloads', previous.assetName);
    fs.mkdirSync(path.dirname(previousExe));
    console.log(`upgrade-smoke: downloading ${previous.assetName} from ${previous.assetUrl}`);
    const downloaded = await downloadAsset({ url: previous.assetUrl, accept: 'application/octet-stream', destPath: previousExe });
    const problem = verificationProblem(previous, downloaded.sha256, downloaded.bytes);
    if (problem) {
      console.error(`upgrade-smoke: FAIL. The downloaded ${previous.assetName} ${problem}.`);
      return 1;
    }
    console.log(
      `upgrade-smoke: ${previous.assetName} verified against the release digest (${downloaded.bytes} bytes)`
    );

    const dataDir = path.join(runDir, 'data');
    const profileDir = path.join(runDir, 'profile');
    fs.mkdirSync(dataDir);
    fs.mkdirSync(profileDir);

    // 3. The previous release, on the scratch data dir and a free port.
    firstPort = await findFreePort();
    console.log(`upgrade-smoke: starting ${previous.version.raw} (port ${firstPort})`);
    ownedApp = startApp({ exe: previousExe, port: firstPort, dataDir, profileDir });
    const healthy = await pollUntilHealthy({ url: healthUrl(firstPort), timeoutMs: options.timeoutMs, exited: ownedApp.getExit });
    if (!healthy.ok) {
      console.error(
        `upgrade-smoke: FAIL. The previous release (${previous.version.raw}) never answered /api/health: ${healthy.reason}.`
      );
      console.error(`  stdout: ${ownedApp.captured.stdout.trim() || '(nothing)'}`);
      console.error(`  stderr: ${ownedApp.captured.stderr.trim() || '(nothing)'}`);
      return 1;
    }
    console.log(`upgrade-smoke: ${previous.version.raw} is up (health after ${healthy.attempts} attempts)`);

    // 4. Seed every kind of user data through the app's own API.
    const firstOrigin = `http://127.0.0.1:${firstPort}`;
    const seeded = await seedUserData({ origin: firstOrigin });
    console.log(
      `upgrade-smoke: seeded a saved item (api_item_id ${seeded.savedItem.api_item_id}), a frequent-item view ` +
        `(api_item_id ${seeded.frequentItem.api_item_id}), the collection "${seeded.collection.collection_name}" with ` +
        `${seeded.collection.items.length} items, and the custom method "${seeded.method.name}" (id ${seeded.method.id})`
    );
    console.log(`upgrade-smoke: its RS3M1 share link (${seeded.shareCode.slice(0, 44)}…) decodes back to the method`);

    // 5. Stop the previous app and apply the new release through the
    //    updater's own path.
    const stopped = await stopApp(ownedApp, firstPort);
    if (stopped.stillRunning) {
      console.error(`upgrade-smoke: FAIL. The previous release's app (port ${firstPort}) could not be stopped.`);
      return 1;
    }
    ownedApp = null;

    secondPort = await findFreePort();
    console.log(`upgrade-smoke: applying ${target.version.raw} through the portable updater (relaunch on port ${secondPort})`);
    const updater = createPortableUpdater({
      currentVersion: previous.version.raw,
      launcherPath: previousExe,
      log: console,
      // The helper's environment carries the scratch data dir and the
      // second port: the relaunched app is the new release on the SAME data.
      // Its command line is the updater's own.
      spawn: helperSpawnWithEnv(require('child_process').spawn, { dataDir, port: secondPort })
    });
    await driveUpdater({ updater, expectedVersion: target.version.raw });
    const inPlace = fs.statSync(previousExe).size;
    if (target.size !== null && inPlace !== target.size) {
      console.error(
        `upgrade-smoke: FAIL. After the swap the launcher holds ${inPlace} bytes where the release lists ${target.size}.`
      );
      return 1;
    }
    console.log(`upgrade-smoke: swap done; the detached helper relaunches ${target.version.raw}`);

    // 6. The relaunched app: health, then every seeded row, then the link.
    const relaunched = await pollUntilHealthy({ url: healthUrl(secondPort), timeoutMs: options.timeoutMs });
    if (!relaunched.ok) {
      console.error(`upgrade-smoke: FAIL. The upgraded app (${target.version.raw}) never answered /api/health: ${relaunched.reason}.`);
      return 1;
    }
    console.log(`upgrade-smoke: ${target.version.raw} is up on the same data (health after ${relaunched.attempts} attempts)`);

    const after = await readSeededRows({ origin: `http://127.0.0.1:${secondPort}`, seeded });
    const problems = survivalProblems(seeded, after);
    if (problems.length > 0) {
      console.error(`upgrade-smoke: FAIL. ${target.version.raw} lost seeded data:`);
      for (const line of problems) console.error(`upgrade-smoke:   — ${line}`);
      return 1;
    }

    console.log(
      `upgrade-smoke: ${previous.version.raw} → ${target.version.raw} kept every seeded row and the share link ` +
        `(download verified against the release digest, swap through the updater's own path)`
    );
    console.log('upgrade-smoke: PASS');
    return 0;
  } catch (err) {
    console.error(`upgrade-smoke: FAIL. ${err && err.stack ? err.stack : err}`);
    return 1;
  } finally {
    // Whatever is still up is stopped before the scratch folders go: the
    // owned app through its handle, the relaunched app through its port.
    if (ownedApp !== null && firstPort !== null) {
      try {
        await stopApp(ownedApp, firstPort);
      } catch (err) {
        console.error(`upgrade-smoke: stopping the app failed: ${err.message}`);
      }
    }
    if (secondPort !== null) {
      const freed = await stopByPort(secondPort);
      if (!freed) {
        console.error(`upgrade-smoke: something still listens on port ${secondPort}; the scratch folders are kept.`);
        secondPort = null;
        options.keep = true;
      }
    }
    if (options.keep) {
      console.log(`upgrade-smoke: scratch folders kept under ${runDir || '(nothing was created)'}`);
    } else if (runDir) {
      removeScratchDir(runDir);
    }
  }
}

module.exports = {
  DEFAULT_TIMEOUT_SECONDS,
  RELEASES_URL,
  SEED,
  USER_AGENT,
  parseArgs,
  assetNameFor,
  findPortableReleaseByTag,
  chooseTargetRelease,
  downloadAsset,
  verificationProblem,
  requestJson,
  getJsonWithRetry,
  seedUserData,
  readSeededRows,
  toSharePayload,
  shareLinkFor,
  firstPayloadDifference,
  survivalProblems,
  stopByPort,
  helperSpawnWithEnv,
  driveUpdater,
  main
};

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`upgrade-smoke: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
    }
  );
}
