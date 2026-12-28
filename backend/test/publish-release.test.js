// Unit tests for scripts/publish-release.js, the release workflow's Publish
// step (issue #1279): electron-builder's per-target publishers race and each
// creates its own draft for the tag, with the assets split between them, and
// the step must end with exactly one release for the tag, published by its
// id and holding every required asset.
//
// The pure parts are tested directly. main() runs against a fake gh runner
// that keeps the release state in memory and throws on any command it does
// not model — so a call that resolves a release by tag, the shape that
// published the blockmap-only draft in the observed run, fails the suite
// instead of passing silently. No process is started; nothing reaches the
// network.
const {
  FEED,
  installerFor,
  portableFor,
  blockmapFor,
  versionFromTag,
  isPrereleaseTag,
  requiredAssetsFor,
  expectedAssetsFor,
  releaseAssetNames,
  scoreRelease,
  chooseRelease,
  missingAssets,
  publishPayload,
  parseArgs,
  main
} = require('../../scripts/publish-release');

const path = require('path');

const REPO = 'ryanthabot/runescape-money-calc';
const TAG = 'v2.0.0-beta.3';
const VERSION = '2.0.0-beta.3';
const INSTALLER = `RuneScape-Money-Calc-Setup-${VERSION}.exe`;
const PORTABLE = `RuneScape-Money-Calc-${VERSION}.exe`;
const BLOCKMAP = `${INSTALLER}.blockmap`;
const NOTES = '## Fixes\n\n- the publish race (#1279)\n';

/**
 * A release shaped like the GitHub API answers, with the asset names
 * shorthand the fixtures use.
 *
 * @param {number} id
 * @param {string[]} assets
 * @param {{ tag?: string, draft?: boolean, prerelease?: boolean }} [options]
 * @returns {object}
 */
const release = (id, assets, options = {}) => ({
  id,
  tag_name: options.tag || TAG,
  draft: options.draft !== false,
  prerelease: Boolean(options.prerelease),
  name: options.tag || TAG,
  body: '',
  html_url: `https://github.com/${REPO}/releases/${id}`,
  assets: assets.map((name) => ({ name }))
});

/**
 * A fake gh runner holding the release state. Every call is recorded, and
 * anything the model does not know — including any `gh release ...`
 * subcommand, which resolves by tag — throws, so the suite fails loudly
 * when the script reaches outside what these tests pin.
 *
 * @param {object[]} releases  Mutated in place.
 * @param {{ ignorePatch?: boolean, failDeletes?: boolean }} [options]
 * @returns {{ runGh: Function, calls: Array<{ args: string[], input?: string }> }}
 */
function fakeGh(releases, options = {}) {
  const calls = [];
  const fail = (message) => {
    throw new Error(`fake gh: ${message}`);
  };
  const runGh = (args, { input } = {}) => {
    calls.push({ args, input });
    const methodAt = args.indexOf('-X');
    const method = methodAt === -1 ? 'GET' : args[methodAt + 1];
    const url = methodAt === -1 ? args[1] : args[methodAt + 2];
    if (args[0] !== 'api') return fail(`not an api call: gh ${args.join(' ')}`);
    if (method === 'GET' && url === `repos/${REPO}/releases?per_page=100`) {
      return { status: 0, stdout: JSON.stringify(releases), stderr: '' };
    }
    const one = new RegExp(`^repos/${REPO}/releases/(\\d+)$`).exec(url);
    const found = one ? releases.find((r) => r.id === Number(one[1])) : null;
    if (method === 'GET' && one) {
      if (!found) return fail(`no release ${url}`);
      // readOne lets a test make the verification's read differ from what
      // was published, as it would if an asset vanished on the way out.
      return { status: 0, stdout: JSON.stringify(options.readOne ? options.readOne(found) : found), stderr: '' };
    }
    if (method === 'PATCH' && one) {
      if (!found) return fail(`no release ${url}`);
      if (!options.ignorePatch) Object.assign(found, JSON.parse(input));
      return { status: 0, stdout: JSON.stringify(found), stderr: '' };
    }
    if (method === 'DELETE' && one) {
      if (!found) return fail(`no release ${url}`);
      if (options.failDeletes) throw new Error(`gh ${args.join(' ')} failed with exit code 1: delete refused`);
      releases.splice(
        releases.findIndex((r) => r.id === Number(one[1])),
        1
      );
      return { status: 0, stdout: '', stderr: '' };
    }
    const upload = new RegExp(`^https://uploads\\.github\\.com/repos/${REPO}/releases/(\\d+)/assets\\?name=([^&]+)$`).exec(url);
    if (method === 'POST' && upload) {
      const uploadTarget = releases.find((r) => r.id === Number(upload[1]));
      if (!uploadTarget) return fail(`no release ${url}`);
      const name = decodeURIComponent(upload[2]);
      uploadTarget.assets.push({ name });
      return { status: 0, stdout: JSON.stringify({ name }), stderr: '' };
    }
    return fail(`unsupported call: gh ${args.join(' ')}`);
  };
  return { runGh, calls };
}

