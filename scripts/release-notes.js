#!/usr/bin/env node
'use strict';

// Release notes from the first-parent history of origin/master:
//
//   node scripts/release-notes.js --since <tag-or-ref>   > release-notes.md
//
// Every pull request merged into master leaves exactly one commit on that
// chain: a squash merge, whose subject ends with "(#number)", or a merge
// commit, "Merge pull request #number from owner/branch", whose body starts
// with the pull request title. A direct push is neither and is left out. The
// notes are one bullet per pull request, "title (#number)", grouped by
// Conventional Commit type. Nothing here needs a GitHub token: it is all in
// the local clone, so run it on a full, fetched clone.
//
// Everything below main() is pure: it takes a list of commits and returns
// text. backend/test/release-notes.test.js covers it.

const { execFileSync } = require('child_process');
const path = require('path');

const BRANCH = 'origin/master';

// [Conventional Commit type, heading], in the order the notes list them.
const TYPES = [
  ['feat', 'Features'],
  ['fix', 'Fixes'],
  ['perf', 'Performance'],
  ['test', 'Tests'],
  ['docs', 'Docs'],
  ['chore', 'Chores']
];

// The factory's pull requests also type as bug(...) and feature(...): the
// same work under its own word, so a bug(...) title reads as a fix and a
// feature(...) title as a feature. Without this a bug fix never reaches
// Fixes (issue #1018).
const ALIASES = {
  bug: 'Fixes',
  feature: 'Features'
};

// A typed commit whose type is none of the above — the maintenance types the
// factory writes (tech_debt, merge, land, lint) and Conventional Commit's own
// (ci, refactor, build, style, ...) — sits with the chores.
const CHORES = 'Chores';

// A title with no Conventional Commit type at all is listed as it is written
// rather than guessed into a group.
const UNTYPED = 'Other';

const USAGE = `Usage: node scripts/release-notes.js [--since <tag-or-ref>]

Prints the Markdown release notes for the pull requests merged on
${BRANCH}: one bullet per pull request, "title (#number)", grouped by
Conventional Commit type (Features, Fixes, Performance, Tests, Docs,
Chores).

  --since <ref>   Only what was merged after that tag or commit, usually
                  the previous release tag. The reference itself is left
                  out. Without it every merged pull request is listed,
                  which is what a first release needs.
  --help          This text.`;

// "(#123)" closing a squash commit's subject.
const PR_SUFFIX = /\s+\(#(\d+)\)$/;
// A pull request merged with a merge commit instead of a squash.
const MERGE_COMMIT = /^Merge pull request #(\d+) from \S+/;
// "<type>[!(scope)]: " opening a Conventional Commit title. A multi-word
// type is written with an underscore (tech_debt).
const COMMIT_TYPE = /^([a-z_]+)(?:\([^)]*\))?!?:\s/;

/**
 * The pull request a first-parent commit merged, or null for a direct push.
 *
 * @param {{ sha: string, subject: string, body?: string }} commit
 * @returns {{ number: number, title: string } | null}
 */
function parsePullRequest(commit) {
  const subject = typeof commit.subject === 'string' ? commit.subject.trim() : '';

  const suffix = PR_SUFFIX.exec(subject);
  if (suffix) {
    return { number: Number(suffix[1]), title: subject.slice(0, suffix.index).trim() };
  }

  const merge = MERGE_COMMIT.exec(subject);
  if (merge) {
    // GitHub writes the pull request title as the first line of a merge
    // commit's body; without one the subject stands in.
    const firstLine =
      String(commit.body || '')
        .split('\n')
        .map((line) => line.trim())
        .find(Boolean) || '';
    const titled = PR_SUFFIX.exec(firstLine);
    const title = titled ? firstLine.slice(0, titled.index).trim() : firstLine;
    return { number: Number(merge[1]), title: title || subject };
  }

  return null;
}

/**
 * The heading a pull request title is listed under.
 *
 * @param {string} title
 * @returns {string}
 */
function groupOfTitle(title) {
  const match = COMMIT_TYPE.exec(title);
  if (!match) return UNTYPED;
  const known = TYPES.find(([type]) => type === match[1]);
  if (known) return known[1];
  return ALIASES[match[1]] || CHORES;
}

/**
 * The commits newer than `sinceSha` in a newest-first first-parent list. The
 * `sinceSha` commit itself is the previous release and is left out.
 *
 * @param {Array<{ sha: string }>} commits  Newest first, as `git log` prints.
 * @param {string | null} [sinceSha]
 * @returns {Array<{ sha: string }>}
 */
