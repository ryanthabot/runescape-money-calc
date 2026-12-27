// The source-reading machinery the backend's source-scan guards share: a
// recursive walk of backend/src, repo-relative paths, and a blanker that
// reduces a module to its code (comments, string and regex literals and
// template text blanked, newlines kept, so every offset still maps to its
// line in the original file). The rules themselves — the allow-list
// membership guard (allowListGuard.test.js) and the one sort order
// (compareCodeUnitsGuard.test.js) — live in their own *.test.js files beside
// this helper. Nothing here touches a database or the app: it reads source
// files only.
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', 'src');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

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

module.exports = { SRC, codeOnly, sourceFiles, relative };
