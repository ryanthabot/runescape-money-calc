// Unit tests for scripts/upgrade-smoke.js (issue #1474): the upgrade
// end-to-end check. The API seeding and reads run against a real loopback
// server with Node's own fetch; the GitHub list and the asset download are
// fakes; the updater is the real desktop/portable-updater.js over fake
// fetch/fs/spawn, exactly as desktop-portable-updater.test.js drives it. No
// process is ever started and no packet leaves the machine: taskkill and
// netstat are fakes.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const MethodCodec = require('../../shared/methodCodec');
const {
  SEED,
  parseArgs,
  findPortableReleaseByTag,
  chooseTargetRelease,
  downloadAsset,
  verificationProblem,
  requestJson,
  getJsonWithRetry,
  seedUserData,
  readSeededRows,
  toSharePayload,
  firstPayloadDifference,
  survivalProblems,
  stopByPort,
  helperSpawnWithEnv,
  driveUpdater
} = require('../../scripts/upgrade-smoke');
const { createPortableUpdater } = require('../../desktop/portable-updater');

const API = 'https://api.github.com/repos/ryanthabot/runescape-money-calc';
// The updater reads its own narrower list (desktop/portable-updater.js).
const UPDATER_RELEASES = `${API}/releases?per_page=20`;
const RELEASE_PAGE = 'https://github.com/ryanthabot/runescape-money-calc/releases';
const BETA2 = '2.0.0-beta.2';
const BETA3 = '2.0.0-beta.3';
const BETA4 = '2.0.0-beta.4';
const DIGEST_NEW = crypto.createHash('sha256').update('NEW').digest('hex');
const DIGEST_OLD = crypto.createHash('sha256').update('OLD').digest('hex');
const STORAGE = 'https://release-assets.githubusercontent.com/out/1/asset.bin?token=secret';
const LAUNCHER = 'C:\\Apps\\RuneScape-Money-Calc-2.0.0-beta.2.exe';

// --- GitHub release fixtures ------------------------------------------------

let nextId = 1000;
function portable(tag, overrides = {}) {
  nextId += 1;
  return {
    id: nextId,
    name: `RuneScape-Money-Calc-${tag}.exe`,
    size: 3,
    digest: `sha256:${DIGEST_NEW}`,
    ...overrides
  };
}

function installer(tag) {
  nextId += 1;
  return {
    id: nextId,
    name: `RuneScape-Money-Calc-Setup-${tag}.exe`,
    size: 5,
    digest: `sha256:${crypto.createHash('sha256').update(tag).digest('hex')}`
  };
}

function release(tag, overrides = {}) {
  return {
    tag_name: `v${tag}`,
    name: tag,
    draft: false,
    prerelease: tag.includes('-'),
    html_url: `${RELEASE_PAGE}/tag/v${tag}`,
    assets: [installer(tag), portable(tag, { digest: `sha256:${tag === BETA2 ? DIGEST_OLD : DIGEST_NEW}` })],
    ...overrides
  };
}

const beta2 = () => release(BETA2, { assets: [installer(BETA2), portable(BETA2, { digest: `sha256:${DIGEST_OLD}` })] });

// --- A loopback HTTP server -------------------------------------------------

// Serves `routes` (path prefix -> handler(request, respond, body) or a plain
// answer { status, json, body }), records every request, and closes with
// `server.close()`. Longer prefixes are matched first, so /a/b beats /a.
function startServer(routes) {
  const prefixes = Object.keys(routes).sort((a, b) => b.length - a.length);
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, body });
      const prefix = prefixes.find((candidate) => req.url.startsWith(candidate));
      const respond = ({ status = 200, json = {}, body: payload } = {}) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(payload !== undefined ? payload : JSON.stringify(json));
      };
      if (prefix === undefined) respond({ status: 404, json: { error: { message: 'not found' } } });
      else if (typeof routes[prefix] === 'function') routes[prefix](req, respond, body);
      else respond(routes[prefix]);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port, requests, origin: `http://127.0.0.1:${port}` });
    });
  });
}

// --- Fakes for the updater's collaborators ----------------------------------

function fakeFetch(routes) {
  return async (url) => {
    const route = routes[url];
    if (!route) throw new Error(`getaddrinfo ENOTFOUND ${new URL(url).hostname}`);
    return typeof route === 'function' ? route() : route;
  };
}

