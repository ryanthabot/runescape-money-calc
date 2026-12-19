'use strict';

// A stand-in for the GitHub CLI, for the release workflow's bash steps
// (release-workflow.test.js). A test runs those steps under bash with this
// on the PATH in place of gh: it answers the few calls they make from a JSON
// file, appends each call to a log, and opens no network connection at all.
//
// It stands for what the steps rely on: the releases list returns drafts
// too; `gh release upload` and `gh release view`, the two lookups by tag,
// reach the first release that names the tag, as the real ones reached a
// draft for v2.0.0-beta.2; and the `--jq` expressions are the workflow's
// own. Any other call fails, loudly, so a changed step has to change this
// file with it.
//
// Configured through the environment, all of it set by the test:
//   FAKE_GH_STATE      the releases, as JSON: one object per release with
//                      id, tag_name, name, draft, prerelease, body and
//                      assets: [{ id, name }]
//   FAKE_GH_ASSETS     the folder holding each asset's bytes, by asset id
//   FAKE_GH_LOG        where each call is appended as one JSON line
//   GITHUB_REPOSITORY  the repository every endpoint must name
//   RELEASE_TAG        the tag the `--jq` expressions must select
// Faults, for the step's final checks:
//   FAKE_GH_DROP_UPLOAD=1     an upload succeeds without adding the file
//   FAKE_GH_KEEP_DRAFT=1      a patch leaves the release a draft
const fs = require('fs');
const path = require('path');

const config = {
  state: process.env.FAKE_GH_STATE,
  assets: process.env.FAKE_GH_ASSETS,
  log: process.env.FAKE_GH_LOG,
  repository: process.env.GITHUB_REPOSITORY,
  tag: process.env.RELEASE_TAG
};

function fail(message, code = 2) {
  process.stderr.write(`fake gh: ${message}\n`);
  process.exit(code);
}

if (Object.values(config).some((value) => !value)) {
  fail('not configured: it is run by release-workflow.test.js');
}

const readState = () => JSON.parse(fs.readFileSync(config.state, 'utf8'));
const writeState = (releases) => fs.writeFileSync(config.state, JSON.stringify(releases));
const log = (entry) => fs.appendFileSync(config.log, `${JSON.stringify(entry)}\n`);

// The workflow writes each expression between single quotes, with the tag
// double-quoted in between ('"$RELEASE_TAG"'). These are the two expressions
// as gh receives them, and the rows each one stands for.
function listingRows(expression) {
  const select = `.[] | select(.tag_name == "${config.tag}") | `;
  const named = readState().filter((release) => release.tag_name === config.tag);
  if (expression === `${select}[.id, .draft, (.assets | length)] + [.assets[] | "\\(.name),\\(.id)"] | @tsv`) {
    return named.map((release) => [
      release.id,
      release.draft,
      release.assets.length,
      ...release.assets.map((asset) => `${asset.name},${asset.id}`)
    ]);
  }
  if (expression === `${select}[.id, ([.assets[].name] | join(", "))] | @tsv`) {
    return named.map((release) => [release.id, release.assets.map((asset) => asset.name).join(', ')]);
  }
  return fail(`unknown --jq expression: ${expression}`);
}

// gh's fields: `-f` sends its text as it stands; `-F` reads @file and turns
// true, false, null and integers into their JSON values.
function fieldsOf(raw, typed) {
  const fields = {};
  for (const [flagged, isTyped] of [[raw, false], [typed, true]]) {
    for (const field of flagged) {
      const at = field.indexOf('=');
      if (at === -1) fail(`field without "=": ${field}`);
      let value = field.slice(at + 1);
      if (value.startsWith('@')) {
        value = fs.readFileSync(value.slice(1), 'utf8');
      } else if (isTyped && value === 'true') {
        value = true;
      } else if (isTyped && value === 'false') {
        value = false;
      } else if (isTyped && value === 'null') {
        value = null;
      } else if (isTyped && /^-?\d+$/.test(value)) {
        value = Number(value);
      }
      fields[field.slice(0, at)] = value;
    }
  }
  return fields;
}

// gh api [--paginate] [--jq <expression>] [--method <method>]
//        [-H <header>]... [-f <name=value>]... [-F <name=value>]... <endpoint>
function parseApi(args) {
  const call = { command: 'api', method: 'GET', paginate: false, jq: null, headers: [], raw: [], typed: [], endpoint: null };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = () => {
      index += 1;
      if (index >= args.length) fail(`flag ${arg} without a value`);
      return args[index];
    };
    if (arg === '--paginate') call.paginate = true;
    else if (arg === '--jq') call.jq = value();
    else if (arg === '--method') call.method = value().toUpperCase();
    else if (arg === '-H') call.headers.push(value());
    else if (arg === '-f') call.raw.push(value());
    else if (arg === '-F') call.typed.push(value());
    else if (arg.startsWith('-')) fail(`unsupported flag ${arg}`);
    else if (call.endpoint !== null) fail(`unexpected argument ${arg}`);
    else call.endpoint = arg;
  }
  if (call.endpoint === null) fail('api without an endpoint');
  return call;
}