function commitsAfter(commits, sinceSha) {
  if (!sinceSha) return commits;
  const index = commits.findIndex((commit) => commit.sha === sinceSha);
  if (index === -1) {
    throw new Error(
      `--since names commit ${sinceSha.slice(0, 12)}, which is not on the first-parent history of ${BRANCH}`
    );
  }
  return commits.slice(0, index);
}

/**
 * The pull requests of the newest-first first-parent `commits` after
 * `sinceSha`, each with the heading it is listed under.
 *
 * @param {Array<{ sha: string, subject: string, body?: string }>} commits
 * @param {{ sinceSha?: string | null }} [options]
 * @returns {Array<{ number: number, title: string, group: string }>}
 */
function collectPullRequests(commits, options = {}) {
  const pullRequests = [];
  for (const commit of commitsAfter(commits, options.sinceSha || null)) {
    const pullRequest = parsePullRequest(commit);
    if (pullRequest) {
      pullRequests.push({ ...pullRequest, group: groupOfTitle(pullRequest.title) });
    }
  }
  return pullRequests;
}

/**
 * The release notes: one "## <group>" section per group that has a pull
 * request, newest first within it. Empty when nothing was merged.
 *
 * @param {Array<{ sha: string, subject: string, body?: string }>} commits
 * @param {{ sinceSha?: string | null }} [options]
 * @returns {string}
 */
function buildReleaseNotes(commits, options = {}) {
  const pullRequests = collectPullRequests(commits, options);
  const sections = [...TYPES.map(([, heading]) => heading), UNTYPED]
    .map((heading) => [heading, pullRequests.filter((pr) => pr.group === heading)])
    .filter(([, members]) => members.length > 0);

  if (sections.length === 0) return '';

  return (
    sections
      .map(
        ([heading, members]) =>
          `## ${heading}\n\n${members.map((pr) => `- ${pr.title} (#${pr.number})`).join('\n')}`
      )
      .join('\n\n') + '\n'
  );
}

/**
 * @param {string[]} argv  The arguments after the script path.
 * @returns {{ since: string | null, help: boolean }}
 */
function parseArgs(argv) {
  const options = { since: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--since' || arg.startsWith('--since=')) {
      const value = arg === '--since' ? argv[i + 1] : arg.slice('--since='.length);
      if (!value || value.startsWith('--')) {
        throw new Error('--since needs a tag or commit reference');
      }
      options.since = value;
      if (arg === '--since') i += 1;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
  }
  return options;
}

function git(repoRoot, args) {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

// The first-parent history of BRANCH, newest first, with each commit's body.
function readFirstParentCommits(repoRoot) {
  const output = git(repoRoot, ['log', '--first-parent', '--format=%x1e%H%x1f%s%x1f%b', BRANCH]);
  return output
    .split('\x1e')
    .slice(1)
    .map((record) => {
      const [sha, subject, body] = record.split('\x1f');
      return { sha: sha.trim(), subject: (subject || '').trim(), body: body || '' };
    });
}

function resolveCommit(repoRoot, ref) {
  try {
    return git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim();
  } catch (err) {
    throw new Error(
      `cannot resolve --since "${ref}" in this clone (run "git fetch origin --tags")${
        err.stderr ? `: ${String(err.stderr).trim()}` : ''
      }`
    );
  }
}

// A shallow clone holds only part of the history, so the notes would silently
// miss pull requests. Say so where it cannot be mistaken for the notes.
function warnIfShallow(repoRoot) {
  if (git(repoRoot, ['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    console.error(
      `release-notes: this clone is shallow, so the notes may miss pull requests. ` +
        'Use a full clone (git fetch --unshallow) or actions/checkout with fetch-depth: 0.'
    );
  }
}

/**
 * @param {string[]} [argv]
 * @returns {number}  The process exit code.
 */
function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    console.error(`release-notes: ${err.message}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const repoRoot = path.resolve(__dirname, '..');
  try {
    const commits = readFirstParentCommits(repoRoot);
    const sinceSha = options.since ? resolveCommit(repoRoot, options.since) : null;
    const notes = buildReleaseNotes(commits, { sinceSha });
    if (notes) {
      process.stdout.write(notes);
    } else {
      console.log(
        options.since
          ? `No pull requests were merged after ${options.since}.`
          : `No merged pull requests were found on ${BRANCH}.`
      );
    }
    warnIfShallow(repoRoot);
    return 0;
  } catch (err) {
    console.error(`release-notes: ${err.message}`);
    return 1;
  }
}

module.exports = {
  BRANCH,
  TYPES,
  CHORES,
  UNTYPED,
  parsePullRequest,
  groupOfTitle,
  commitsAfter,
  collectPullRequests,
  buildReleaseNotes,
  parseArgs,
  main
};

if (require.main === module) {
  process.exitCode = main();
}
