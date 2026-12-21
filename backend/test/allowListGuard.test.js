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

const SRC = path.resolve(__dirname, '..', 'src');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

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

// Characters that can end an expression, so a `/` after one is a division: a
// word character, a closing bracket, a quote or a backtick.
const EXPRESSION_END = /[\w$)\]}'"`]/;

// Keywords that end in a word character but still expect an operand, so a `/`
// after one starts a regex literal.
const REGEX_AFTER_KEYWORD = new Set([
  'await', 'case', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'of',
  'return', 'throw', 'typeof', 'void', 'yield'
]);

// Whether the code read so far ends an expression: its previous significant
// character is an expression end, unless that is the last letter of a keyword
// expecting an operand.
function endsExpression(code) {
  let i = code.length - 1;
  while (i >= 0 && /\s/.test(code[i])) i -= 1;
  if (i < 0) return false;
  const ch = code[i];
  if (!EXPRESSION_END.test(ch)) return false;
  if (!/\w/.test(ch)) return true;
  let start = i;
  while (start > 0 && /\w/.test(code[start - 1])) start -= 1;
  return !REGEX_AFTER_KEYWORD.has(code.slice(start, i + 1));
}

// The index of the `/` closing the regex literal opened at `start`, or -1 when
// the line ends first. Escapes and character classes are honoured; -1 lets the
// caller keep the `/` as code instead of blanking on a guess.
function regexEnd(source, start) {
  let inClass = false;
  for (let i = start + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\\') {
      if (source[i + 1] === '\n' || source[i + 1] === '\r') return -1;
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      return -1;
    } else if (ch === '[') {
      inClass = true;
    } else if (ch === ']') {
      inClass = false;
    } else if (ch === '/' && !inClass) {
      return i;
    }
  }
  return -1;
}

// The source with comments and the contents of string and regex literals and
// the text of template literals blanked (newlines kept), so an `in` in prose, a
// message or a pattern is never read as an operator and every offset still maps
// to its line in the file. A template's `${...}` interpolation is code, not
// text, so it stays and is scanned like the code around it.
function codeOnly(source) {
  return blankCode(source, 0, false).out;
}

// Blanks code from `start`: to the end of `source`, or inside a template
// interpolation to the `}` that closes it. `braces` counts the object and block
// braces opened inside the interpolation so only its own closing brace ends it.
function blankCode(source, start, inInterpolation) {
  let out = '';
  let i = start;
  let braces = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (inInterpolation && ch === '}') {
      if (braces === 0) return { out, end: i + 1, closed: true };
      braces -= 1;
      out += ch;
      i += 1;
    } else if (inInterpolation && ch === '{') {
      braces += 1;
      out += ch;
      i += 1;
    } else if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (ch === "'" || ch === '"') {
      const string = blankString(source, i);
      out += string.out;
      i = string.end;
    } else if (ch === '`') {
      const template = blankTemplate(source, i);
      out += template.out;
      i = template.end;
    } else if (ch === '/' && !endsExpression(out)) {
      const end = regexEnd(source, i);
      if (end === -1) {
        out += ch;
        i += 1;
      } else {
        out += `/${' '.repeat(end - i - 1)}/`;
        i = end + 1;
      }
    } else {
      out += ch;
      i += 1;
    }
  }
  return { out, end: i, closed: false };
}

// A quoted string from its opening quote: the quotes stay, the contents become
// spaces and escapes keep their width.
function blankString(source, start) {
  const quote = source[start];
  let out = quote;
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === '\\') {
      // Keep a line continuation's newline so line numbers stay exact.
      out += source[i + 1] === '\n' ? ' \n' : '  ';
      i += 2;
    } else if (source[i] === quote) {
      out += quote;
      i += 1;
      break;
    } else {
      out += source[i] === '\n' ? '\n' : ' ';
      i += 1;
    }
  }
  return { out, end: i };
}

// A template literal from its opening backtick: its text is blanked, its
// `${...}` interpolations are blanked as code, and a template nested inside one
// is handled by the same rules.
function blankTemplate(source, start) {
  let out = '`';
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      out += source[i + 1] === '\n' ? ' \n' : '  ';
      i += 2;
    } else if (ch === '`') {
      out += '`';
      return { out, end: i + 1 };
    } else if (ch === '$' && source[i + 1] === '{') {
      const inner = blankCode(source, i + 2, true);
      out += '${';
      out += inner.out;
      if (inner.closed) out += '}';
      i = inner.end;
    } else {
      out += ch === '\n' ? '\n' : ' ';
      i += 1;
    }
  }
  return { out, end: i };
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

// Every JavaScript file under backend/src, recursively.
function sourceFiles(dir = SRC, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function relative(file) {
  return path.relative(REPO_ROOT, file).split(path.sep).join('/');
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
