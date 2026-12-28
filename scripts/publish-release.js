#!/usr/bin/env node
'use strict';

// Publishes the draft GitHub release(s) electron-builder made for a tag, as
// the release workflow's Publish step.
//
//   node scripts/publish-release.js --tag v2.0.0-beta.3 \
//     [--notes-file <path>] [--dist dist-desktop] [--repo owner/name]
//
// electron-builder 26 runs one GitHub publisher per target (nsis, then
// portable) and the two race: each sees no release for the tag and creates
// its own draft, so GitHub can hold several drafts for one tag with the
// assets split between them — issue #1279: one draft held only the
// installer's blockmap while the complete draft sat unpublished beside it,
// and the step's old `gh release edit <tag>` published the blockmap-only
// one, because a tag cannot be trusted to resolve one release. The workflow
// calls this script instead, and every call here goes to a release id:
//
//   1. Lists every release carrying the tag, drafts included.
//   2. Fails when any of them is already published: a tag is published
//      once, and fixing a published release is the owner's hand, never
//      this script's. Nothing is changed in that state.
//   3. Keeps the draft holding the most of the required assets — the
//      installer, the portable exe and latest.yml — ties to the first
//      created.
//   4. Uploads from --dist any expected asset it still lacks, so an asset
//      scattered onto another draft is not lost. A missing required asset
//      with no file to upload from fails before anything is discarded.
//   5. Deletes the other drafts, so exactly one release for the tag
//      remains.
//   6. Publishes the kept release by its id: the given notes, a pre-release
//      for a tag with a prerelease part, a full release otherwise.
//   7. Verifies the published release — exactly one release for the tag,
//      not a draft, holding every required asset — and fails the run when
//      any of that is missing.
//
// The pure parts (naming the assets for a version, choosing the release
// among several, the publish payload, the arguments) are exported and
// tested from backend/test/publish-release.test.js, which also drives
// main() with a fake gh runner. Requiring this file runs nothing.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const USAGE = `Usage: node scripts/publish-release.js --tag <v...> [options]

Merges the draft GitHub releases electron-builder made for a tag into one
and publishes it by its release id: it keeps the draft holding the required
assets (the installer, the portable exe, latest.yml), uploads any still
missing from --dist, deletes the other drafts, publishes with the given
notes — a pre-release for a tag with a prerelease part, a full release
otherwise — and then verifies the published release, failing when it is
still a draft, when another release for the tag remains or when a required
asset is missing.

  --tag <tag>            The tag to publish, for example v2.0.0-beta.3.
  --repo owner/name      The repository. Defaults to GITHUB_REPOSITORY.
  --notes-file <path>    Markdown release notes for the release body.
  --dist <dir>           The folder the build wrote the assets into, for
                         topping up assets scattered onto another draft.
  --help                 This text.

