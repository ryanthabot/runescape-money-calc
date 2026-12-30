// backend/scripts/data-dir-guard.js -- issue #1490's structural safety rule.
// The audit and harvest tooling (review-batch.js, and review-sweep.js through
// its imported resolveDataDir) must refuse to run against the default data
// directory unless the run says where its data lives. The three cases the
// issue pins: an unset RS_CALC_DATA_DIR refuses before anything opens, a set
// one runs as today, and RS_CALC_ALLOW_DEFAULT_DATA_DIR=1 runs against the
// default directory on purpose. The app's own start path is not guarded:
// requiring models/database.js with the environment unset keeps working.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// The sandbox. The fixture database lives at the path the default-directory
// chain resolves to under a sandboxed APPDATA, so the override case runs the
// real script against "the default directory" without ever touching the
// real one.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-guard-'));
const sandboxAppData = path.join(sandbox, 'appdata');
const sandboxDefaultDataDir = path.join(sandboxAppData, 'runescape-calc', 'data');
const backendDataDir = path.resolve(__dirname, '..', 'scripts', '..', 'data');

// The fixture build uses the app's schema, and the app must never see an
// unset RS_CALC_DATA_DIR: point it at the sandboxed default directory
// before requiring anything app-side (test/setup.js's rule, to a chosen
// path, because the override case needs the fixture there).
process.env.RS_CALC_DATA_DIR = sandboxDefaultDataDir;
const { getDatabase } = require('../src/models/database');
const { ensureMethodColumns } = require('../src/services/methodsSeed');
const reviewLedger = require('../src/services/reviewLedger');
const guard = require('../scripts/data-dir-guard');
const { resolveDataDir } = require('../scripts/review-batch');

const BATCH_SCRIPT = path.join(__dirname, '..', 'scripts', 'review-batch.js');
const SWEEP_SCRIPT = path.join(__dirname, '..', 'scripts', 'review-sweep.js');
const METHOD_PAGE = 'Money making guide/Fletching logs';
const GUIDE_PAGE = 'Money making guide/Agility';

// One wiki method and one wiki guide still needing review, so a run that
// gets past the guard prints real rows. The column sets are the app's own
// (the schema files record them; the PRAGMA-guarded steps create them), the
// same shape reviewBatch.test.js inserts.
const db = getDatabase();
ensureMethodColumns(db);
reviewLedger.ensureReviewColumns(db);
db.prepare(
  `INSERT INTO methods (id, slug, name, source, wiki_page, version, version_label, variant_label,
                        variant_key, wiki_page_id, wiki_revision_id, wiki_url, review_status, review_reason)
   VALUES (@id, @slug, @name, @source, @wiki_page, @version, @version_label, @variant_label,
           @variant_key, @wiki_page_id, @wiki_revision_id, @wiki_url, @review_status, @review_reason)`
).run({
  id: 1,
  slug: null,
  name: 'Fletching logs (guard fixture)',
  source: 'wiki-mmg',
  wiki_page: METHOD_PAGE,
  version: null,
  version_label: null,
  variant_label: null,
  variant_key: null,
  wiki_page_id: 9001,
  wiki_revision_id: 2001,
  wiki_url: null,
  review_status: 'unreviewed',
  review_reason: null
});
db.prepare(
  `INSERT INTO guides (id, wiki_key, origin, name, wiki_page_id, wiki_revision_id,
                       review_status, review_reason)
   VALUES (@id, @wiki_key, @origin, @name, @wiki_page_id, @wiki_revision_id,
           @review_status, @review_reason)`
).run({
  id: 1,
  wiki_key: GUIDE_PAGE,
  origin: 'wiki',
  name: 'Agility (guard fixture)',
  wiki_page_id: 9002,
  wiki_revision_id: 2002,
  review_status: 'unreviewed',
  review_reason: null
});

// A child-process env with both guard variables gone, so a spawn proves the
// unset case no matter what the test runner itself exports.
function toolEnv(overrides = {}) {
  const env = { ...process.env };
  delete env.RS_CALC_DATA_DIR;
  delete env.RS_CALC_ALLOW_DEFAULT_DATA_DIR;
  return { ...env, ...overrides };
}

