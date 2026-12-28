'use strict';

// The two release steps of .github/workflows/release.yml. electron-builder
// can leave one tag's files on two releases: v2.0.0-beta.1 was published
// without its blockmap, and v2.0.0-beta.2 holding only the blockmap, with
// the installer, the portable exe and latest.yml left on a draft. So the
// workflow removes every release that names the tag before a rebuild, and
// its Publish step publishes the release that holds the most files, after
// moving over what only the others have. The two scripts are read from the
// workflow as it stands and run under bash with a stand-in gh
// (test/fakeGh.js): the calls they make and the releases they leave are
// asserted below, on the two shapes above and on the others they can meet.
//
// Nothing here touches GitHub: the stand-in is first on the PATH, the only
// token is a dummy, and gh's configuration is pointed at an empty folder.
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.setTimeout(60000);

const root = path.resolve(__dirname, '..', '..');
// Line endings differ between checkouts; bash wants none but LF.
const workflow = fs
  .readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8')
  .replace(/\r\n/g, '\n');

const RESET = 'Reset any earlier release for this tag';
const PUBLISH = 'Publish';
const REPOSITORY = 'example/release';
const NOTES = '## Features\n\n- feat: something (#1)\n\nBuilds are unsigned until the owner provides a certificate.\n';
const TAG2 = 'v2.0.0-beta.2';
const TAG1 = 'v2.0.0-beta.1';

const filesFor = (version) => ({
  installer: `RuneScape-Money-Calc-Setup-${version}.exe`,
  blockmap: `RuneScape-Money-Calc-Setup-${version}.exe.blockmap`,
  portable: `RuneScape-Money-Calc-${version}.exe`,
  feed: 'latest.yml'
});
const FOUR = (files) => [files.blockmap, files.feed, files.installer, files.portable].sort();
const F2 = filesFor('2.0.0-beta.2');
const F1 = filesFor('2.0.0-beta.1');
const F0 = filesFor('2.0.0');

// What the two tags were left as, in the order the list returns them.
// v2.0.0-beta.2: the published pre-release holds the blockmap only.
const BETA2 = [
  { id: 488859698, draft: true, prerelease: false, assets: [F2.feed, F2.portable, F2.installer] },
  { id: 488859697, draft: false, prerelease: true, assets: [F2.blockmap] }
];
// v2.0.0-beta.1: published without its blockmap, which sat on a draft.
const BETA1 = [
  { id: 488507776, draft: true, prerelease: false, assets: [F1.blockmap] },
  { id: 488507772, draft: false, prerelease: true, assets: [F1.feed, F1.portable, F1.installer] }
];
// The v2.0.0-beta.2 releases as the list returns them while another tag
// is being released.
const OTHER_TAG = BETA2.map((release) => ({ ...release, tag: TAG2 }));

// The `run:` script of a step, by name, without its indentation. No YAML
// parser is installed for the backend tests, so the block is read by its
// indentation: it ends at the first line indented no further than `run:`.
function stepBlock(name) {
  const lines = workflow.split('\n');
  const start = lines.indexOf(`      - name: ${name}`);
  if (start === -1) return null;
  const end = lines.findIndex((line, index) => index > start && /^ {0,6}\S/.test(line));
  const block = lines.slice(start, end === -1 ? lines.length : end);
  const inline = block.find((line) => line.startsWith('        run: '));
  const runAt = block.indexOf('        run: |');
  if (runAt === -1) {
    return inline ? { text: block.join('\n'), script: inline.slice('        run: '.length) } : null;
  }
  const script = [];
  for (const line of block.slice(runAt + 1)) {
    if (line !== '' && !line.startsWith('          ')) break;
    script.push(line.slice(10));
  }
  return { text: block.join('\n'), script: script.join('\n') };
}

const scriptOf = (name) => {
  const block = stepBlock(name);
  return block ? block.script : '';
};