/** The args of the recorded calls, one "METHOD url" per line, for asserting the sequence. */
const callShape = (calls) =>
  calls.map(({ args }) => {
    const methodAt = args.indexOf('-X');
    return `${methodAt === -1 ? 'GET' : args[methodAt + 1]} ${methodAt === -1 ? args[1] : args[methodAt + 2]}`;
  });

const callOf = (calls, method) =>
  calls.filter(({ args }) => {
    const methodAt = args.indexOf('-X');
    return (methodAt === -1 ? 'GET' : args[methodAt + 1]) === method;
  });

describe('versionFromTag', () => {
  it('reads the version, with or without the leading v', () => {
    expect(versionFromTag('v2.0.0-beta.3')).toBe('2.0.0-beta.3');
    expect(versionFromTag('v2.0.0')).toBe('2.0.0');
    expect(versionFromTag('2.0.0-beta.3')).toBe('2.0.0-beta.3');
    expect(versionFromTag(' v2.0.0 ')).toBe('2.0.0');
  });

  it('answers null for anything that is not a release tag', () => {
    expect(versionFromTag('v2')).toBeNull();
    expect(versionFromTag('v2.0')).toBeNull();
    expect(versionFromTag('v2.0.0.0')).toBeNull();
    expect(versionFromTag('release-1')).toBeNull();
    expect(versionFromTag('v2.0.0-beta.3 extra')).toBeNull();
    expect(versionFromTag('')).toBeNull();
    expect(versionFromTag(null)).toBeNull();
    expect(versionFromTag(undefined)).toBeNull();
  });
});

describe('isPrereleaseTag', () => {
  it('is true for a tag with a prerelease part and false for a final one', () => {
    expect(isPrereleaseTag('v2.0.0-beta.1')).toBe(true);
    expect(isPrereleaseTag('2.0.0-rc.1')).toBe(true);
    expect(isPrereleaseTag('v2.0.0')).toBe(false);
    expect(isPrereleaseTag('2.0.0')).toBe(false);
  });
});

describe('the assets of a version', () => {
  it('names the installer, the portable exe and the feed as the required ones', () => {
    expect(installerFor('2.0.0-beta.3')).toBe('RuneScape-Money-Calc-Setup-2.0.0-beta.3.exe');
    expect(portableFor('2.0.0-beta.3')).toBe('RuneScape-Money-Calc-2.0.0-beta.3.exe');
    expect(FEED).toBe('latest.yml');
    expect(requiredAssetsFor('2.0.0-beta.3')).toEqual([
      'RuneScape-Money-Calc-Setup-2.0.0-beta.3.exe',
      'RuneScape-Money-Calc-2.0.0-beta.3.exe',
      'latest.yml'
    ]);
  });

  it('expects the installer blockmap beside them, without requiring it', () => {
    expect(blockmapFor('2.0.0-beta.3')).toBe('RuneScape-Money-Calc-Setup-2.0.0-beta.3.exe.blockmap');
    expect(expectedAssetsFor('2.0.0-beta.3')).toEqual([
      ...requiredAssetsFor('2.0.0-beta.3'),
      'RuneScape-Money-Calc-Setup-2.0.0-beta.3.exe.blockmap'
    ]);
  });
});

