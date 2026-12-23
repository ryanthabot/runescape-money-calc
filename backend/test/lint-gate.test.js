// The ESLint gate covers the end-to-end suite (issue #939). Before the fix,
// the lint script never named e2e and eslint.config.js had no block for it,
// so the Playwright specs and their Node helpers shipped without linting —
// unused variables and undeclared globals reached master with the gate green.
// The lint job itself proves the directory is clean; these pins keep it
// covered. They read the two files with fs only, so they run in the backend
// CI job, which installs backend dependencies but not the root's.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const eslintConfigSource = fs.readFileSync(path.join(root, 'eslint.config.js'), 'utf8');

describe('the ESLint gate covers the end-to-end suite (#939)', () => {
  test('the lint script names e2e', () => {
    const targets = packageJson.scripts.lint.split(/\s+/).filter((part) => part !== 'eslint');
    expect(targets).toContain('e2e');
  });

  test('eslint.config.js declares a files block matching e2e/**/*.js', () => {
    expect(eslintConfigSource).toMatch(/['"]e2e\/\*\*\/\*\.js['"]/);
  });
});