function listRowsFrom(stdout) {
  return stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

afterAll(() => {
  db.close();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

// --- The guard's three cases (unit, both platform branches) -------------------

describe('requireSafeDataDir', () => {
  it('case 1 - an unset RS_CALC_DATA_DIR refuses, naming the rule and the default directory', () => {
    let error = null;
    try {
      guard.requireSafeDataDir({ env: { APPDATA: sandboxAppData }, platform: 'win32' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(guard.DataDirGuardError);
    expect(error.message).toContain('refusing to run');
    expect(error.message).toContain('RS_CALC_DATA_DIR');
    expect(error.message).toContain('issue #1490');
    expect(error.message).toContain('RS_CALC_ALLOW_DEFAULT_DATA_DIR=1');
    // It names the directory it would have opened (the %APPDATA% chain).
    expect(error.message).toContain(path.join('runescape-calc', 'data'));
  });

  it('case 1 - the refusal fires on the non-Windows fallback chain too', () => {
    expect(() => guard.requireSafeDataDir({ env: { APPDATA: sandboxAppData }, platform: 'linux' })).toThrow(
      guard.DataDirGuardError
    );
  });

  it('case 2 - a set RS_CALC_DATA_DIR runs against the directory it names', () => {
    const scratch = path.join(sandbox, 'scratch-one');
    expect(guard.requireSafeDataDir({ env: { RS_CALC_DATA_DIR: scratch }, platform: 'win32' })).toEqual({
      dataDir: path.resolve(scratch),
      source: 'RS_CALC_DATA_DIR'
    });
  });

  it('case 3 - RS_CALC_ALLOW_DEFAULT_DATA_DIR=1 runs against the default directory', () => {
    expect(
      guard.requireSafeDataDir({
        env: { RS_CALC_ALLOW_DEFAULT_DATA_DIR: '1', APPDATA: sandboxAppData },
        platform: 'win32'
      })
    ).toEqual({ dataDir: sandboxDefaultDataDir, source: 'default' });
  });

  it('the override must be exactly "1"; any other value still refuses', () => {
    expect(() =>
      guard.requireSafeDataDir({ env: { RS_CALC_ALLOW_DEFAULT_DATA_DIR: 'yes' }, platform: 'win32' })
    ).toThrow(guard.DataDirGuardError);
    expect(() =>
      guard.requireSafeDataDir({ env: { RS_CALC_ALLOW_DEFAULT_DATA_DIR: '' }, platform: 'win32' })
    ).toThrow(guard.DataDirGuardError);
  });

  it('an explicit RS_CALC_DATA_DIR wins over the override', () => {
    const scratch = path.join(sandbox, 'scratch-two');
    expect(
      guard.requireSafeDataDir({
        env: { RS_CALC_DATA_DIR: scratch, RS_CALC_ALLOW_DEFAULT_DATA_DIR: '1', APPDATA: sandboxAppData },
        platform: 'win32'
      })
    ).toEqual({ dataDir: path.resolve(scratch), source: 'RS_CALC_DATA_DIR' });
  });
});

describe('defaultDataDir mirrors models/database.js resolution chain', () => {
  it('resolves %APPDATA%\\runescape-calc\\data on Windows', () => {
    expect(guard.defaultDataDir({ env: { APPDATA: sandboxAppData }, platform: 'win32' })).toBe(
      sandboxDefaultDataDir
    );
  });

  it('falls back to backend/data on Windows without APPDATA and off Windows', () => {
    expect(guard.defaultDataDir({ env: {}, platform: 'win32' })).toBe(backendDataDir);
    // APPDATA is ignored off Windows - the chain is the app's own.
    expect(guard.defaultDataDir({ env: { APPDATA: sandboxAppData }, platform: 'linux' })).toBe(backendDataDir);
  });
});

// --- The scripts' wiring -------------------------------------------------------

describe('review-batch.js resolveDataDir goes through the guard', () => {
  const saved = {
    data: process.env.RS_CALC_DATA_DIR,
    allow: process.env.RS_CALC_ALLOW_DEFAULT_DATA_DIR
  };
  afterEach(() => {
    if (saved.data === undefined) delete process.env.RS_CALC_DATA_DIR;
    else process.env.RS_CALC_DATA_DIR = saved.data;
    if (saved.allow === undefined) delete process.env.RS_CALC_ALLOW_DEFAULT_DATA_DIR;
    else process.env.RS_CALC_ALLOW_DEFAULT_DATA_DIR = saved.allow;
  });

  it('refuses when neither variable is set', () => {
    delete process.env.RS_CALC_DATA_DIR;
    delete process.env.RS_CALC_ALLOW_DEFAULT_DATA_DIR;
    expect(() => resolveDataDir()).toThrow(guard.DataDirGuardError);
  });

  it('answers the scratch directory RS_CALC_DATA_DIR names', () => {
    process.env.RS_CALC_DATA_DIR = path.join(sandbox, 'wired-scratch');
    delete process.env.RS_CALC_ALLOW_DEFAULT_DATA_DIR;
    expect(resolveDataDir()).toBe(path.resolve(sandbox, 'wired-scratch'));
  });
});

// --- The acceptance runs (real child processes) --------------------------------

describe('the acceptance runs', () => {
  // A fresh sandboxed APPDATA with nothing in it: the refuse case must leave
  // it exactly as it started - no directory created, no database opened.
  const refuseAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-guard-refuse-'));

  afterAll(() => {
    fs.rmSync(refuseAppData, { recursive: true, force: true });
  });

  it('review-batch.js batch 1 refuses an unset RS_CALC_DATA_DIR before opening anything', () => {
    const result = spawnSync(process.execPath, [BATCH_SCRIPT, 'batch', '1'], {
      env: toolEnv({ APPDATA: refuseAppData }),
      encoding: 'utf8'
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('refusing to run');
    expect(result.stderr).toContain('RS_CALC_DATA_DIR');
    expect(result.stderr).toContain('issue #1490');
    // Nothing was opened or created: the sandboxed default directory holds
    // no database and no folder.
    expect(fs.readdirSync(refuseAppData)).toEqual([]);
  });

  it('review-sweep.js check refuses an unset RS_CALC_DATA_DIR', () => {
    const result = spawnSync(process.execPath, [SWEEP_SCRIPT, 'check'], {
      env: toolEnv({ APPDATA: refuseAppData }),
      encoding: 'utf8'
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('review-sweep: refusing to run');
    expect(result.stderr).toContain('RS_CALC_DATA_DIR');
    expect(fs.readdirSync(refuseAppData)).toEqual([]);
  });

  it('review-batch.js list runs as today with RS_CALC_DATA_DIR set to a scratch directory', () => {
    const result = spawnSync(process.execPath, [BATCH_SCRIPT, 'list'], {
      env: toolEnv({ RS_CALC_DATA_DIR: sandboxDefaultDataDir }),
      encoding: 'utf8'
    });
    expect(result.status).toBe(0);
    const rows = listRowsFrom(result.stdout);
    // The audit order: kind, then page - the guide first, then the method,
    // with the ledger's own identityKey spelling.
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      kind: 'guide',
      page: GUIDE_PAGE,
      identityKey: `guide:rs3:${GUIDE_PAGE}:`
    });
    expect(rows[1]).toMatchObject({
      kind: 'method',
      page: METHOD_PAGE,
      identityKey: `method:rs3:${METHOD_PAGE}:`
    });
  });

  // The win32 override run proves the default-directory chain end to end:
  // the script, told only RS_CALC_ALLOW_DEFAULT_DATA_DIR=1, finds the
  // fixture at %APPDATA%\runescape-calc\data under the sandbox and runs
  // against it. Off Windows the chain falls back to backend/data inside the
  // checkout, which the suite must not write to - the chain itself is
  // pinned above with an injected platform, and this wiring is pinned on
  // the app's own platform here.
  (process.platform === 'win32' ? it : it.skip)(
    'review-batch.js list runs against the default directory when RS_CALC_ALLOW_DEFAULT_DATA_DIR=1',
    () => {
      const result = spawnSync(process.execPath, [BATCH_SCRIPT, 'list'], {
        env: toolEnv({ RS_CALC_ALLOW_DEFAULT_DATA_DIR: '1', APPDATA: sandboxAppData }),
        encoding: 'utf8'
      });
      expect(result.status).toBe(0);
      const rows = listRowsFrom(result.stdout);
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.page)).toEqual([GUIDE_PAGE, METHOD_PAGE]);
    }
  );
});

// --- The app path is not guarded -----------------------------------------------

// Kept last: it swaps the module registry for a fresh require.
describe('the app path stays unguarded (issue #1490 leaves the app start alone)', () => {
  it('requiring models/database.js with the environment unset neither refuses nor opens', () => {
    jest.resetModules();
    const saved = {
      data: process.env.RS_CALC_DATA_DIR,
      allow: process.env.RS_CALC_ALLOW_DEFAULT_DATA_DIR
    };
    delete process.env.RS_CALC_DATA_DIR;
    delete process.env.RS_CALC_ALLOW_DEFAULT_DATA_DIR;
    try {
      // The module loads and resolves lazily, exactly as before: the guard
      // lives in the tooling, never in the app's models.
      expect(() => require('../src/models/database')).not.toThrow();
    } finally {
      if (saved.data === undefined) delete process.env.RS_CALC_DATA_DIR;
      else process.env.RS_CALC_DATA_DIR = saved.data;
      if (saved.allow === undefined) delete process.env.RS_CALC_ALLOW_DEFAULT_DATA_DIR;
      else process.env.RS_CALC_ALLOW_DEFAULT_DATA_DIR = saved.allow;
    }
  });
});