describe('releaseAssetNames', () => {
  it('reads the names of a release\'s assets and answers none for a missing list', () => {
    expect(releaseAssetNames({ assets: [{ name: 'latest.yml' }, { name: 'a.exe' }] })).toEqual([
      'latest.yml',
      'a.exe'
    ]);
    expect(releaseAssetNames({ assets: null })).toEqual([]);
    expect(releaseAssetNames({})).toEqual([]);
  });
});

describe('scoreRelease and chooseRelease', () => {
  const a = release(500096269, [BLOCKMAP]);
  const b = release(500096270, [FEED, PORTABLE, INSTALLER]);
  const required = requiredAssetsFor(VERSION);

  it('scores a release by the required assets it holds', () => {
    expect(scoreRelease(a, required)).toBe(0);
    expect(scoreRelease(b, required)).toBe(3);
  });

  it('keeps the draft holding the most required assets — the observed run\'s winner', () => {
    expect(chooseRelease([a, b], required).id).toBe(500096270);
    expect(chooseRelease([b, a], required).id).toBe(500096270);
  });

  it('keeps the installer\'s draft over the portable-only one when the assets split', () => {
    const installer = release(1, [INSTALLER, FEED, BLOCKMAP]);
    const portable = release(2, [PORTABLE]);
    expect(chooseRelease([installer, portable], required).id).toBe(1);
  });

  it('breaks a tie by the first created, the lowest id', () => {
    const older = release(1, [INSTALLER]);
    const newer = release(2, [PORTABLE]);
    expect(chooseRelease([newer, older], required).id).toBe(1);
  });

  it('answers null for an empty list and leaves the list itself untouched', () => {
    expect(chooseRelease([], required)).toBeNull();
    const list = [a, b];
    chooseRelease(list, required);
    expect(list.map((r) => r.id)).toEqual([500096269, 500096270]);
  });
});

describe('missingAssets', () => {
  it('lists the expected assets the release lacks, in order', () => {
    expect(missingAssets(release(1, [INSTALLER, PORTABLE, FEED, BLOCKMAP]), expectedAssetsFor(VERSION))).toEqual([]);
    expect(missingAssets(release(1, [INSTALLER]), expectedAssetsFor(VERSION))).toEqual([
      PORTABLE,
      FEED,
      BLOCKMAP
    ]);
  });
});

describe('publishPayload', () => {
  it('publishes a beta as a pre-release and a final version as a full release, never a draft', () => {
    expect(publishPayload({ prerelease: true })).toEqual({ draft: false, prerelease: true });
    expect(publishPayload({ prerelease: false })).toEqual({ draft: false, prerelease: false });
  });

  it('carries the notes when there are any and no body key when there are not', () => {
    expect(publishPayload({ prerelease: true, body: NOTES })).toEqual({
      draft: false,
      prerelease: true,
      body: NOTES
    });
    expect('body' in publishPayload({ prerelease: false })).toBe(false);
  });
});

describe('parseArgs', () => {
  it('reads the four options and defaults the rest to null', () => {
    expect(
      parseArgs(['--tag', 'v1.2.3', '--repo', 'o/r', '--notes-file', 'notes.md', '--dist', 'dist-desktop'])
    ).toEqual({ tag: 'v1.2.3', repo: 'o/r', notesFile: 'notes.md', dist: 'dist-desktop', help: false });
    expect(parseArgs(['--tag', 'v1.2.3'])).toEqual({
      tag: 'v1.2.3',
      repo: null,
      notesFile: null,
      dist: null,
      help: false
    });
    expect(parseArgs(['--help'])).toEqual({ tag: null, repo: null, notesFile: null, dist: null, help: true });
  });

  it('throws without a tag, on an unknown argument and on a flag with no value', () => {
    expect(() => parseArgs([])).toThrow('--tag is required');
    expect(() => parseArgs(['--tag'])).toThrow('--tag needs a value');
    expect(() => parseArgs(['--tag', 'v1.2.3', '--repo'])).toThrow('--repo needs a value');
    expect(() => parseArgs(['--tag', 'v1.2.3', 'v1.2.3'])).toThrow('unknown argument');
  });
});

