// The lint gate (issue #105; docs/design/direction.md, section 4.3 and slice
// 12 of the page plan). `react-hooks/set-state-in-effect` is on at `error`
// for every file of frontend/src, and `npm run lint` fails on any warning in
// backend/src, backend/test, frontend/src, shared and scripts. The design
// direction closed the rule's sites slice by slice; this pins the gate that
// keeps them closed: the rule on, no site silenced with a disable comment,
// the script at zero warnings, and CI linting through that script. It reads
// files only — no linter runs here, so it needs none of the root's
// dependencies, which the backend job of CI does not install.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
// Line endings differ between checkouts; normalise them before matching.
const readText = (name) => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const eslintConfig = readText('eslint.config.js');
const relative = (file) => path.relative(root, file).split(path.sep).join('/');

const RULE = 'react-hooks/set-state-in-effect';
const LINT_AREAS = ['backend/src', 'backend/test', 'frontend/src', 'shared', 'scripts'];

// The words of a script, as a shell splits them (none of them is quoted).
const scriptWords = (script) => script.trim().split(/\s+/);

// The config's code without its comment-only lines, so a rule named in a
// comment is not read as a setting.
const configCode = eslintConfig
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

describe('npm run lint', () => {
  const words = scriptWords(packageJson.scripts.lint);

  it('is eslint over the five code areas', () => {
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

describe('a workflow step\'s command', () => {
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

  it('is the step\'s run: line', () => {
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