const noHeaders = { get: () => null };
const listing = (...releases) => ({ status: 200, headers: noHeaders, json: async () => releases });

function redirect(location) {
  return {
    status: 302,
    headers: { get: (name) => (name === 'location' ? location : null) },
    body: { cancel: async () => {} }
  };
}

function assetResponse(chunks) {
  let index = 0;
  return {
    status: 200,
    headers: noHeaders,
    body: {
      [Symbol.asyncIterator]() {
        return {
          next: async () => {
            if (index >= chunks.length) return { value: undefined, done: true };
            const chunk = Buffer.from(chunks[index]);
            index += 1;
            return { value: chunk, done: false };
          }
        };
      }
    }
  };
}

function fakeFs(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    async open(file) {
      files.set(file, Buffer.alloc(0));
      return {
        write: async (buffer) => files.set(file, Buffer.concat([files.get(file), Buffer.from(buffer)])),
        close: async () => {}
      };
    },
    unlink: async (file) => {
      files.delete(file);
    },
    renameSync: (from, to) => {
      files.set(to, files.get(from));
      files.delete(from);
    },
    unlinkSync: (file) => {
      files.delete(file);
    }
  };
}

function scratchFile() {
  return path.join(os.tmpdir(), `upgrade-smoke-test-${process.pid}-${Math.random().toString(36).slice(2)}.bin`);
}

// --- parseArgs --------------------------------------------------------------

describe('parseArgs', () => {
  it('takes the from tag, an optional to tag, the timeout and keep', () => {
    expect(parseArgs(['--from', 'v2.0.0-beta.2'])).toEqual({
      fromTag: 'v2.0.0-beta.2',
      toTag: null,
      timeoutMs: 90000,
      keep: false,
      help: false
    });
    expect(parseArgs(['--from=v2.0.0-beta.2', '--to=v2.0.0-beta.3', '--keep']).toTag).toBe('v2.0.0-beta.3');
    expect(parseArgs(['--from', 'a', '--timeout', '30']).timeoutMs).toBe(30000);
    expect(parseArgs(['--from', 'a', '--timeout=12.5']).timeoutMs).toBe(12500);
    expect(parseArgs(['--from', 'a', '--keep']).keep).toBe(true);
    expect(parseArgs(['--help']).help).toBe(true);
    expect(parseArgs(['-h']).help).toBe(true);
  });

  it('refuses a missing from tag, a missing value, a bad timeout and anything else', () => {
    expect(() => parseArgs([])).toThrow(/--from is required/);
    expect(() => parseArgs(['--to', 'v2.0.0-beta.3'])).toThrow(/--from is required/);
    expect(() => parseArgs(['--from'])).toThrow(/needs a release tag/);
    expect(() => parseArgs(['--from', '--keep'])).toThrow(/needs a release tag/);
    expect(() => parseArgs(['--to'])).toThrow(/needs a release tag/);
    expect(() => parseArgs(['--from', 'a', '--timeout'])).toThrow(/number of seconds greater than 0/);
    expect(() => parseArgs(['--from', 'a', '--timeout', '0'])).toThrow(/number of seconds greater than 0/);
    expect(() => parseArgs(['--from', 'a', 'dist-desktop'])).toThrow(/unknown argument "dist-desktop"/);
  });
});

// --- The release lookups ----------------------------------------------------