Exit code 0 when one release for the tag is published and whole, otherwise
1 with what is wrong on stderr.`;

// The assets a release of this app must carry. electron-builder names them
// after the version in package.json, which the workflow has already checked
// equals the tag.
const installerFor = (version) => `RuneScape-Money-Calc-Setup-${version}.exe`;
const portableFor = (version) => `RuneScape-Money-Calc-${version}.exe`;
const FEED = 'latest.yml';
// The blockmap rides along with the installer (for differential updates);
// a release can be published without it, so it is expected but not required.
const blockmapFor = (version) => `${installerFor(version)}.blockmap`;

/**
 * The version a release tag names, or null when the tag is not one.
 *
 * @param {string} tag
 * @returns {string | null}
 */
function versionFromTag(tag) {
  const match = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(String(tag || '').trim());
  return match ? match[1] : null;
}

/**
 * Whether the tag names a pre-release: a semantic version with a prerelease
 * part (v2.0.0-beta.3), published with GitHub's pre-release flag; a final
 * version (v2.0.0) publishes as a full release.
 *
 * @param {string} tag
 * @returns {boolean}
 */
function isPrereleaseTag(tag) {
  return /^v?\d+\.\d+\.\d+-/.test(String(tag || '').trim());
}

/**
 * The assets a release of `version` must carry: the names the job fails on
 * when the published release lacks any of them.
 *
 * @param {string} version
 * @returns {string[]}
 */
function requiredAssetsFor(version) {
  return [installerFor(version), portableFor(version), FEED];
}

/**
 * The assets electron-builder builds for `version`, required ones included:
 * what the kept release is topped up with from --dist before it is
 * published.
 *
 * @param {string} version
 * @returns {string[]}
 */
function expectedAssetsFor(version) {
  return [...requiredAssetsFor(version), blockmapFor(version)];
}

/**
 * The names of a release's assets, as the API lists them.
 *
 * @param {{ assets?: Array<{ name?: string }> | null }} release
 * @returns {string[]}
 */
function releaseAssetNames(release) {
  return (release.assets || []).map((asset) => asset.name || '');
}

/**
 * How many of `required` a release holds.
 *
 * @param {object} release
 * @param {string[]} required
 * @returns {number}
 */
function scoreRelease(release, required) {
  const names = releaseAssetNames(release);
  return required.filter((name) => names.includes(name)).length;
}

/**
 * The release to keep among those carrying the tag: the one holding the
 * most required assets — the installer and the portable exe land on one
 * draft in the race the publishers run — ties to the first created (the
 * lowest id), so the choice is deterministic whatever order the list came
 * in. Null when there is nothing to choose from.
 *
 * @param {Array<object>} releases
 * @param {string[]} required
 * @returns {object | null}
 */
function chooseRelease(releases, required) {
  if (!releases || releases.length === 0) return null;
  return [...releases].sort(
    (a, b) => scoreRelease(b, required) - scoreRelease(a, required) || a.id - b.id
  )[0];
}

/**
 * The assets of `names` the release lacks.
 *
 * @param {object} release
 * @param {string[]} names
 * @returns {string[]}
 */
function missingAssets(release, names) {
  const present = releaseAssetNames(release);
  return names.filter((name) => !present.includes(name));
}

/**
 * The body of the PATCH that publishes a release: never a draft, a
 * pre-release or not by the tag, and the notes when there are any.
 *
 * @param {{ prerelease: boolean, body?: string }} options
 * @returns {{ draft: false, prerelease: boolean, body?: string }}
 */
function publishPayload({ prerelease, body }) {
  const payload = { draft: false, prerelease: Boolean(prerelease) };
  if (body !== undefined) payload.body = body;
  return payload;
}

/**
 * @param {string[]} argv  The arguments after the script path.
 * @returns {{ tag: string, repo: string | null, notesFile: string | null, dist: string | null, help: boolean }}
 */
function parseArgs(argv) {
  const options = { tag: null, repo: null, notesFile: null, dist: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const withValue = (name) => {
      if (i + 1 >= argv.length) throw new Error(`${name} needs a value`);
      i += 1;
      return argv[i];
    };
    if (arg === '--tag') options.tag = withValue('--tag');
    else if (arg === '--repo') options.repo = withValue('--repo');
    else if (arg === '--notes-file') options.notesFile = withValue('--notes-file');
    else if (arg === '--dist') options.dist = withValue('--dist');
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument "${arg}"`);
  }
  if (!options.help && !options.tag) throw new Error('--tag is required');
  return options;
}

/**
 * Runs `gh` and returns its output, throwing on a failure with gh's own
 * stderr for the message. `input` becomes gh's standard input.
 *
 * @param {string[]} args
 * @param {{ input?: string }} [options]
 * @returns {{ stdout: string, stderr: string }}
 */