function api(call) {
  const prefix = `repos/${config.repository}/`;
  if (!call.endpoint.startsWith(prefix)) fail(`endpoint outside ${config.repository}: ${call.endpoint}`);
  const route = call.endpoint.slice(prefix.length);
  const release = route.match(/^releases\/(\d+)$/);
  const asset = route.match(/^releases\/assets\/(\d+)$/);
  if (call.jq !== null && route !== 'releases') fail(`--jq on ${route}`);

  if (call.method === 'GET' && route === 'releases') {
    log({ command: 'api', method: 'GET', endpoint: call.endpoint });
    if (!call.paginate) fail('the releases are not listed with --paginate');
    const rows = listingRows(call.jq);
    if (rows.length > 0) process.stdout.write(`${rows.map((row) => row.join('\t')).join('\n')}\n`);
    return;
  }
  if (call.method === 'GET' && asset) {
    log({ command: 'api', method: 'GET', endpoint: call.endpoint });
    const file = path.join(config.assets, asset[1]);
    if (!fs.existsSync(file)) fail(`no asset ${asset[1]}`);
    // GitHub answers this with the file's bytes only for that Accept header.
    if (!call.headers.some((header) => /^accept:\s*application\/octet-stream$/i.test(header))) {
      fail(`asset ${asset[1]} without "Accept: application/octet-stream"`);
    }
    process.stdout.write(fs.readFileSync(file));
    return;
  }
  if (call.method === 'DELETE' && release) {
    log({ command: 'api', method: 'DELETE', endpoint: call.endpoint });
    const releases = readState();
    const id = Number(release[1]);
    if (!releases.some((entry) => entry.id === id)) fail(`no release ${id} to delete`);
    writeState(releases.filter((entry) => entry.id !== id));
    return;
  }
  if (call.method === 'PATCH' && release) {
    const fields = fieldsOf(call.raw, call.typed);
    log({ command: 'api', method: 'PATCH', endpoint: call.endpoint, fields });
    const releases = readState();
    const target = releases.find((entry) => entry.id === Number(release[1]));
    if (!target) fail(`no release ${release[1]} to patch`);
    Object.assign(target, fields);
    if (process.env.FAKE_GH_KEEP_DRAFT) target.draft = true;
    writeState(releases);
    return;
  }
  return fail(`unsupported call: ${call.method} ${call.endpoint}`);
}

// gh release upload <tag> <file>... [--clobber]
function releaseUpload(args) {
  const [tag, ...rest] = args;
  if (!tag || rest.length === 0) fail('release upload without a tag and files');
  const files = rest.filter((arg) => arg !== '--clobber');
  const clobber = rest.length !== files.length;
  if (files.some((file) => file.startsWith('-'))) fail(`unsupported flags in: ${args.join(' ')}`);

  const releases = readState();
  const index = releases.findIndex((entry) => entry.tag_name === tag);
  if (index === -1) {
    process.stderr.write(`fake gh: no release names ${tag}\n`);
    process.exit(1);
  }
  const release = releases[index];
  const names = files.map((file) => path.basename(file));
  log({ command: 'release upload', tag, files: names, clobber });
  if (process.env.FAKE_GH_DROP_UPLOAD) return;
  if (!clobber && names.some((name) => release.assets.some((asset) => asset.name === name))) {
    fail(`an asset of that name exists on ${tag} and --clobber is not given`);
  }
  // Asset ids are never reused, as on GitHub: the next is one above every
  // id handed out so far, whether or not that asset survives.
  const nextId = fs.readdirSync(config.assets).reduce((largest, name) => Math.max(largest, Number(name) || 0), 0) + 1;
  files.forEach((file, position) => {
    const name = names[position];
    release.assets = release.assets.filter((asset) => asset.name !== name);
    const id = nextId + position;
    fs.copyFileSync(file, path.join(config.assets, String(id)));
    release.assets.push({ id, name });
  });
  writeState(releases);
}

// gh release view <tag>
function releaseView([tag]) {
  const release = readState().find((entry) => entry.tag_name === tag);
  if (!release) {
    process.stderr.write(`fake gh: no release names ${tag}\n`);
    process.exit(1);
  }
  log({ command: 'release view', tag });
  const lines = [
    release.name,
    release.tag_name,
    `draft ${release.draft}`,
    `prerelease ${release.prerelease}`,
    ...release.assets.map((asset) => asset.name)
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

const argv = process.argv.slice(2);
if (argv[0] === 'api') api(parseApi(argv.slice(1)));
else if (argv[0] === 'release' && argv[1] === 'upload') releaseUpload(argv.slice(2));
else if (argv[0] === 'release' && argv[1] === 'view') releaseView(argv.slice(2));
else fail(`unsupported command: ${argv.join(' ') || '(none)'}`);