describe('findPortableReleaseByTag', () => {
  const releases = () => [beta2(), release(BETA3), release(BETA4)];

  it('finds a release by tag, with or without the leading v', () => {
    expect(findPortableReleaseByTag(releases(), 'v2.0.0-beta.2').version.raw).toBe(BETA2);
    expect(findPortableReleaseByTag(releases(), BETA2).tag).toBe(BETA2);
  });

  it('describes the release the way the updater does: asset id, digest, size', () => {
    const found = findPortableReleaseByTag(releases(), `v${BETA3}`);
    expect(found.version.raw).toBe(BETA3);
    expect(found.assetName).toBe(`RuneScape-Money-Calc-${BETA3}.exe`);
    expect(found.assetUrl).toMatch(new RegExp(`^${API}/releases/assets/\\d+$`));
    expect(found.digest).toBe(DIGEST_NEW);
    expect(found.size).toBe(3);
    expect(found.releaseUrl).toBe(`${RELEASE_PAGE}/tag/v${BETA3}`);
  });

  it('lowercases an uppercase digest', () => {
    const upper = release(BETA3, { assets: [portable(BETA3, { digest: `SHA256:${DIGEST_NEW.toUpperCase()}` })] });
    expect(findPortableReleaseByTag([upper], BETA3).digest).toBe(DIGEST_NEW);
  });

  it('is null for an unknown tag, a draft, no portable asset, an unusable id and a non-version tag', () => {
    expect(findPortableReleaseByTag(releases(), 'v9.9.9')).toBeNull();
    expect(findPortableReleaseByTag([release(BETA3, { draft: true })], BETA3)).toBeNull();
    expect(findPortableReleaseByTag([release(BETA3, { assets: [installer(BETA3)] })], BETA3)).toBeNull();
    expect(findPortableReleaseByTag([release(BETA3, { assets: [] })], BETA3)).toBeNull();
    expect(findPortableReleaseByTag([release(BETA3, { assets: [portable(BETA3, { id: 'abc' })] })], BETA3)).toBeNull();
    expect(findPortableReleaseByTag([{ tag_name: 'beta-two', name: 'Second beta', assets: [] }], 'beta-two')).toBeNull();
    expect(findPortableReleaseByTag(null, BETA3)).toBeNull();
  });
});

describe('chooseTargetRelease', () => {
  it('defaults to what the updater itself would offer: the newest newer release', () => {
    const previous = findPortableReleaseByTag([beta2(), release(BETA3)], BETA2);
    expect(chooseTargetRelease([beta2(), release(BETA3)], previous, null).version.raw).toBe(BETA3);
    // A newer release beats the one the player might have expected, and a
    // pinned --to names it exactly.
    const withBeta4 = [beta2(), release(BETA3), release(BETA4)];
    expect(chooseTargetRelease(withBeta4, previous, null).version.raw).toBe(BETA4);
    expect(chooseTargetRelease(withBeta4, previous, `v${BETA3}`).version.raw).toBe(BETA3);
  });

  it('refuses a target that does not exist or is not newer than the previous release', () => {
    const previous = findPortableReleaseByTag([beta2()], BETA2);
    expect(() => chooseTargetRelease([beta2()], previous, 'v9.9.9')).toThrow(/no published release with a portable exe/);
    expect(() => chooseTargetRelease([beta2(), release(BETA3)], previous, `v${BETA2}`)).toThrow(/is not newer than/);
    expect(() => chooseTargetRelease([beta2()], previous, null)).toThrow(/would offer nothing to upgrade to/);
  });
});

// --- The download -----------------------------------------------------------

describe('verificationProblem', () => {
  const target = { digest: DIGEST_NEW, size: 3 };

  it('accepts a matching digest and size', () => {
    expect(verificationProblem(target, DIGEST_NEW, 3)).toBeNull();
  });

  it('names a missing digest, a mismatch and a wrong size', () => {
    expect(verificationProblem({ digest: null, size: 3 }, DIGEST_NEW, 3)).toMatch(/lists no SHA-256 digest/);
    expect(verificationProblem(target, DIGEST_OLD, 3)).toMatch(/does not match the SHA-256 digest/);
    expect(verificationProblem(target, DIGEST_NEW, 4)).toMatch(/4 bytes where its release lists 3/);
  });
});