function defaultRunGh(args, options = {}) {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    input: options.input
  });
  if (result.error) throw new Error(`could not run gh: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(
      `gh ${args.join(' ')} failed with exit code ${result.status}: ${(result.stderr || result.stdout || '').trim()}`
    );
  }
  return { stdout: result.stdout || '', stderr: result.stderr || '' };
}

/**
 * Every release of the repository, drafts included. One page of 100 is
 * enough: GitHub lists releases newest first, and this runs right after
 * electron-builder created this tag's drafts — they are the newest releases
 * the repository has, whatever its total.
 *
 * @param {Function} runGh
 * @param {string} repo
 * @returns {Array<object>}
 */
function listReleases(runGh, repo) {
  const { stdout } = runGh(['api', `repos/${repo}/releases?per_page=100`]);
  const releases = JSON.parse(stdout);
  if (!Array.isArray(releases)) throw new Error('the releases endpoint did not answer a list');
  return releases;
}

/**
 * One release by id.
 *
 * @param {Function} runGh
 * @param {string} repo
 * @param {number} id
 * @returns {object}
 */
function getRelease(runGh, repo, id) {
  const { stdout } = runGh(['api', `repos/${repo}/releases/${id}`]);
  return JSON.parse(stdout);
}

/**
 * Publishes (or tops up) a release by id. `gh release edit` takes only a
 * tag, and a tag cannot be trusted to resolve one release — the race that
 * brought this script here — so the PATCH goes to the release id.
 *
 * @param {Function} runGh
 * @param {string} repo
 * @param {number} id
 * @param {{ draft: false, prerelease: boolean, body?: string }} payload
 */
function patchRelease(runGh, repo, id, payload) {
  runGh(['api', '-X', 'PATCH', `repos/${repo}/releases/${id}`, '--input', '-'], {
    input: JSON.stringify(payload)
  });
}

/**
 * Deletes a draft by id.
 *
 * @param {Function} runGh
 * @param {string} repo
 * @param {number} id
 */
function deleteRelease(runGh, repo, id) {
  runGh(['api', '-X', 'DELETE', `repos/${repo}/releases/${id}`]);
}

/**
 * Uploads one asset to a release by id, raw bytes like GitHub's own curl
 * example for the upload endpoint. `gh release upload` takes only a tag,
 * which cannot be trusted while two releases carry it.
 *
 * @param {Function} runGh
 * @param {string} repo
 * @param {number} id
 * @param {string} filePath
 * @param {string} name
 */
function uploadAsset(runGh, repo, id, filePath, name) {
  runGh([
    'api',
    '-X',
    'POST',
    `https://uploads.github.com/repos/${repo}/releases/${id}/assets?name=${encodeURIComponent(name)}`,
    '-H',
    'Content-Type: application/octet-stream',
    '--input',
    filePath
  ]);
}

/**
 * @param {string[]} [argv]  The arguments after the script path.
 * @param {{
 *   runGh?: Function,
 *   fileExists?: (path: string) => boolean,
 *   readNotes?: (path: string) => string,
 *   log?: (message: string) => void,
 *   error?: (message: string) => void,
 *   env?: Record<string, string>
 * }} [deps]  The collaborators, replaced in tests.
 * @returns {number}  The process exit code.
 */
