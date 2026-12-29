// The lint gate (pull request #105 is the one it supersedes;
// docs/design/direction.md, section 4.3 and slice 12 of the page plan).
// `react-hooks/set-state-in-effect` is on at `error` for every file of
// frontend/src, and `npm run lint` fails on any warning across the areas it
// lints (backend/src, backend/test, frontend/src, shared, scripts, e2e and
// playwright.config.js). The design direction closed the rule's sites slice
// by slice; this suite pins the gate that keeps them closed: the rule on, no
// site silenced with a disable comment, the script at zero warnings, and CI
// linting through that script — and, from the gate's earlier rounds (#939,
// #1026, #1110), that the end-to-end suite and its helpers stay linted with
// the right globals. It reads files only — no linter runs here, so it needs
// none of the root's dependencies, which the backend job of CI does not
// install.
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
// Line endings differ between checkouts; normalise them before matching.
const readText = (name) => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const eslintConfigSource = readText('eslint.config.js');
const relative = (file) => path.relative(root, file).split(path.sep).join('/');

const RULE = 'react-hooks/set-state-in-effect';
const LINT_AREAS = ['backend/src', 'backend/test', 'frontend/src', 'shared', 'scripts', 'e2e', 'playwright.config.js'];

// The words of a script, as a shell splits them (none of them is quoted).
const scriptWords = (script) => script.trim().split(/\s+/);

// The config's code without its comment-only lines, so a rule named in a
// comment is not read as a setting.
const configCode = eslintConfigSource
  .split('\n')
  .filter((line) => !line.trim().startsWith('//'))
  .join('\n');

// Every `'rule': 'level'` entry a flat config makes for one rule.
const settingsOf = (rule) =>
  Array.from(configCode.matchAll(new RegExp(`['"]${rule}['"]\\s*:\\s*['"]\\w+['"]`, 'g')), (entry) => entry[0]);

// An eslint-disable directive on one line of code, with the rules it names:
// none, for a bare directive that silences every rule; null for a line
// without one.
function disableDirective(line) {
  const match = /eslint-disable(?:-next-line|-line)?\s*([^\n]*)/.exec(line);
  if (!match) return null;
  // The list of rules ends at the directive's ` -- description`, or at the
  // close of a block comment.
  const list = match[1].split(/\s+--\s+|\*\//)[0];
  return { rules: list.split(/[,\s]+/).filter(Boolean) };
}

// The eslint-disable directives in the JavaScript under a directory, each
// with where it is.
function disableDirectives(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      disableDirectives(full, out);
    } else if (entry.name.endsWith('.js')) {
      fs.readFileSync(full, 'utf8')
        .split(/\r?\n/)
        .forEach((line, index) => {
          const directive = disableDirective(line);
          if (directive) out.push({ where: `${relative(full)}:${index + 1}`, rules: directive.rules });
        });
    }
  }
  return out;
}

const indentation = (line) => line.length - line.trimStart().length;

// The command of the step a workflow names, read from the YAML's own text:
// its `run:` line, or the block that line opens. Null when the workflow has
// no step of that name.
function stepCommand(workflow, name) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  if (start === -1) return null;
  const stepIndent = indentation(lines[start]);
  const command = [];
  // The `run:` line's indentation, once a block (`|` or `>`) opens under it.
  let blockIndent = null;
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') {
      if (blockIndent !== null) command.push('');
      continue;
    }
    const indent = indentation(line);
    // The step ends at the next step of the job, or at the job's end.
    if (indent <= stepIndent) break;
    const run = blockIndent === null && /^\s*run:\s*(.*)$/.exec(line);
    if (run) {
      if (run[1] === '|' || run[1] === '>') blockIndent = indent;
      else command.push(run[1].trim());
    } else if (blockIndent !== null && indent > blockIndent) {
      command.push(line.trim());
    }
  }
  return command.join('\n');
}

// What CI must lint through: the script, or a command of its own that keeps
// the zero-warning budget.
const THROUGH_THE_GATE = /^npm run lint$|--max-warnings=0\b/;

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

// Every .js file under a directory, at any depth, as repo-relative POSIX
// paths (issue #1110: a non-recursive listing never saw a nested e2e file).
function listJsFiles(directory, prefix) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) return listJsFiles(path.join(directory, entry.name), relative);
    return entry.isFile() && entry.name.endsWith('.js') ? [relative] : [];
  });
}

describe('npm run lint', () => {
  const words = scriptWords(packageJson.scripts.lint);

  it('is eslint over the linted areas', () => {
    expect(words[0]).toBe('eslint');
    expect(words.slice(1).filter((word) => !word.startsWith('--'))).toEqual(LINT_AREAS);
  });

  it('fails on any warning: --max-warnings=0, and no other budget', () => {
    expect(words.filter((word) => word.startsWith('--max-warnings'))).toEqual(['--max-warnings=0']);
  });
});

describe('eslint.config.js', () => {
  it(`sets ${RULE} once, and at error`, () => {
    expect(settingsOf(RULE)).toEqual([`'${RULE}': 'error'`]);
  });

  it('sets it in the block that lints frontend/src', () => {
    const block = configCode.indexOf("files: ['frontend/src/**/*.js']");
    const entry = configCode.indexOf(`'${RULE}': 'error'`);
    expect(block).toBeGreaterThan(-1);
    expect(entry).toBeGreaterThan(block);
    // No other block starts between the two, so the entry is the frontend's.
    expect(configCode.slice(block, entry)).not.toMatch(/\n\s*files:/);
  });
});