describe('downloadAsset', () => {
  let dest;

  beforeEach(() => {
    dest = scratchFile();
  });

  afterEach(() => {
    fs.rmSync(dest, { force: true });
  });

  it('follows one https redirect, writes the bytes and returns their digest', async () => {
    const result = await downloadAsset({
      url: 'https://api.example/asset',
      accept: 'application/octet-stream',
      destPath: dest,
      fetch: fakeFetch({
        'https://api.example/asset': redirect(STORAGE),
        [STORAGE]: { status: 200, headers: noHeaders, body: 'NEW' }
      })
    });
    expect(result.bytes).toBe(3);
    expect(result.sha256).toBe(DIGEST_NEW);
    expect(fs.readFileSync(dest, 'utf8')).toBe('NEW');
  });

  it('refuses a redirect off https, an HTTP error, a missing location and more than five redirects', async () => {
    await expect(
      downloadAsset({
        url: 'https://api.example/asset',
        accept: 'a',
        destPath: dest,
        fetch: fakeFetch({ 'https://api.example/asset': redirect('http://api.example/away') })
      })
    ).rejects.toThrow(/refused a redirect to http:\/\/api\.example/);
    await expect(
      downloadAsset({
        url: 'https://api.example/asset',
        accept: 'a',
        destPath: dest,
        fetch: fakeFetch({ 'https://api.example/asset': { status: 500, headers: noHeaders, body: '' } })
      })
    ).rejects.toThrow('HTTP 500');
    await expect(
      downloadAsset({
        url: 'https://api.example/asset',
        accept: 'a',
        destPath: dest,
        fetch: fakeFetch({ 'https://api.example/asset': { status: 302, headers: noHeaders, body: null } })
      })
    ).rejects.toThrow(/HTTP 302 without a location/);
    await expect(
      downloadAsset({
        url: 'https://api.example/a',
        accept: 'a',
        destPath: dest,
        maxRedirects: 5,
        fetch: fakeFetch(
          Object.fromEntries(
            ['a', '1', '2', '3', '4', '5'].map((from, index) => [`https://api.example/${from}`, redirect(`https://api.example/${index + 1}`)])
          )
        )
      })
    ).rejects.toThrow(/more than 5 redirects/);
  });
});

// --- The API calls ----------------------------------------------------------

describe('requestJson and getJsonWithRetry', () => {
  it('sends the JSON body and parses the answer', async () => {
    const { server, origin, requests } = await startServer({
      '/api/saved_items': { status: 201, json: { item: { id: 1 } } }
    });
    try {
      const answer = await requestJson(globalThis.fetch, `${origin}/api/saved_items`, {
        method: 'POST',
        body: { item_name: 'Logs' }
      });
      expect(answer.item.id).toBe(1);
      expect(requests).toEqual([{ method: 'POST', url: '/api/saved_items', body: '{"item_name":"Logs"}' }]);
    } finally {
      server.close();
    }
  });

  it('names the route, the status and the body of a failure', async () => {
    const { server, origin } = await startServer({
      '/api/methods': { status: 422, json: { error: { message: 'name is required' } } }
    });
    try {
      await expect(requestJson(globalThis.fetch, `${origin}/api/methods`, { method: 'POST', body: {} })).rejects.toThrow(
        /POST .*\/api\/methods answered 422: .*name is required/
      );
    } finally {
      server.close();
    }
  });

  it('retries a cold-catalogue 502 with a pause, never a 4xx', async () => {
    let answered = false;
    const pauses = [];
    const { server, origin } = await startServer({
      '/api/collections': (req, respond) => {
        if (answered) respond({ status: 200, json: { collections: [] } });
        else {
          answered = true;
          respond({ status: 502, json: { error: { message: 'upstream failed' } } });
        }
      },
      '/api/methods': { status: 404, json: { error: { message: 'Method not found' } } }
    });
    try {
      const answer = await getJsonWithRetry(globalThis.fetch, `${origin}/api/collections`, {
        pauseMs: 1,
        sleep: async (ms) => pauses.push(ms)
      });
      expect(answer.collections).toEqual([]);
      expect(pauses).toEqual([1]);
      // A 404 is the app's own answer: one attempt, no retry.
      await expect(getJsonWithRetry(globalThis.fetch, `${origin}/api/methods`, { attempts: 3, pauseMs: 1 })).rejects.toThrow(
        /answered 404/
      );
    } finally {
      server.close();
    }
  });
});

// --- The share payload ------------------------------------------------------

describe('toSharePayload', () => {
  it('keeps exactly what the RS3M1 codec carries and drops the decoration', () => {
    const decorated = {
      id: 7,
      slug: 'upgrade-smoke-method',
      name: 'Upgrade smoke method',
      skill: 'Firemaking',
      category: 'processing',
      members: false,
      description: 'A method.',
      intensity: 'Low',
      review_status: null,
      prices_known: true,
      profitPerIteration: 100,
      requirements: [
        { type: 'skill', label: 'Firemaking 30', wiki: 'Firemaking', wiki_url: 'https://runescape.wiki/w/Firemaking' }
      ],
      inputs: [{ id: 1511, name: 'Logs', quantity: 1, price: 1, total: 1, wiki_url: 'https://runescape.wiki/w/Logs' }],
      outputs: [{ id: 995, name: 'Coins', quantity: 120, price: 1, total: 120, tax: 2, totalAfterTax: 118, wiki_url: null }],
      base_xp: 40,
      iterations_per_hour: 900,
      wiki_url: 'https://runescape.wiki/w/Money_making_guide'
    };
    expect(toSharePayload(decorated)).toEqual({
      name: 'Upgrade smoke method',
      description: 'A method.',
      skill: 'Firemaking',
      members: false,
      intensity: 'Low',
      requirements: [{ type: 'skill', label: 'Firemaking 30' }],
      inputs: [{ id: 1511, name: 'Logs', quantity: 1 }],
      outputs: [{ id: 995, name: 'Coins', quantity: 120 }],
      base_xp: 40,
      iterations_per_hour: 900,
      wiki_url: 'https://runescape.wiki/w/Money_making_guide'
    });
  });
});

