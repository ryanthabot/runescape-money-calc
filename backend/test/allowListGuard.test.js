// Source-scan guard for issues #659, #684 and #690: code must never check a
// request-supplied name against a plain-object allow-list with `in`. `in`
// walks the prototype chain, so `sort in SORT_KEYS` accepts `constructor`,
// `toString` or `valueOf` and the route silently sorts on an inherited
// function instead of answering 400. ESLint cannot express this rule, so this
// reads backend/src the way the frontend's DataTable layout guard and the
// money/api-mock guards read their sources.
//
// The safe shapes are the own-property tests (Object.hasOwn(SORT_KEYS, sort),
// Object.prototype.hasOwnProperty.call(SORT_KEYS, sort)) and an array's
// includes. A row lookup (`key in row`) and a `for (... in ...)` loop are not
// membership tests against an allow-list and pass. Nothing here touches a
// database or the app: it reads source files only.
const fs = require('fs');
const path = require('path');
// The blanking machinery and the backend/src walk are shared with the
// one-sort-order guard in ./sourceScan.js.
const { SRC, codeOnly, sourceFiles, relative } = require('./sourceScan');

// The allow-list names in backend/src today. The conventions below already
// cover them; the set pins them by name so a rename cannot quietly drop one
// out of the scan.
const PINNED_ALLOW_LISTS = new Set([
  'ALCH_SORTS',
  'ALLOWED_HOST',
  'DEAL_SORTS',
  'FLIP_SORTS',
  'SCREENER_SORTS',
  'VALID_DIRECTIONS'
]);

// The naming conventions the code uses for an allow-list, matched
// case-insensitively: VALID_X, ALLOWED_X, X_ALLOWED, X_SORTS, X_ALLOWLIST and
// X_KEYS (a key set is an allow-list by shape).
const ALLOW_LIST_PATTERNS = [
  /^VALID_/i,
  /^ALLOWED_/i,
  /_ALLOWED$/i,
  /_SORTS$/i,
  /_ALLOWLIST$/i,
  /_KEYS$/i
];

function isAllowListName(name) {
  return PINNED_ALLOW_LISTS.has(name) || ALLOW_LIST_PATTERNS.some((pattern) => pattern.test(name));
}