describe('main — the two drafts of the observed v2.0.0-beta.3 run', () => {
  // Fresh drafts for every test: main mutates the state it works on, and a
  // test that found an already-published release would change the next one.
  const observedDrafts = () => [
    release(500096269, [BLOCKMAP]),
    release(500096270, [FEED, PORTABLE, INSTALLER])
  ];

  it('keeps the complete draft, tops it up from --dist, discards the other and publishes it by id', () => {
    const [blockmapOnly, complete] = observedDrafts();
    const gh = fakeGh([blockmapOnly, complete]);
    const exitCode = main(['--tag', TAG, '--repo', REPO, '--notes-file', 'notes.md', '--dist', 'dist-desktop'], {
      runGh: gh.runGh,
      fileExists: (filePath) => filePath === path.join('dist-desktop', BLOCKMAP),
      readNotes: () => NOTES,
      log: () => {},
      error: () => {},
      env: {}
    });

    expect(exitCode).toBe(0);
    // One release for the tag, published, whole — the blockmap re-uploaded
    // from the folder the build wrote it into.
    const deletions = callOf(gh.calls, 'DELETE');
    expect(deletions).toHaveLength(1);
    expect(deletions[0].args[deletions[0].args.indexOf('-X') + 2]).toBe(`repos/${REPO}/releases/500096269`);
    const patches = callOf(gh.calls, 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0].args[patches[0].args.indexOf('-X') + 2]).toBe(`repos/${REPO}/releases/500096270`);
    expect(JSON.parse(patches[0].input)).toEqual({ draft: false, prerelease: true, body: NOTES });
    const uploads = callOf(gh.calls, 'POST');
    expect(uploads).toHaveLength(1);
    expect(uploads[0].args[uploads[0].args.indexOf('-X') + 2]).toBe(
      `https://uploads.github.com/repos/${REPO}/releases/500096270/assets?name=${encodeURIComponent(BLOCKMAP)}`
    );
    expect(uploads[0].args[uploads[0].args.indexOf('--input') + 1]).toBe(path.join('dist-desktop', BLOCKMAP));
    // Every call went to the API by id; nothing resolved the tag.
    for (const { args } of gh.calls) expect(args[0]).toBe('api');
  });

  it('leaves the state as the acceptance criteria describe it', () => {
    const [blockmapOnly, complete] = observedDrafts();
    const releases = [blockmapOnly, complete];
    const gh = fakeGh(releases);
    main(['--tag', TAG, '--repo', REPO, '--notes-file', 'notes.md', '--dist', 'dist-desktop'], {
      runGh: gh.runGh,
      fileExists: () => true,
      readNotes: () => NOTES,
      log: () => {},
      error: () => {},
      env: {}
    });
    // The discarded draft is gone; exactly one release for the tag remains.
    expect(releases.map((r) => r.id)).toEqual([500096270]);
    expect(complete.draft).toBe(false);
    expect(complete.prerelease).toBe(true);
    expect(complete.body).toBe(NOTES);
    expect(complete.assets.map((asset) => asset.name).sort()).toEqual(
      [...requiredAssetsFor(VERSION), BLOCKMAP].sort()
    );
  });

  it('publishes without the blockmap when there is no --dist, and still succeeds', () => {
    const [blockmapOnly, complete] = observedDrafts();
    const gh = fakeGh([blockmapOnly, complete]);
    const errors = [];
    const exitCode = main(['--tag', TAG, '--repo', REPO, '--notes-file', 'notes.md'], {
      runGh: gh.runGh,
      readNotes: () => NOTES,
      log: () => {},
      error: (message) => errors.push(message),
      env: {}
    });
    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(complete.draft).toBe(false);
    expect(complete.assets.map((asset) => asset.name).sort()).toEqual(requiredAssetsFor(VERSION).sort());
    expect(callOf(gh.calls, 'POST')).toHaveLength(0);
  });

  it('records the whole sequence: list, upload, discard, publish, verify', () => {
    const [blockmapOnly, complete] = observedDrafts();
    const gh = fakeGh([blockmapOnly, complete]);
    main(['--tag', TAG, '--repo', REPO, '--notes-file', 'notes.md', '--dist', 'dist-desktop'], {
      runGh: gh.runGh,
      fileExists: () => true,
      readNotes: () => NOTES,
      log: () => {},
      error: () => {},
      env: {}
    });
    expect(callShape(gh.calls)).toEqual([
      `GET repos/${REPO}/releases?per_page=100`,
      `POST https://uploads.github.com/repos/${REPO}/releases/500096270/assets?name=${encodeURIComponent(BLOCKMAP)}`,
      `DELETE repos/${REPO}/releases/500096269`,
      `PATCH repos/${REPO}/releases/500096270`,
      `GET repos/${REPO}/releases/500096270`,
      `GET repos/${REPO}/releases?per_page=100`
    ]);
  });
});