describe('firstPayloadDifference', () => {
  const payload = () => ({
    name: 'M',
    description: '',
    skill: 'Firemaking',
    members: false,
    intensity: 'Low',
    requirements: [{ type: 'skill', label: 'Firemaking 30' }],
    inputs: [{ id: 1511, name: 'Logs', quantity: 1 }],
    outputs: [{ id: 995, name: 'Coins', quantity: 120 }],
    base_xp: 40,
    iterations_per_hour: 900,
    wiki_url: ''
  });

  it('is null for equal payloads', () => {
    expect(firstPayloadDifference(payload(), payload())).toBeNull();
  });

  it('names a scalar change, a lost list and a changed entry', () => {
    expect(firstPayloadDifference(payload(), { ...payload(), name: 'Other' })).toBe('name: "M" became "Other"');
    expect(firstPayloadDifference(payload(), { ...payload(), outputs: [] })).toBe('outputs: 1 entries became 0');
    expect(firstPayloadDifference(payload(), { ...payload(), requirements: [] })).toBe('requirements: 1 entries became 0');
    const changed = { ...payload(), outputs: [{ id: 995, name: 'Coins', quantity: 100 }] };
    expect(firstPayloadDifference(payload(), changed)).toMatch(/outputs\[0\] \(Coins ×120\)/);
  });
});

// --- Seeding and reading back ----------------------------------------------

// A loopback stand-in for the app's API: it records the calls, answers the
// way the routes do, and `state.dropped` is the fake release that dropped
// the user tables.
function apiServer() {
  const state = {
    savedItems: [],
    frequentItems: [],
    collection: { id: 41, collection_name: SEED.collection.collection_name, items: [] },
    method: null,
    dropped: false
  };
  const routes = {
    '/api/saved_items': (req, respond, body) => {
      if (req.method !== 'POST') return respond({ status: 200, json: { count: state.savedItems.length, items: state.savedItems } });
      const row = { id: 1, ...JSON.parse(body) };
      state.savedItems.push(row);
      respond({ status: 201, json: { message: 'Item saved successfully', item: row } });
    },
    '/api/frequent_items/': (req, respond) => {
      const row = { id: 2, item_name: 'Logs', api_item_id: '1511', search_count: 1, is_pinned: false };
      state.frequentItems.push(row);
      respond({ status: 200, json: { message: 'Item view recorded', item: row } });
    },
    '/api/frequent_items': (req, respond) =>
      respond({ status: 200, json: { count: state.frequentItems.length, items: state.frequentItems } }),
    // The list serves the items slim (id and quantity), as the real route does.
    '/api/collections': (req, respond) => {
      if (req.method !== 'POST') {
        if (state.dropped) return respond({ status: 200, json: { count: 0, collections: [] } });
        return respond({
          status: 200,
          json: {
            count: 1,
            collections: [
              {
                id: state.collection.id,
                collection_name: state.collection.collection_name,
                item_count: state.collection.items.length,
                items: state.collection.items.map((item) => ({ api_item_id: item.api_item_id, quantity: item.quantity }))
              }
            ]
          }
        });
      }
      respond({ status: 201, json: { collection: { ...state.collection, items: [] } } });
    },
    '/api/collections/41/items': (req, respond, body) => {
      const row = JSON.parse(body);
      state.collection.items.push(row);
      respond({ status: 201, json: { item: { id: state.collection.items.length, ...row } } });
    },
    '/api/collections/41': (req, respond) => {
      if (state.dropped) return respond({ status: 404, json: { error: { message: 'Collection not found' } } });
      respond({ status: 200, json: state.collection });
    },
    '/api/methods': (req, respond, body) => {
      if (req.method !== 'POST') return respond({ status: 200, json: { methods: [] } });
      state.method = { id: 7, slug: 'upgrade-smoke-method', source: 'custom', ...JSON.parse(body) };
      respond({ status: 201, json: { method: state.method } });
    },
    '/api/methods/7': (req, respond) => {
      if (state.dropped) return respond({ status: 404, json: { error: { message: 'Method not found' } } });
      respond({ status: 200, json: { method: state.method } });
    }
  };
  return { state, start: () => startServer(routes) };
}