// The [start, end] ranges of `for (...)` headers, so a for-in loop is never
// read as a membership test.
function forHeaders(code) {
  const ranges = [];
  for (const match of code.matchAll(/\bfor\s*\(/g)) {
    let depth = 0;
    for (let i = match.index + match[0].length - 1; i < code.length; i += 1) {
      if (code[i] === '(') depth += 1;
      else if (code[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          ranges.push([match.index, i]);
          break;
        }
      }
    }
  }
  return ranges;
}

// The expression on the left of an `in` at `at`, for the failure message.
function leftOperand(code, at) {
  let end = at;
  while (end > 0 && /\s/.test(code[end - 1])) end -= 1;
  let start = end;
  while (start > 0 && /[\w$.[\]'"]/.test(code[start - 1])) start -= 1;
  return code.slice(start, end);
}

// Every membership test in `source` whose right-hand side ends in an
// allow-list name. The right-hand side is read as a whole dotted path
// (`SORT_KEYS`, `mod.SORT_KEYS`, `config.VALID_DIRECTIONS`) and only its last
// segment is judged, so a member expression cannot hide the allow-list.
function scanSource(source, file = '<source>') {
  const code = codeOnly(source);
  const headers = forHeaders(code);
  const problems = [];
  for (const match of code.matchAll(/\bin\b/g)) {
    const at = match.index;
    if (headers.some(([start, end]) => at >= start && at <= end)) continue;
    const rhs = code.slice(at + 2).match(/^\s*([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)/);
    if (!rhs) continue;
    const name = rhs[1].replace(/\s*\.\s*/g, '.');
    const lastSegment = name.slice(name.lastIndexOf('.') + 1);
    if (!isAllowListName(lastSegment)) continue;
    const line = code.slice(0, at).split('\n').length;
    const subject = leftOperand(code, at);
    problems.push({ file, line, name, subject, expression: `${subject} in ${name}` });
  }
  return problems;
}

function scanTree(dir = SRC) {
  return sourceFiles(dir).flatMap((file) => scanSource(fs.readFileSync(file, 'utf8'), relative(file)));
}

// The left operand to name in the suggested fix: the tested expression when it
// reads as one, else a generic placeholder (`'a' in SORT_KEYS` blanks the string
// to quotes, which is no name to suggest).
function suggestedSubject(subject) {
  return subject && /^[A-Za-z_$]/.test(subject) ? subject : 'value';
}

function describeProblem({ file, line, expression, name, subject }) {
  const tested = suggestedSubject(subject);
  return (
    `${file}:${line}: '${expression}' tests membership of an allow-list with 'in', which also ` +
    `accepts Object.prototype names; use Object.hasOwn(${name}, ${tested}) or ${name}.includes(${tested})`
  );
}

describe('the allow-list membership guard', () => {
  it('fails an `in` test against an allow-list, naming the file, line and expression', () => {
    const problems = scanSource('if (key in SORT_KEYS) {\n  use(key);\n}\n', 'backend/src/routes/example.js');
    expect(problems.map(describeProblem)).toEqual([
      "backend/src/routes/example.js:1: 'key in SORT_KEYS' tests membership of an allow-list with 'in', which also accepts Object.prototype names; use Object.hasOwn(SORT_KEYS, key) or SORT_KEYS.includes(key)"
    ]);
  });

  it('fails an `in` test against an allow-list reached through a member expression', () => {
    const problems = scanSource('if (key in mod.SORT_KEYS) use(key);\n', 'backend/src/routes/example.js');
    expect(problems.map(describeProblem)).toEqual([
      "backend/src/routes/example.js:1: 'key in mod.SORT_KEYS' tests membership of an allow-list with 'in', which also accepts Object.prototype names; use Object.hasOwn(mod.SORT_KEYS, key) or mod.SORT_KEYS.includes(key)"
    ]);
    expect(scanSource('if (dir in config.VALID_DIRECTIONS) use(dir);\n').map((problem) => problem.name)).toEqual([
      'config.VALID_DIRECTIONS'
    ]);
  });

  it('normalizes whitespace around the dots of a member expression', () => {
    expect(scanSource('if (key in mod . SORT_KEYS) use(key);\n').map((problem) => problem.name)).toEqual([
      'mod.SORT_KEYS'
    ]);
  });

  it('passes a member expression whose last segment is not an allow-list', () => {
    expect(scanSource('if (key in row.value) value = row[key];\n')).toEqual([]);
  });

  it('passes an own-property test', () => {
    expect(scanSource('if (!Object.hasOwn(SORT_KEYS, key)) return badRequest(res);\n')).toEqual([]);
  });

  it('passes an array include', () => {
    expect(scanSource('if (!SORT_KEYS.includes(key)) return badRequest(res);\n')).toEqual([]);
  });

  it('passes a row lookup that is not an allow-list', () => {
    expect(scanSource('if (key in row) value = row[key];\n')).toEqual([]);
  });

  it('passes a for-in loop', () => {
    expect(scanSource('for (const key in SORT_KEYS) {\n  use(key);\n}\n')).toEqual([]);
  });

  it('passes a mention in a comment or a string', () => {
    expect(scanSource("// never write `sort in FLIP_SORTS`\nconst message = 'sort in FLIP_SORTS';\n")).toEqual([]);
  });

  it('scans code inside a template interpolation', () => {
    expect(scanSource("const label = `${key in SORT_KEYS ? 'a' : 'b'}`;\n")).toHaveLength(1);
  });

  it('keeps a template\'s plain text out of the scan', () => {
    expect(scanSource('const message = `sort in FLIP_SORTS`;\n')).toEqual([]);
  });

  it('scans a template nested inside an interpolation', () => {
    expect(scanSource("const label = `${a ? `${key in SORT_KEYS}` : ''}`;\n")).toHaveLength(1);
  });

  it('does not end an interpolation at a brace inside a string or an object', () => {
    expect(scanSource("const label = `${fn('}')} ${ { a: 1 }.a } ${key in SORT_KEYS}`;\n")).toHaveLength(1);
  });

  it('keeps line numbers across a template interpolation', () => {
    const problems = scanSource('const label = `\ntext ${key in SORT_KEYS}\n`;\n');
    expect(problems.map((problem) => problem.line)).toEqual([2]);
  });

  it('names the tested expression, not a fixed `key`, in the suggestion', () => {
    const [problem] = scanSource('if (dir in config.VALID_DIRECTIONS) use(dir);\n', 'backend/src/routes/example.js');
    expect(describeProblem(problem)).toContain(
      'use Object.hasOwn(config.VALID_DIRECTIONS, dir) or config.VALID_DIRECTIONS.includes(dir)'
    );
  });

  it('falls back to a generic name when the tested expression cannot be read', () => {
    const [problem] = scanSource("if ('a' in SORT_KEYS) use();\n");
    expect(describeProblem(problem)).toContain('Object.hasOwn(SORT_KEYS, value) or SORT_KEYS.includes(value)');
  });

  it("reads a regex literal's quote as a regex, not a string", () => {
    expect(scanSource("const re = /'/; if (key in SORT_KEYS) use(key);\n")).toHaveLength(1);
  });

  it('reads a regex literal containing // as a regex, not a line comment', () => {
    expect(scanSource('const re = /[//]/; if (key in SORT_KEYS) use(key);\n')).toHaveLength(1);
  });

  it('keeps a regex literal whole across an escaped slash and a character class', () => {
    expect(scanSource("const a = /x\\/'/; if (key in FLIP_SORTS) use(key);\n")).toHaveLength(1);
    expect(scanSource("const b = /[/']/; if (key in FLIP_SORTS) use(key);\n")).toHaveLength(1);
  });

  it('reads a regex literal after a keyword as a regex', () => {
    expect(scanSource("function f() { return /'/; } if (key in SORT_KEYS) use(key);\n")).toHaveLength(1);
  });

  it('still reads a slash after an expression as division', () => {
    expect(scanSource('const half = (a + b) / 2;\nif (key in SORT_KEYS) use(key);\n')).toHaveLength(1);
    expect(scanSource('const half = total / 2;\nif (key in SORT_KEYS) use(key);\n')).toHaveLength(1);
  });

  it('ignores an allow-list mention inside a regex literal', () => {
    expect(scanSource('const re = /in SORT_KEYS/;\n')).toEqual([]);
  });

  it('treats an unterminated regex as code instead of blanking the line', () => {
    expect(scanSource('const re = /abc; if (key in SORT_KEYS) use(key);\n')).toHaveLength(1);
  });

  it('keeps line numbers across a regex literal', () => {
    const problems = scanSource("const re = /'/;\nif (key in SORT_KEYS) use(key);\n");
    expect(problems.map((problem) => problem.line)).toEqual([2]);
  });

  it('reads the naming conventions case-insensitively', () => {
    expect(scanSource('if (key in allowed_hosts) use(key);\n')).toHaveLength(1);
    expect(scanSource('if (key in valid_directions) use(key);\n')).toHaveLength(1);
    expect(scanSource('if (key in flip_sorts) use(key);\n')).toHaveLength(1);
    expect(scanSource('if (key in some_allowlist) use(key);\n')).toHaveLength(1);
    expect(scanSource('if (key in hosts_allowed) use(key);\n')).toHaveLength(1);
  });

  it('scans every JavaScript file under backend/src, recursively', () => {
    const files = sourceFiles().map((file) => path.relative(SRC, file).split(path.sep).join('/'));

    // An independent walk (readdir + stat) proves the guard's own walk is
    // recursive and complete rather than just agreeing with itself.
    const expected = [];
    (function walk(dir, prefix) {
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        if (fs.statSync(full).isDirectory()) walk(full, rel);
        else if (name.endsWith('.js')) expected.push(rel);
      }
    })(SRC, '');

    expect(files.sort()).toEqual(expected.sort());
    expect(files).toEqual(
      expect.arrayContaining([
        'index.js',
        'middleware/queryParams.js',
        'models/database.js',
        'routes/market.js',
        'services/weirdgloop.js'
      ])
    );
  });

  it('finds no allow-list membership test in backend/src', () => {
    expect(scanTree().map(describeProblem)).toEqual([]);
  });
});