describe('an eslint-disable directive', () => {
  it('names its rules, and is bare when it names none', () => {
    expect(disableDirective('// eslint-disable-next-line no-unused-vars -- destructured only to drop it.')).toEqual({
      rules: ['no-unused-vars']
    });
    expect(disableDirective(`/* eslint-disable ${RULE} */`)).toEqual({ rules: [RULE] });
    expect(disableDirective('/* eslint-disable-next-line a, b -- why */')).toEqual({ rules: ['a', 'b'] });
    expect(disableDirective('// eslint-disable-next-line')).toEqual({ rules: [] });
  });

  it('is not read on a line without one', () => {
    expect(disableDirective('const x = 1; // nothing disabled here')).toBeNull();
    expect(disableDirective('// eslint-enable')).toBeNull();
  });
});

describe('frontend/src', () => {
  it('has no disable comment that silences the rule', () => {
    // A bare directive, or one naming the rule, would turn it off where it
    // stands: a site is reworked, never silenced.
    const silencing = disableDirectives(path.join(root, 'frontend/src'))
      .filter(({ rules }) => rules.length === 0 || rules.includes(RULE))
      .map(({ where }) => where);
    expect(silencing).toEqual([]);
  });
});

// Issue #1251: the flat config's `ignores` are the one way out of the gate
// nothing watched. A pattern naming a frontend/src path — a generated file,
// a scratch file, a 'temporary' exclusion — would drop the file from every
// lint pass: the rule at error would not apply to it, --max-warnings=0 would
// never see it, and the disable-comment sweep above can only sweep files the
// config still lints. So the gate walks frontend/src and holds every ignore
// pattern against every file, the way a flat-config pattern is matched.
describe('the flat config ignores (#1251)', () => {
  const ignorePatterns = loadEslintConfig().flatMap((block) => block.ignores || []);
  const frontendFiles = listJsFiles(path.join(root, 'frontend/src'), 'frontend/src');

  // `matchesFilePattern` reads the `*` and `**` shapes the config writes. A
  // wildcard-free ignore names a directory, and eslint ignores everything
  // under it, so that form is matched by prefix.
  const ignoresFile = (pattern, file) =>
    matchesFilePattern(pattern, file) ||
    (!/[*?]/.test(pattern) && file.startsWith(`${pattern.replace(/\/+$/, '')}/`));

  it('name no frontend/src file, so no source escapes the whole gate', () => {
    const escaped = frontendFiles.flatMap((file) =>
      ignorePatterns
        .filter((pattern) => ignoresFile(pattern, file))
        .map((pattern) => `${file} (ignored by '${pattern}')`)
    );
    expect(escaped).toEqual([]);
  });
});

describe("a workflow step's command", () => {
  const workflow = [
    'jobs:',
    '  build:',
    '    steps:',
    '      - name: Lint',
    '        run: npm run lint',
    '      - name: Other',
    '        env:',
    '          FOO: bar',
    '        run: |',
    '          node --version',
    '',
    '          npm test',
    '      - uses: actions/checkout@v7',
    '  second:',
    '    steps:',
    '      - name: Third',
    '        run: npm run build',
    '  '
  ].join('\n');

  it("is the step's run: line", () => {
    expect(stepCommand(workflow, 'Lint')).toBe('npm run lint');
    expect(stepCommand(workflow, 'Third')).toBe('npm run build');
  });

  it('is the block a run: line opens, up to the end of its step', () => {
    expect(stepCommand(workflow, 'Other')).toBe('node --version\n\nnpm test');
  });

  it('is null where the workflow has no step of that name', () => {
    expect(stepCommand(workflow, 'Deploy')).toBeNull();
  });
});

describe.each(['ci.yml', 'release.yml'])('.github/workflows/%s', (file) => {
  it('lints through the gate: the script that fails on any warning', () => {
    const command = stepCommand(readText(path.join('.github', 'workflows', file)), 'Lint');
    // The message names the command, so a changed workflow says what it runs.
    expect({ command }).toEqual({ command: expect.stringMatching(THROUGH_THE_GATE) });
  });
});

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
  const e2eFiles = listJsFiles(path.join(root, 'e2e'), 'e2e');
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

// Issue #1110: the browser-globals block matched only top-level specs, and the
// file list above was non-recursive, so a nested e2e file escaped both.
describe('the ESLint gate covers nested e2e files (#1110)', () => {
  const eslintConfig = loadEslintConfig();

  test('a spec in a subdirectory keeps browser globals', () => {
    const fileGlobals = globalsFor(eslintConfig, 'e2e/trades/page.spec.js');
    expect(fileGlobals.window).toBeDefined();
    expect(fileGlobals.document).toBeDefined();
  });

  test('a helper in a subdirectory gets Node globals and no browser globals', () => {
    const fileGlobals = globalsFor(eslintConfig, 'e2e/helpers/server.js');
    expect(fileGlobals.process).toBeDefined();
    expect(fileGlobals.window).toBeUndefined();
    expect(fileGlobals.document).toBeUndefined();
  });

  test('the e2e file walk descends into subdirectories', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-walk-'));
    try {
      fs.mkdirSync(path.join(scratch, 'trades'));
      fs.writeFileSync(path.join(scratch, 'server.js'), '');
      fs.writeFileSync(path.join(scratch, 'trades', 'page.spec.js'), '');
      expect(listJsFiles(scratch, 'e2e').sort()).toEqual(['e2e/server.js', 'e2e/trades/page.spec.js']);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
});