describe('seedUserData', () => {
  it('seeds every kind of user data through the API and builds the RS3M1 link', async () => {
    const api = apiServer();
    const { server, origin, requests } = await api.start();
    try {
      const seeded = await seedUserData({ origin });
      expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
        'POST /api/saved_items',
        'POST /api/frequent_items/1511/view',
        'POST /api/collections',
        'POST /api/collections/41/items',
        'POST /api/collections/41/items',
        'GET /api/collections/41',
        'POST /api/methods'
      ]);
      expect(JSON.parse(requests[0].body)).toEqual(SEED.savedItem);
      expect(JSON.parse(requests[3].body)).toEqual(SEED.collectionItems[0]);
      expect(JSON.parse(requests[4].body)).toEqual(SEED.collectionItems[1]);
      expect(JSON.parse(requests[6].body)).toEqual(SEED.method);
      expect(seeded.savedItem.api_item_id).toBe(SEED.savedItem.api_item_id);
      expect(seeded.frequentItem.api_item_id).toBe('1511');
      expect(seeded.collection.items).toEqual(SEED.collectionItems);
      expect(seeded.method.id).toBe(7);
      // The link the script holds is the app's own RS3M1 format and decodes
      // to the method it was built from.
      expect(seeded.shareUrl).toBe(`${origin}/share#${seeded.shareCode}`);
      expect(seeded.shareCode).toMatch(/^RS3M1\./);
      const decoded = MethodCodec.decodeMethod(seeded.shareUrl);
      expect(decoded.name).toBe(SEED.method.name);
      expect(decoded.inputs).toEqual([{ id: 1511, n: 'Logs', q: 1 }]);
      expect(decoded.outputs).toEqual([{ id: 960, n: 'Plank', q: 1 }]);
      expect(decoded.requirements).toEqual([{ type: 'skill', label: 'Construction 20' }]);
      expect(decoded.base_xp).toBe(40);
      expect(decoded.iterations_per_hour).toBe(900);
    } finally {
      server.close();
    }
  });

  it('names the route when the app refuses a seed', async () => {
    const { server, origin, requests } = await startServer({
      '/api/saved_items': (req, respond, body) => respond({ status: 201, json: { item: { id: 1, ...JSON.parse(body) } } }),
      '/api/frequent_items/': (req, respond) =>
        respond({ status: 200, json: { item: { id: 2, item_name: 'Logs', api_item_id: '1511' } } }),
      '/api/collections': (req, respond) => respond({ status: 422, json: { error: { message: 'collection_name is required' } } })
    });
    try {
      await expect(seedUserData({ origin })).rejects.toThrow(/POST .*\/api\/collections answered 422/);
      expect(requests).toHaveLength(3);
    } finally {
      server.close();
    }
  });
});

describe('readSeededRows', () => {
  it('reads every seeded row back through the API', async () => {
    const api = apiServer();
    const { server, origin } = await api.start();
    try {
      const seeded = await seedUserData({ origin });
      const after = await readSeededRows({ origin, seeded });
      expect(after.savedItems).toEqual([api.state.savedItems[0]]);
      expect(after.frequentItems).toEqual(api.state.frequentItems);
      expect(after.collection.id).toBe(41);
      // The list serves the items slim: id and quantity, no name.
      expect(after.collection.items).toEqual([
        { api_item_id: SEED.collectionItems[0].api_item_id, quantity: 3 },
        { api_item_id: SEED.collectionItems[1].api_item_id, quantity: 1000 }
      ]);
      expect(after.method.id).toBe(7);
    } finally {
      server.close();
    }
  });

  it('answers null for a collection or a method the upgrade lost', async () => {
    const api = apiServer();
    const { server, origin } = await api.start();
    try {
      const seeded = await seedUserData({ origin });
      api.state.dropped = true;
      const after = await readSeededRows({ origin, seeded });
      expect(after.collection).toBeNull();
      expect(after.method).toBeNull();
      expect(after.savedItems).toHaveLength(1);
    } finally {
      server.close();
    }
  });
});