// Bash as the workflow's `shell: bash` has it: Git's, on windows-latest.
function findBash() {
  let candidate = 'bash';
  if (process.platform === 'win32') {
    // A bare `bash` on a Windows PATH can be the WSL launcher, so Git's own
    // is taken from the Git installation instead.
    try {
      const execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
      const gitRoot = path.resolve(execPath, '..', '..', '..');
      candidate = ['bin', 'usr/bin']
        .map((folder) => path.join(gitRoot, folder, 'bash.exe'))
        .find((file) => fs.existsSync(file));
    } catch {
      candidate = undefined;
    }
  }
  if (!candidate) return null;
  // The steps use mapfile, which bash 3 (a macOS default) lacks.
  const version = spawnSync(candidate, ['--noprofile', '--norc', '-c', 'echo "$BASH_VERSION"'], {
    encoding: 'utf8',
    windowsHide: true
  });
  const major = Number((version.stdout || '').split('.')[0]);
  return major >= 4 ? candidate : null;
}

const bash = findBash();
const created = [];
afterAll(() => {
  created.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

// A path bash and node both take as it stands.
const forBash = (value) => (process.platform === 'win32' ? value.replace(/\\/g, '/') : value);

// The GitHub side of a workflow run, as the steps see it: a scratch folder
// with the releases, their files, the call log and the notes, the stand-in
// first on the PATH, and the environment the runner gives the steps.
function standIn(tag, faults = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-release-'));
  created.push(dir);
  const folders = {};
  for (const name of ['bin', 'assets', 'runner-temp', 'gh-config']) {
    folders[name] = path.join(dir, name);
    fs.mkdirSync(folders[name]);
  }
  const files = {
    state: path.join(dir, 'state.json'),
    log: path.join(dir, 'calls.log'),
    script: path.join(dir, 'step.sh')
  };
  fs.writeFileSync(path.join(folders['runner-temp'], 'release-notes.md'), NOTES);
  // The stand-in, as `gh` on the PATH: a shell script that is node running
  // it with the same arguments.
  fs.writeFileSync(path.join(folders.bin, 'gh'), '#!/bin/sh\nexec node "$FAKE_GH_SCRIPT" "$@"\n');
  if (process.platform !== 'win32') fs.chmodSync(path.join(folders.bin, 'gh'), 0o755);

  let nextId = 5000;
  const assets = {};

  // The releases, in the order the list returns them. Every asset gets an
  // id and bytes of its own, with CR, LF and NUL among them.
  function seed(releases) {
    fs.writeFileSync(
      files.state,
      JSON.stringify(
        releases.map((release) => ({
          id: release.id,
          tag_name: release.tag || tag,
          // electron-builder names a release after the version.
          name: release.tag || tag.replace(/^v/, ''),
          draft: release.draft,
          prerelease: Boolean(release.prerelease),
          body: release.body || '',
          assets: release.assets.map((name) => {
            nextId += 1;
            const bytes = Buffer.concat([
              Buffer.from(`${release.id}:${name}`, 'utf8'),
              Buffer.from([0x00, 0x0d, 0x0a, 0x1a]),
              Buffer.from({ length: 256 }, (_, index) => index)
            ]);
            fs.writeFileSync(path.join(folders.assets, String(nextId)), bytes);
            assets[name] = { id: nextId, bytes };
            return { id: nextId, name };
          })
        }))
      )
    );
    fs.writeFileSync(files.log, '');
  }

  // Runs a script the way the runner does, `bash -eo pipefail`, and reads
  // back the calls that were made and the releases that are left.
  function run(script, moreFaults = {}) {
    fs.writeFileSync(files.script, script);
    const env = { ...process.env };
    // Windows spells the variable either way; the one present is replaced.
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
    env[pathKey] = `${folders.bin}${path.delimiter}${env[pathKey]}`;
    delete env.GITHUB_TOKEN;
    Object.assign(
      env,
      {
        GITHUB_REPOSITORY: REPOSITORY,
        RELEASE_TAG: tag,
        RUNNER_TEMP: folders['runner-temp'],
        GH_TOKEN: 'not-a-token',
        GH_CONFIG_DIR: folders['gh-config'],
        FAKE_GH_STATE: files.state,
        FAKE_GH_ASSETS: folders.assets,
        FAKE_GH_LOG: files.log,
        FAKE_GH_SCRIPT: forBash(path.join(__dirname, 'fakeGh.js'))
      },
      faults,
      moreFaults
    );

    const result = spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', forBash(files.script)], {
      env,
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true
    });
    if (result.error) throw result.error;
    if (!fs.existsSync(files.log) || fs.statSync(files.log).size === 0) {
      throw new Error(`the stand-in gh was not called. bash said: ${result.stderr}`);
    }
    const calls = fs
      .readFileSync(files.log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      calls,
      // The calls as short lines, to compare whole sequences at a glance.
      trace: calls.map((call) => {
        if (call.command !== 'api') return `${call.command} ${call.files ? call.files.join(', ') : call.tag}`;
        return `${call.method} ${call.endpoint.replace(`repos/${REPOSITORY}/`, '')}`;
      }),
      patch: (calls.find((call) => call.method === 'PATCH') || {}).fields,
      releases: JSON.parse(fs.readFileSync(files.state, 'utf8')),
      assets,
      assetsDir: folders.assets,
      seed,
      run
    };
  }

  return { seed, run };
}