describe('main — assets split between two drafts, healed from --dist', () => {
  it('uploads the scattered asset to the kept release before discarding its draft', () => {
    const installerSide = release(1, [INSTALLER, FEED, BLOCKMAP]);
    const portableSide = release(2, [PORTABLE]);
    const releases = [installerSide, portableSide];
    const gh = fakeGh(releases);
    const exitCode = main(['--tag', TAG, '--repo', REPO, '--dist', 'dist-desktop'], {
      runGh: gh.runGh,
      fileExists: (filePath) => filePath === path.join('dist-desktop', PORTABLE),
      log: () => {},
      error: () => {},
      env: {}
    });
    expect(exitCode).toBe(0);
    expect(installerSide.draft).toBe(false);
    expect(installerSide.prerelease).toBe(true);
    expect(installerSide.assets.map((asset) => asset.name)).toContain(PORTABLE);
    // The draft that carried the scattered asset is gone.
    expect(releases.map((r) => r.id)).toEqual([1]);
  });

  it('fails before discarding anything when a required asset has no file to upload from', () => {
    const installerSide = release(1, [INSTALLER, FEED]);
    const portableSide = release(2, [PORTABLE]);
    const gh = fakeGh([installerSide, portableSide]);
    const errors = [];
    const exitCode = main(['--tag', TAG, '--repo', REPO, '--dist', 'dist-desktop'], {
      runGh: gh.runGh,
      fileExists: () => false,
      log: () => {},
      error: (message) => errors.push(message),
      env: {}
    });
    expect(exitCode).toBe(1);
    expect(errors[0]).toContain(`missing ${PORTABLE}`);
    expect(errors[0]).toContain('Nothing was changed');
    expect(callOf(gh.calls, 'DELETE')).toHaveLength(0);
    expect(callOf(gh.calls, 'PATCH')).toHaveLength(0);
    expect(installerSide.draft).toBe(true);
    expect(portableSide.draft).toBe(true);
  });
});

describe('main — states that change nothing and fail', () => {
  it('fails when no release carries the tag', () => {
    const other = release(1, [INSTALLER], { tag: 'v1.0.0' });
    const gh = fakeGh([other]);
    const errors = [];
    const exitCode = main(['--tag', TAG, '--repo', REPO], {
      runGh: gh.runGh,
      log: () => {},
      error: (message) => errors.push(message),
      env: {}
    });
    expect(exitCode).toBe(1);
    expect(errors[0]).toContain(`no release for ${TAG}`);
    expect(other.draft).toBe(true);
  });

  it('fails without touching anything when a release for the tag is already published', () => {
    const published = release(1, [INSTALLER, PORTABLE, FEED], { draft: false });
    const draft = release(2, [BLOCKMAP]);
    const gh = fakeGh([published, draft]);
    const errors = [];
    const exitCode = main(['--tag', TAG, '--repo', REPO], {
      runGh: gh.runGh,
      log: () => {},
      error: (message) => errors.push(message),
      env: {}
    });
    expect(exitCode).toBe(1);
    expect(errors[0]).toContain('already published');
    expect(errors[0]).toContain('Nothing was changed');
    expect(callOf(gh.calls, 'DELETE')).toHaveLength(0);
    expect(callOf(gh.calls, 'PATCH')).toHaveLength(0);
    expect(callOf(gh.calls, 'POST')).toHaveLength(0);
    expect(published.draft).toBe(false);
    expect(draft.draft).toBe(true);
  });

  it('fails on a tag that is not a version and without a repository', () => {
    const gh = fakeGh([]);
    expect(
      main(['--tag', 'not-a-version', '--repo', REPO], { runGh: gh.runGh, log: () => {}, error: () => {}, env: {} })
    ).toBe(1);
    // Without --repo and without GITHUB_REPOSITORY there is no repository
    // to publish in.
    const errors = [];
    expect(
      main(['--tag', TAG], { runGh: gh.runGh, log: () => {}, error: (message) => errors.push(message), env: {} })
    ).toBe(1);
    expect(errors[0]).toContain('no repository');
    // Without --repo the repository comes from GITHUB_REPOSITORY.
    const ok = fakeGh([release(1, [INSTALLER, PORTABLE, FEED])]);
    expect(
      main(['--tag', TAG, '--notes-file', 'notes.md'], {
        runGh: ok.runGh,
        readNotes: () => NOTES,
        log: () => {},
        error: () => {},
        env: { GITHUB_REPOSITORY: REPO }
      })
    ).toBe(0);
  });
});