// --- Survival ---------------------------------------------------------------

describe('survivalProblems', () => {
  const api = apiServer();
  let seeded;
  let after;
  beforeAll(async () => {
    const { server, origin } = await api.start();
    seeded = await seedUserData({ origin });
    after = await readSeededRows({ origin, seeded });
    server.close();
  });

  it('is empty when every seeded row and the share link survive', () => {
    expect(survivalProblems(seeded, after)).toEqual([]);
  });

  it('names each lost row when a fake release drops every table', () => {
    const empty = { savedItems: [], frequentItems: [], collection: null, method: null };
    const problems = survivalProblems(seeded, empty);
    expect(problems).toHaveLength(4);
    expect(problems[0]).toMatch(/the saved item "Upgrade smoke logs" .* is gone/);
    expect(problems[1]).toMatch(/the frequent-item view of "Logs" \(api_item_id 1511\) is gone/);
    expect(problems[2]).toMatch(/the collection "Upgrade smoke collection" \(id 41\) is gone/);
    expect(problems[3]).toMatch(/the custom method "Upgrade smoke plank maker" \(id 7\) is gone/);
  });

  it('names the collection when a fake release drops only its table', () => {
    const problems = survivalProblems(seeded, { ...after, collection: null });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/the collection "Upgrade smoke collection" \(id 41\) is gone/);
  });

  it('names a lost collection item and a changed quantity', () => {
    const dropped = { ...after, collection: { ...after.collection, items: [after.collection.items[0]] } };
    const problems = survivalProblems(seeded, dropped);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/lost its item "Oak logs" \(api_item_id 1521\)/);

    const changed = {
      ...after,
      collection: {
        ...after.collection,
        items: [after.collection.items[0], { ...after.collection.items[1], quantity: 999 }]
      }
    };
    const changedProblems = survivalProblems(seeded, changed);
    expect(changedProblems).toHaveLength(1);
    expect(changedProblems[0]).toMatch(/changed the quantity of "Oak logs" \(1000 → 999\)/);
  });

  it('names a changed saved item and a changed method field, including the share link', () => {
    const saved = { ...after, savedItems: [{ ...after.savedItems[0], quantity: 41 }] };
    const savedProblems = survivalProblems(seeded, saved);
    expect(savedProblems).toHaveLength(1);
    expect(savedProblems[0]).toMatch(/the saved item "Upgrade smoke logs".*lost its name or quantity/);

    const changedMethod = {
      ...after,
      method: { ...after.method, outputs: [{ id: 960, name: 'Plank', quantity: 100 }] }
    };
    const methodProblems = survivalProblems(seeded, changedMethod);
    expect(methodProblems).toHaveLength(2);
    expect(methodProblems[0]).toMatch(
      /the custom method "Upgrade smoke plank maker" \(id 7\) changed: outputs\[0\] \(Plank ×1\)/
    );
    expect(methodProblems[1]).toMatch(/the RS3M1 share link of "Upgrade smoke plank maker" \(id 7\) changed after the upgrade/);
  });

  it('names a method that moved to another id', () => {
    const moved = { ...after, method: { ...after.method, id: 12 } };
    const problems = survivalProblems(seeded, moved);
    expect(problems.some((line) => /moved from id 7 to id 12/.test(line))).toBe(true);
  });
});

// --- Stopping the relaunched app -------------------------------------------

describe('stopByPort', () => {
  it('kills the owner until the port is free, and reports failure when it never frees', async () => {
    const kills = [];
    const owners = [4242, 4242, null];
    const freed = await stopByPort(5100, {
      ownerOf: () => (owners.length > 0 ? owners.shift() : null),
      kill: (pid) => kills.push(pid),
      sleep: async () => {},
      attempts: 10
    });
    expect(freed).toBe(true);
    expect(kills).toEqual([4242, 4242]);

    const never = await stopByPort(5101, {
      ownerOf: () => 777,
      kill: () => {},
      sleep: async () => {},
      attempts: 3
    });
    expect(never).toBe(false);
  });
});

