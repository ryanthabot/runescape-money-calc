// The Publish step of the release workflow (.github/workflows/release.yml)
// delegates to scripts/publish-release.js, which merges the draft releases
// electron-builder's per-target publishers race into — each publisher sees
// no release for the tag and creates its own, with the assets split between
// them (issue #1279) — and publishes the survivor by its release id.
//
// These pins hold the wiring: the step must call the script with the tag,
// the generated notes, the repository and the built assets folder, and must
// not publish by tag itself — the old `gh release edit <tag>` published
// whichever draft the tag resolved to, which in the observed run was the
// one holding only the installer's blockmap, while the complete draft sat
// unpublished beside it, and the step exited 0. The script's behaviour is
// tested in publish-release.test.js.
const fs = require('fs');
const path = require('path');

const WORKFLOW_PATH = path.join(__dirname, '..', '..', '.github', 'workflows', 'release.yml');
const SCRIPT_PATH = path.join(__dirname, '..', '..', 'scripts', 'publish-release.js');

/**
 * The `run:` block of the workflow step called `name`, one dedented line
 * per entry.
 *
 * @param {string} yaml  The workflow file's text.
 * @param {string} name  The step's `name:`.
 * @returns {string[]}
 */
function runBlockOf(yaml, name) {
  const lines = yaml.split('\n');
  const stepAt = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  if (stepAt === -1) throw new Error(`no step named "${name}" in the workflow`);
  const runAt = lines.findIndex((line, i) => i > stepAt && /^(\s*)run: \|/.test(line));
  if (runAt === -1) throw new Error(`the "${name}" step has no run: | block`);
  const indent = lines[runAt].match(/^(\s*)run:/)[1].length;
  const block = [];
  for (let i = runAt + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '' || line.length - line.trimStart().length > indent) {
      block.push(line.slice(indent));
    } else {
      break;
    }
  }
  if (block.length === 0) throw new Error(`the "${name}" step's run block is empty`);
  return block;
}

describe('the release workflow Publish step (issue #1279)', () => {
  const yaml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const block = runBlockOf(yaml, 'Publish');
  const joined = block.join('\n');

  it('publishes through scripts/publish-release.js, and the script exists', () => {
    expect(joined).toContain('node scripts/publish-release.js');
    expect(fs.existsSync(SCRIPT_PATH)).toBe(true);
  });

  it('passes the tag, the repository, the generated notes and the built assets folder', () => {
    expect(joined).toContain('--tag "$RELEASE_TAG"');
    expect(joined).toContain('--repo "$GITHUB_REPOSITORY"');
    expect(joined).toContain('--notes-file "$RUNNER_TEMP/release-notes.md"');
    expect(joined).toContain('--dist dist-desktop');
  });

  it('does not resolve the release by tag', () => {
    expect(joined).not.toMatch(/gh release edit/);
    expect(joined).not.toMatch(/gh release view/);
    expect(joined).not.toMatch(/gh release upload/);
  });
});