function main(argv = process.argv.slice(2), deps = {}) {
  const runGh = deps.runGh || defaultRunGh;
  const fileExists = deps.fileExists || ((filePath) => fs.existsSync(filePath));
  const readNotes = deps.readNotes || ((filePath) => fs.readFileSync(filePath, 'utf8'));
  const log = deps.log || ((message) => console.log(message));
  const error = deps.error || ((message) => console.error(message));
  const env = deps.env || process.env;

  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    error(`publish-release: ${err.message}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  try {
    const repo = options.repo || env.GITHUB_REPOSITORY || '';
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
      error('publish-release: no repository: pass --repo owner/name or run with GITHUB_REPOSITORY set.');
      return 1;
    }
    const version = versionFromTag(options.tag);
    if (!version) {
      error(`publish-release: "${options.tag}" is not a release tag like v2.0.0-beta.3.`);
      return 1;
    }
    const prerelease = isPrereleaseTag(options.tag);
    // The notes are read before anything is looked up: a path that cannot
    // be read fails with zero changes, not with the drafts already gone.
    const body = options.notesFile === null ? undefined : readNotes(options.notesFile);
    const required = requiredAssetsFor(version);
    const expected = expectedAssetsFor(version);

    const candidates = listReleases(runGh, repo).filter((release) => release.tag_name === options.tag);
    if (candidates.length === 0) {
      error(
        `publish-release: no release for ${options.tag} — the Build and upload step uploaded nothing. Nothing was changed.`
      );
      return 1;
    }
    const alreadyPublished = candidates.filter((release) => !release.draft);
    if (alreadyPublished.length > 0) {
      error(
        `publish-release: release ${alreadyPublished.map((release) => release.id).join(', ')} for ` +
          `${options.tag} is already published; a tag is published once, and fixing a published ` +
          'release is done by hand. Nothing was changed.'
      );
      return 1;
    }

    const keep = chooseRelease(candidates, required);
    // Top the kept release up before anything is discarded: an asset that
    // landed on another draft is re-uploaded from the folder the build just
    // wrote, and when that cannot be done for a required asset, the run
    // fails with every draft still in place for the owner to look at.
    for (const name of missingAssets(keep, expected)) {
      const filePath = options.dist ? path.join(options.dist, name) : null;
      if (filePath && fileExists(filePath)) {
        uploadAsset(runGh, repo, keep.id, filePath, name);
        log(`publish-release: uploaded ${name} to release ${keep.id} from ${filePath}.`);
      } else if (required.includes(name)) {
        error(
          `publish-release: release ${keep.id} for ${options.tag} is missing ${name}` +
            `${options.dist ? ` and ${options.dist} has no file for it` : ' and no --dist was given to upload it from'}` +
            '. Nothing was changed.'
        );
        return 1;
      } else {
        log(
          `publish-release: release ${keep.id} lacks ${name}; publishing without it — only the ` +
            'differential updates need a blockmap.'
        );
      }
    }

    for (const discard of candidates.filter((release) => release.id !== keep.id).sort((a, b) => a.id - b.id)) {
      deleteRelease(runGh, repo, discard.id);
      log(`publish-release: discarded draft ${discard.id} (${releaseAssetNames(discard).join(', ') || 'no assets'}).`);
    }

    patchRelease(runGh, repo, keep.id, publishPayload({ prerelease, body }));
    log(
      `publish-release: published release ${keep.id} for ${options.tag} as a ${prerelease ? 'pre-release' : 'full release'}.`
    );

    // The run only succeeds when what is now public is whole: one release
    // for the tag, published, holding every required asset.
    const problems = [];
    const published = getRelease(runGh, repo, keep.id);
    if (published.draft) problems.push(`release ${keep.id} is still a draft`);
    const stillMissing = missingAssets(published, required);
    if (stillMissing.length > 0) problems.push(`release ${keep.id} lacks ${stillMissing.join(', ')}`);
    const remaining = listReleases(runGh, repo).filter((release) => release.tag_name === options.tag);
    if (remaining.length !== 1 || remaining[0].id !== keep.id) {
      problems.push(
        `${remaining.length} releases carry ${options.tag} (ids ${remaining.map((release) => release.id).join(', ')}); expected one`
      );
    }
    if (problems.length > 0) {
      for (const problem of problems) error(`publish-release: FAILED: ${problem}`);
      return 1;
    }
    log(
      `publish-release: ${published.html_url} holds ` +
        `${releaseAssetNames(published).join(', ')}.`
    );
    return 0;
  } catch (err) {
    error(`publish-release: ${err.message}`);
    return 1;
  }
}

module.exports = {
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
  defaultRunGh,
  listReleases,
  getRelease,
  patchRelease,
  deleteRelease,
  uploadAsset,
  main
};

if (require.main === module) {
  process.exitCode = main();
}
