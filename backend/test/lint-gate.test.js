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

// Matches a flat-config file pattern (`**` and `*`) against a repo-relative
// POSIX path: only the shapes eslint.config.js uses are supported.
function matchesFilePattern(pattern, file) {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`).test(file);
}

// The backend CI job has no root dependencies, so eslint.config.js is loaded
// with its four requires stubbed: the config objects, and with them each
// block's files patterns and globals, are then read without installing them.
function loadEslintConfig() {
  const stubs = {
    '@eslint/js': { configs: { recommended: {} } },
    globals: {
      node: { process: 'readonly', module: 'readonly', require: 'readonly' },
      browser: { window: 'readonly', document: 'readonly' },
    },
    'eslint-plugin-react': { configs: { flat: { recommended: { rules: {} }, 'jsx-runtime': { rules: {} } } } },
    'eslint-plugin-react-hooks': { configs: { flat: { recommended: [{ rules: {} }] } } },
  };
  const configModule = { exports: {} };
  const load = new Function('require', 'module', 'exports', eslintConfigSource);
  load(
    (id) => {
      if (!(id in stubs)) throw new Error(`Unexpected require in eslint.config.js: ${id}`);
      return stubs[id];
    },
    configModule,
    configModule.exports
  );
  return configModule.exports;
}

// The globals a file ends up with: every matching block's globals merged, the
// way ESLint's flat config merges them.
function globalsFor(config, file) {
  return config.reduce((merged, block) => {
    const matches = block.files && block.files.some((pattern) => matchesFilePattern(pattern, file));
    if (matches) Object.assign(merged, block.languageOptions && block.languageOptions.globals);
    return merged;
  }, {});
}

describe('the ESLint gate covers the end-to-end suite (#939)', () => {
  test('the lint script names e2e', () => {
    const targets = packageJson.scripts.lint.split(/\s+/).filter((part) => part !== 'eslint');
    expect(targets).toContain('e2e');
  });

  test('eslint.config.js declares a files block matching e2e/**/*.js', () => {
    expect(eslintConfigSource).toMatch(/['"]e2e\/\*\*\/\*\.js['"]/);
  });
});

// Issue #1026: three tails of #990's gate. playwright.config.js was never
// linted, every e2e file got browser globals (so a Node helper could use
// `window` unnoticed), and CLAUDE.md still described the gate without e2e.
describe('the ESLint gate covers playwright.config.js and splits e2e globals (#1026)', () => {
  const eslintConfig = loadEslintConfig();
  const e2eFiles = fs
    .readdirSync(path.join(root, 'e2e'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => `e2e/${entry.name}`);
  const e2eSpecs = e2eFiles.filter((file) => file.endsWith('.spec.js'));
  const e2eHelpers = e2eFiles.filter((file) => !file.endsWith('.spec.js'));

  test('the lint script names playwright.config.js', () => {
    const targets = packageJson.scripts.lint.split(/\s+/).filter((part) => part !== 'eslint');
    expect(targets).toContain('playwright.config.js');
  });

  test('playwright.config.js is linted as Node CommonJS', () => {
    const fileGlobals = globalsFor(eslintConfig, 'playwright.config.js');
    expect(fileGlobals.process).toBeDefined();
    expect(fileGlobals.module).toBeDefined();
    expect(fileGlobals.require).toBeDefined();
    expect(fileGlobals.window).toBeUndefined();
  });

  test('every e2e helper gets Node globals and no browser globals', () => {
    const browserNames = ['window', 'document', 'localStorage', 'navigator'];
    for (const file of e2eHelpers) {
      const fileGlobals = globalsFor(eslintConfig, file);
      expect({
        file,
        node: Boolean(fileGlobals.process),
        browser: browserNames.filter((name) => fileGlobals[name]),
      }).toEqual({ file, node: true, browser: [] });
    }
  });

  test('every e2e spec keeps browser globals', () => {
    for (const file of e2eSpecs) {
      const fileGlobals = globalsFor(eslintConfig, file);
      expect({
        file,
        window: Boolean(fileGlobals.window),
        document: Boolean(fileGlobals.document),
      }).toEqual({ file, window: true, document: true });
    }
  });

  test('CLAUDE.md names e2e and playwright.config.js in its lint coverage', () => {
    const claudeMd = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
    const eslintLine = claudeMd
      .split(/\r?\n/)
      .find((line) => line.startsWith('- `eslint.config.js`'));
    expect(eslintLine).toMatch(/\be2e\b/);
    expect(eslintLine).toMatch(/playwright\.config\.js/);
  });
});