describe('main — verification (the run fails on what is public when the release is not whole)', () => {
  it('fails when the publish does not stick and the release stays a draft', () => {
    const sole = release(1, [INSTALLER, PORTABLE, FEED]);
    const gh = fakeGh([sole], { ignorePatch: true });
    const errors = [];
    const exitCode = main(['--tag', TAG, '--repo', REPO, '--dist', 'dist-desktop'], {
      runGh: gh.runGh,
      fileExists: () => true,
      log: () => {},
      error: (message) => errors.push(message),
      env: {}
    });
    expect(exitCode).toBe(1);
    expect(errors.join('\n')).toContain('release 1 is still a draft');
  });

  it('fails when a required asset is missing after publishing', () => {
    // The verification re-reads what is public after the PATCH. The fake
    // serves that read without the feed, as it would if the asset had
    // vanished between publish and verify — the run must fail on it.
    const sole = release(1, [INSTALLER, PORTABLE, FEED]);
    const gh = fakeGh([sole], {
      readOne: (found) => ({ ...found, assets: found.assets.filter((asset) => asset.name !== FEED) })
    });
    const errors = [];
    const exitCode = main(['--tag', TAG, '--repo', REPO], {
      runGh: gh.runGh,
      log: () => {},
      error: (message) => errors.push(message),
      env: {}
    });
    expect(exitCode).toBe(1);
    expect(errors.join('\n')).toContain(`lacks ${FEED}`);
  });

  it('fails and does not publish when a draft cannot be discarded', () => {
    const sole = release(1, [INSTALLER, PORTABLE, FEED]);
    const straggler = release(2, []);
    const gh = fakeGh([sole, straggler], { failDeletes: true });
    const errors = [];
    const exitCode = main(['--tag', TAG, '--repo', REPO], {
      runGh: gh.runGh,
      log: () => {},
      error: (message) => errors.push(message),
      env: {}
    });
    expect(exitCode).toBe(1);
    // The delete fails before the publish: nothing is published while a
    // second release for the tag would remain.
    expect(callOf(gh.calls, 'PATCH')).toHaveLength(0);
    expect(errors.join('\n')).toContain('delete refused');
  });

  it('succeeds once for a final tag, as a full release', () => {
    const installer = 'RuneScape-Money-Calc-Setup-2.0.0.exe';
    const portable = 'RuneScape-Money-Calc-2.0.0.exe';
    const sole = release(1, [installer, portable, FEED, `${installer}.blockmap`], { tag: 'v2.0.0' });
    const gh = fakeGh([sole]);
    const exitCode = main(['--tag', 'v2.0.0', '--repo', REPO, '--dist', 'dist-desktop'], {
      runGh: gh.runGh,
      fileExists: () => true,
      log: () => {},
      error: () => {},
      env: {}
    });
    expect(exitCode).toBe(0);
    expect(sole.draft).toBe(false);
    expect(sole.prerelease).toBe(false);
  });
});