// --- The updater's own path -------------------------------------------------

describe('helperSpawnWithEnv', () => {
  it('passes file and args through and pins the scratch data dir and port on the environment', () => {
    const calls = [];
    const baseSpawn = (file, args, options) => {
      calls.push({ file, args, options });
      return { pid: 1 };
    };
    const spawn = helperSpawnWithEnv(baseSpawn, { dataDir: 'C:\\Temp\\rs-calc-upgrade-x\\data', port: 5050 });
    spawn('C:\\Windows\\System32\\cmd.exe', ['/d', '/s', '/c', '"ping -n 3 127.0.0.1 >nul & start "" "C:\\app.exe""'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true
    });
    expect(calls[0].file).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(calls[0].args[0]).toBe('/d');
    expect(calls[0].options.detached).toBe(true);
    expect(calls[0].options.windowsVerbatimArguments).toBe(true);
    expect(calls[0].options.env.RS_CALC_DATA_DIR).toBe('C:\\Temp\\rs-calc-upgrade-x\\data');
    expect(calls[0].options.env.RS_CALC_PORT).toBe('5050');
    // The player's own environment is not touched.
    expect(process.env.RS_CALC_DATA_DIR).toBeUndefined();
    expect(process.env.RS_CALC_PORT).toBeUndefined();
  });
});

describe('driveUpdater', () => {
  // A real createPortableUpdater at 2.0.0-beta.2 over fakes, offered
  // 2.0.0-beta.3 through the updater's own release list and asset flow.
  function updaterHarness({ assetChunks = ['NE', 'W'], digest = `sha256:${DIGEST_NEW}` } = {}) {
    const asset = portable(BETA3, { digest });
    const routes = {
      [UPDATER_RELEASES]: listing(beta2(), release(BETA3, { assets: [asset] })),
      [`${API}/releases/assets/${asset.id}`]: redirect(STORAGE),
      [STORAGE]: assetResponse(assetChunks)
    };
    const fsFake = fakeFs({ [LAUNCHER]: Buffer.from('OLD') });
    const spawn = jest.fn(() => ({ unref: jest.fn(), on: jest.fn() }));
    const updater = createPortableUpdater({
      currentVersion: BETA2,
      launcherPath: LAUNCHER,
      log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      fetch: fakeFetch(routes),
      fs: fsFake,
      spawn
    });
    return { updater, fsFake, spawn };
  }

  it('drives check, download, verify and swap: the new file takes the launcher place', async () => {
    const harness = updaterHarness();
    const { state } = await driveUpdater({ updater: harness.updater, expectedVersion: BETA3 });
    expect(state.status).toBe('swapped');
    expect(harness.fsFake.files.get(LAUNCHER).toString()).toBe('NEW');
    expect(harness.fsFake.files.get(`${LAUNCHER}.old`).toString()).toBe('OLD');
    // The detached helper is the updater's own: started once, unref'd.
    expect(harness.spawn).toHaveBeenCalledTimes(1);
  });

  it('refuses a download whose digest does not match the release, and swaps nothing', async () => {
    const harness = updaterHarness({ assetChunks: ['EVI'] });
    await expect(driveUpdater({ updater: harness.updater, expectedVersion: BETA3 })).rejects.toThrow(
      /the download of 2.0.0-beta.3 was not kept: .*does not match the SHA-256 digest/
    );
    // The launcher is untouched: nothing was run, nothing was swapped.
    expect(harness.fsFake.files.get(LAUNCHER).toString()).toBe('OLD');
    expect(harness.spawn).not.toHaveBeenCalled();
  });

  it('refuses a download whose release lists no digest', async () => {
    const harness = updaterHarness({ digest: null });
    await expect(driveUpdater({ updater: harness.updater, expectedVersion: BETA3 })).rejects.toThrow(
      /the download of 2.0.0-beta.3 was not kept: .*no SHA-256 digest/
    );
  });

  it('fails when the check offers another release than the one expected', async () => {
    const harness = updaterHarness();
    await expect(driveUpdater({ updater: harness.updater, expectedVersion: BETA4 })).rejects.toThrow(
      /the update check offered 2.0.0-beta.3 where 2.0.0-beta.4 was expected/
    );
    expect(harness.spawn).not.toHaveBeenCalled();
  });
});