// Runs one step against fresh releases.
function runStep(script, { tag, releases, faults }) {
  const place = standIn(tag, faults);
  place.seed(releases);
  return place.run(script);
}

function expectSuccess(result) {
  if (result.status !== 0) {
    throw new Error(
      `the step ended with status ${result.status}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`
    );
  }
  return result;
}

const named = (result, tag) => result.releases.filter((release) => release.tag_name === tag);
const assetNames = (release) => release.assets.map((asset) => asset.name).sort();
const assetNamed = (release, name) => release.assets.find((asset) => asset.name === name);
const publishedAs = (id, tag, prerelease) => ({ id, tag_name: tag, name: tag, draft: false, prerelease, body: NOTES });
const bytesOf = (result, asset) => fs.readFileSync(path.join(result.assetsDir, String(asset.id)));
const code = (script) => script.replace(/^\s*#.*$/gm, '');

describe('the release workflow', () => {
  const steps = [...workflow.matchAll(/^ {6}- name: (.+)$/gm)].map((match) => match[1]);
  const reset = stepBlock(RESET);
  const publish = stepBlock(PUBLISH);

  it('resets the tag after the notes and before the build, then publishes', () => {
    const notesAt = steps.indexOf('Release notes');
    const resetAt = steps.indexOf(RESET);
    expect(notesAt).toBeGreaterThan(-1);
    expect(resetAt).toBe(notesAt + 1);
    expect(steps.indexOf('Build and upload')).toBe(resetAt + 1);
    expect(steps[steps.length - 1]).toBe(PUBLISH);
    // The gate a run has to pass first is still there, before the notes.
    expect(steps.slice(0, notesAt)).toEqual(
      expect.arrayContaining([
        'Check the tag matches the app version',
        'Lint',
        'Backend tests',
        'Frontend tests',
        'Frontend build'
      ])
    );
  });

  it('keeps its triggers, one run per tag, and write access to the contents', () => {
    expect(workflow).toContain("tags: ['v*']");
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toContain(
      "group: release-${{ github.event_name == 'workflow_dispatch' && inputs.tag || github.ref_name }}"
    );
    expect(workflow).toContain('cancel-in-progress: false');
    expect(workflow).toContain('permissions:\n  contents: write\n');
    expect(workflow).toContain('shell: bash');
  });

  it('keeps uploading to a draft release for the tag', () => {
    const build = stepBlock('Build and upload');
    expect(build.text).toContain('EP_DRAFT: true');
    expect(build.text).toContain('CI_COMMIT_TAG: ${{ env.RELEASE_TAG }}');
    expect(build.script).toBe('npm run build:desktop');
  });

  it('resets with the list and deletes by id, and never touches the tag', () => {
    expect(reset).not.toBeNull();
    expect(reset.text).toContain('GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}');
    expect(reset.script).toContain('gh api --paginate repos/"$GITHUB_REPOSITORY"/releases');
    expect(reset.script).toContain('gh api --method DELETE "repos/$GITHUB_REPOSITORY/releases/$id"');
    expect(code(reset.script)).not.toMatch(/\bgit\b/);
    expect(code(reset.script)).not.toMatch(/PATCH|upload|POST/);
  });

  it('publishes by id, and looks the release up by tag only after that', () => {
    expect(publish).not.toBeNull();
    expect(publish.text).toContain('GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}');
    const patchAt = publish.script.indexOf('gh api --method PATCH "repos/$GITHUB_REPOSITORY/releases/$keeper_id"');
    expect(patchAt).toBeGreaterThan(-1);
    expect(publish.script).toContain('-F body=@"$RUNNER_TEMP/release-notes.md"');
    expect(publish.script).not.toMatch(/gh release (edit|create|delete)/);
    expect(publish.script.match(/gh release upload "\$RELEASE_TAG"/g)).toHaveLength(1);
    expect(publish.script.match(/gh release view "\$RELEASE_TAG"/g)).toHaveLength(1);
    for (const match of publish.script.matchAll(/gh release (upload|view) "\$RELEASE_TAG"/g)) {
      expect(match.index).toBeGreaterThan(patchAt);
    }
    expect(publish.script.trim().endsWith('gh release view "$RELEASE_TAG"')).toBe(true);
  });
});

const describeSteps = bash ? describe : describe.skip;
if (!bash) {
  console.warn('release-workflow.test.js: no bash 4 or later was found, so the steps are not run here');
}

describeSteps('the steps, run under bash', () => {
  const resetScript = scriptOf(RESET);
  const publishScript = scriptOf(PUBLISH);

  it('rebuilds a tag in place: the reset, then a fresh upload, then the publish', () => {
    const first = expectSuccess(runStep(resetScript, { tag: TAG2, releases: BETA2 }));
    expect(first.trace).toEqual(['GET releases', 'DELETE releases/488859698', 'DELETE releases/488859697']);
    expect(named(first, TAG2)).toEqual([]);
    // electron-builder's next upload, which can again land on two drafts.
    first.seed([
      { id: 701, draft: true, assets: [F2.installer, F2.feed] },
      { id: 702, draft: true, assets: [F2.blockmap, F2.portable] }
    ]);
    const second = expectSuccess(first.run(publishScript));
    expect(second.releases).toHaveLength(1);
    expect(second.releases[0]).toEqual(expect.objectContaining(publishedAs(701, TAG2, true)));
    expect(assetNames(second.releases[0])).toEqual(FOUR(F2));
  });

  describe(RESET, () => {
    it('removes every release that names the tag, published or draft, and nothing else', () => {
      const others = [
        { id: 488507776, tag: TAG1, draft: true, assets: [F1.blockmap] },
        { id: 488507772, tag: TAG1, draft: false, assets: [F1.feed] },
        { id: 488000001, tag: 'v2.0.0', draft: false, assets: [F0.feed] }
      ];
      const result = expectSuccess(
        runStep(resetScript, { tag: TAG2, releases: [BETA2[0], others[0], others[1], BETA2[1], others[2]] })
      );
      expect(result.trace).toEqual(['GET releases', 'DELETE releases/488859698', 'DELETE releases/488859697']);
      expect(named(result, TAG2)).toEqual([]);
      expect(result.releases.map((release) => release.id)).toEqual([488507776, 488507772, 488000001]);
      expect(result.stdout).toContain(
        `Removed release 488859698 (${[F2.feed, F2.portable, F2.installer].join(', ')}).`
      );
      expect(result.stdout).toContain(`Removed release 488859697 (${F2.blockmap}).`);
    });

    it('removes nothing when no release names the tag', () => {
      const result = expectSuccess(runStep(resetScript, { tag: 'v9.9.9', releases: OTHER_TAG }));
      expect(result.trace).toEqual(['GET releases']);
      expect(result.stdout).toContain('No release names v9.9.9: nothing to reset.');
      expect(result.releases.map((release) => release.id)).toEqual([488859698, 488859697]);
    });
  });

  describe(PUBLISH, () => {
    it('publishes the draft that holds the files and takes the blockmap from the published one (v2.0.0-beta.2)', () => {
      const result = expectSuccess(runStep(publishScript, { tag: TAG2, releases: BETA2 }));
      expect(result.trace).toEqual([
        'GET releases',
        `GET releases/assets/${result.assets[F2.blockmap].id}`,
        'DELETE releases/488859697',
        'PATCH releases/488859698',
        `release upload ${F2.blockmap}`,
        'GET releases',
        `release view ${TAG2}`
      ]);
      // Published by its id: the tag for its name, never the Latest release,
      // and the generated notes as its body.
      expect(result.patch).toEqual({
        tag_name: TAG2,
        name: TAG2,
        draft: false,
        prerelease: true,
        make_latest: 'false',
        body: NOTES
      });
      expect(result.calls.find((call) => call.command === 'release upload')).toEqual(
        expect.objectContaining({ tag: TAG2, files: [F2.blockmap], clobber: true })
      );
      expect(result.releases).toHaveLength(1);
      const release = result.releases[0];
      expect(release).toEqual(expect.objectContaining(publishedAs(488859698, TAG2, true)));
      expect(assetNames(release)).toEqual(FOUR(F2));
      // The copied file is the same bytes, CR, LF and NUL included.
      const copied = assetNamed(release, F2.blockmap);
      expect(copied.id).not.toBe(result.assets[F2.blockmap].id);
      expect(bytesOf(result, copied).equals(result.assets[F2.blockmap].bytes)).toBe(true);
      expect(result.stdout).toContain(`Keeping release 488859698 (draft: true, 3 files) of 2 release(s) naming ${TAG2}.`);
    });

    it('keeps the published release and takes the blockmap from the draft (v2.0.0-beta.1)', () => {
      const result = expectSuccess(runStep(publishScript, { tag: TAG1, releases: BETA1 }));
      expect(result.trace).toEqual([
        'GET releases',
        `GET releases/assets/${result.assets[F1.blockmap].id}`,
        'DELETE releases/488507776',
        'PATCH releases/488507772',
        `release upload ${F1.blockmap}`,
        'GET releases',
        `release view ${TAG1}`
      ]);
      expect(result.patch).toEqual(
        expect.objectContaining({ tag_name: TAG1, name: TAG1, draft: false, prerelease: true, make_latest: 'false', body: NOTES })
      );
      const release = result.releases[0];
      expect(release).toEqual(expect.objectContaining(publishedAs(488507772, TAG1, true)));
      expect(assetNames(release)).toEqual(FOUR(F1));
      expect(bytesOf(result, assetNamed(release, F1.blockmap)).equals(result.assets[F1.blockmap].bytes)).toBe(true);
    });

    it('keeps a draft over a published release when they hold as many files, whichever is listed first', () => {
      const published = { id: 100, draft: false, prerelease: true, assets: [F2.installer, F2.feed] };
      const draft = { id: 101, draft: true, assets: [F2.blockmap, F2.portable] };
      for (const releases of [[published, draft], [draft, published]]) {
        const result = expectSuccess(runStep(publishScript, { tag: TAG2, releases }));
        // The published one goes before the draft is published: the tag
        // cannot be taken while another release holds it.
        expect(result.trace).toEqual([
          'GET releases',
          `GET releases/assets/${result.assets[F2.installer].id}`,
          `GET releases/assets/${result.assets[F2.feed].id}`,
          'DELETE releases/100',
          'PATCH releases/101',
          `release upload ${F2.installer}`,
          `release upload ${F2.feed}`,
          'GET releases',
          `release view ${TAG2}`
        ]);
        expect(result.releases).toHaveLength(1);
        expect(result.releases[0]).toEqual(expect.objectContaining(publishedAs(101, TAG2, true)));
        expect(assetNames(result.releases[0])).toEqual(FOUR(F2));
      }
    });

    it('joins the drafts of a fresh build, keeping the first listed when they tie', () => {
      const result = expectSuccess(
        runStep(publishScript, {
          tag: TAG2,
          releases: [
            { id: 201, draft: true, assets: [F2.installer, F2.feed] },
            { id: 202, draft: true, assets: [F2.blockmap, F2.portable] }
          ]
        })
      );
      expect(result.trace).toEqual([
        'GET releases',
        `GET releases/assets/${result.assets[F2.blockmap].id}`,
        `GET releases/assets/${result.assets[F2.portable].id}`,
        'DELETE releases/202',
        'PATCH releases/201',
        `release upload ${F2.blockmap}`,
        `release upload ${F2.portable}`,
        'GET releases',
        `release view ${TAG2}`
      ]);
      expect(result.releases[0]).toEqual(expect.objectContaining(publishedAs(201, TAG2, true)));
      expect(assetNames(result.releases[0])).toEqual(FOUR(F2));
    });

    it('gathers the files of every other release, a draft with no files included', () => {
      const result = expectSuccess(
        runStep(publishScript, {
          tag: TAG2,
          releases: [
            { id: 301, draft: true, assets: [F2.installer] },
            { id: 302, draft: true, assets: [] },
            { id: 303, draft: true, assets: [F2.feed, F2.portable] },
            { id: 304, draft: true, assets: [F2.blockmap] }
          ]
        })
      );
      expect(result.trace).toEqual([
        'GET releases',
        `GET releases/assets/${result.assets[F2.installer].id}`,
        `GET releases/assets/${result.assets[F2.blockmap].id}`,
        'DELETE releases/301',
        'DELETE releases/302',
        'DELETE releases/304',
        'PATCH releases/303',
        `release upload ${F2.installer}`,
        `release upload ${F2.blockmap}`,
        'GET releases',
        `release view ${TAG2}`
      ]);
      expect(result.releases).toHaveLength(1);
      expect(result.releases[0]).toEqual(expect.objectContaining(publishedAs(303, TAG2, true)));
      expect(assetNames(result.releases[0])).toEqual(FOUR(F2));
    });

    it('publishes one complete draft as it is', () => {
      const result = expectSuccess(
        runStep(publishScript, {
          tag: TAG2,
          releases: [{ id: 401, draft: true, assets: [F2.installer, F2.blockmap, F2.feed, F2.portable] }]
        })
      );
      expect(result.trace).toEqual(['GET releases', 'PATCH releases/401', 'GET releases', `release view ${TAG2}`]);
      expect(result.releases[0]).toEqual(expect.objectContaining(publishedAs(401, TAG2, true)));
    });

    it('publishes a final version as the Latest release', () => {
      const tag = 'v2.0.0';
      const result = expectSuccess(
        runStep(publishScript, {
          tag,
          releases: [{ id: 501, draft: true, assets: [F0.installer, F0.blockmap, F0.feed, F0.portable] }]
        })
      );
      expect(result.trace).toEqual(['GET releases', 'PATCH releases/501', 'GET releases', 'release view v2.0.0']);
      expect(result.patch).toEqual({
        tag_name: tag,
        name: tag,
        draft: false,
        prerelease: false,
        make_latest: 'true',
        body: NOTES
      });
      expect(result.releases[0]).toEqual(expect.objectContaining(publishedAs(501, tag, false)));
    });

    describe('fails', () => {
      it('when no release names the tag', () => {
        const result = runStep(publishScript, { tag: 'v9.9.9', releases: OTHER_TAG });
        expect(result.status).toBe(1);
        expect(result.trace).toEqual(['GET releases']);
        expect(result.stdout).toContain('::error::No release names v9.9.9 after the upload.');
      });

      it('before anything is removed or published, when a file is on no release', () => {
        const result = runStep(publishScript, {
          tag: TAG2,
          releases: [
            { id: 601, draft: true, assets: [F2.installer, F2.feed] },
            { id: 602, draft: true, assets: [F2.blockmap] }
          ]
        });
        expect(result.status).toBe(1);
        expect(result.trace).toEqual(['GET releases', `GET releases/assets/${result.assets[F2.blockmap].id}`]);
        expect(result.stdout).toContain(`::error::No release naming ${TAG2} holds ${F2.portable}: nothing is published.`);
        expect(result.patch).toBeUndefined();
        expect(result.releases.map((release) => [release.id, release.draft])).toEqual([[601, true], [602, true]]);
      });

      it('after publishing, when a copied file does not land on the release', () => {
        const result = runStep(publishScript, { tag: TAG2, releases: BETA2, faults: { FAKE_GH_DROP_UPLOAD: '1' } });
        expect(result.status).toBe(1);
        expect(result.trace[result.trace.length - 1]).toBe('GET releases');
        expect(result.stdout).toContain(`::error::release 488859698 lacks ${F2.blockmap}`);
      });

      it('after publishing, when the release is still a draft', () => {
        const result = runStep(publishScript, { tag: TAG2, releases: BETA2, faults: { FAKE_GH_KEEP_DRAFT: '1' } });
        expect(result.status).toBe(1);
        expect(result.trace[result.trace.length - 1]).toBe('GET releases');
        expect(result.stdout).toContain('::error::release 488859698 is still a draft');
      });
    });
  });
});
