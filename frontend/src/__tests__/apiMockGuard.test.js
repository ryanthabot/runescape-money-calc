import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { mockApi } from '../test/apiMock';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import MarketIndexes from '../components/MarketIndexes';

const testsDir = __dirname;
const srcDir = path.join(testsDir, '..');
const apiModule = path.join(srcDir, 'api');

// Relative specifier the tests use for the api module.
const API_SPECIFIER = '../api';

// The statement every test writes instead of a bare automock or a factory.
const HELPER_STATEMENT = `vi.mock('${API_SPECIFIER}', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});`;

function walkJs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJs(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length;
}

// Index just past the string literal starting at `start`.
function skipString(source, start) {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    i++;
  }
  return i;
}

// Index just past the closing parenthesis of the call opened at `open`.
function callEnd(source, open) {
  let depth = 0;
  let i = open;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(source, i);
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === '(') depth++;
    if (ch === ')') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return source.length;
}

// The first argument of the call at `open`, when it is a plain string literal.
function firstStringArgument(source, open) {
  let i = open + 1;
  while (i < source.length && /\s/.test(source[i])) i++;
  const quote = source[i];
  if (quote !== "'" && quote !== '"' && quote !== '`') return null;
  const raw = source.slice(i + 1, skipString(source, i) - 1);
  if (quote === '`' && raw.includes('${')) return null;
  return raw.replace(/\\(['"`\\])/g, '$1');
}

function resolvesToApiModule(literal, fromDir) {
  const target = path.resolve(fromDir, literal);
  return target === apiModule || target === `${apiModule}.js`;
}

// Every vi.mock/vi.doMock of src/api.js whose statement lacks importOriginal
// or importActual: a bare automock and a hand-written factory both fail.
function findApiStubs(source, filePath = path.join(testsDir, 'example.test.js')) {
  const findings = [];
  const pattern = /\bvi\.(?:mock|doMock)\s*\(/g;
  let match;
  while ((match = pattern.exec(source))) {
    const open = match.index + match[0].length - 1;
    const statement = source.slice(match.index, callEnd(source, open));
    const literal = firstStringArgument(source, open);
    if (!literal || !resolvesToApiModule(literal, path.dirname(filePath))) continue;
    if (/importOriginal|importActual/.test(statement)) continue;
    findings.push({
      line: lineOf(source, match.index),
      statement: statement.split('\n')[0].trim()
    });
  }
  return findings;
}

// Fixtures are assembled at run time so this file's own source does not look
// like the stubs it detects (it is scanned like every other test file).
const stub = (body = '') => `vi.mock('${API_SPECIFIER}'${body})`;
const BARE_AUTOMOCK = stub();
const FACTORY_WITHOUT_IMPORT = stub(", () => ({ getScreener: vi.fn() })");
const HELPER_FORM = stub(`, async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
}`);
const MOCK_OF_ANOTHER_MODULE = "vi.mock('axios', () => ({ get: vi.fn() }))";

describe('the api module stub guard', () => {
  it('flags a bare automock', () => {
    const findings = findApiStubs(BARE_AUTOMOCK);
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(1);
  });

  it('flags a hand-written factory without importOriginal', () => {
    expect(findApiStubs(FACTORY_WITHOUT_IMPORT)).toHaveLength(1);
  });

  it('flags the api module written with its extension', () => {
    expect(findApiStubs(`vi.mock('${API_SPECIFIER}.js')`)).toHaveLength(1);
  });

  it('flags vi.doMock too', () => {
    expect(findApiStubs(`vi.doMock('${API_SPECIFIER}')`)).toHaveLength(1);
  });

  it('accepts the helper form', () => {
    expect(findApiStubs(HELPER_FORM)).toEqual([]);
  });

  it('accepts a mock of another module', () => {
    expect(findApiStubs(MOCK_OF_ANOTHER_MODULE)).toEqual([]);
  });

  it('reports the line of the offending statement', () => {
    const source = `import { vi } from 'vitest';\n\n${BARE_AUTOMOCK}\n`;
    expect(findApiStubs(source)[0].line).toBe(3);
  });
});

describe('every test stubs the api module through mockApi', () => {
  const testFiles = walkJs(testsDir);

  it('finds test files to scan', () => {
    expect(testFiles.length).toBeGreaterThan(0);
  });

  for (const file of testFiles) {
    it(`${path.relative(srcDir, file).replace(/\\/g, '/')}`, () => {
      const findings = findApiStubs(fs.readFileSync(file, 'utf8'), file);
      const message = findings
        .map(
          (finding) =>
            `${path.relative(srcDir, file)}:${finding.line}: replace \`${finding.statement}\` with:\n${HELPER_STATEMENT}`
        )
        .join('\n');
      expect(findings, message).toEqual([]);
    });
  }
});

describe('mockApi', () => {
  const functionExports = (module) =>
    Object.keys(module)
      .filter((name) => name !== 'default' && typeof module[name] === 'function')
      .sort();

  it('mocks every named function export of the real module', async () => {
    const realApi = await vi.importActual('../api');
    const mocked = mockApi(realApi);

    expect(functionExports(mocked)).toEqual(functionExports(realApi));
    for (const name of functionExports(realApi)) {
      expect(vi.isMockFunction(mocked[name]), name).toBe(true);
    }
  });

  it('answers an unstubbed call with an empty axios response', async () => {
    const mocked = mockApi(await vi.importActual('../api'));
    await expect(mocked.getScreener()).resolves.toEqual({ data: {} });
  });

  it('lets an override win', async () => {
    const override = vi.fn().mockResolvedValue({ data: { items: [] } });
    const mocked = mockApi(await vi.importActual('../api'), { getScreener: override });

    expect(mocked.getScreener).toBe(override);
    await expect(mocked.getScreener()).resolves.toEqual({ data: { items: [] } });
  });

  it('keeps the real getApiErrorMessage unless a test overrides it', async () => {
    const mocked = mockApi(await vi.importActual('../api'));

    expect(
      mocked.getApiErrorMessage({ response: { data: { error: { message: 'Backend said no' } } } }, 'fallback')
    ).toBe('Backend said no');
    expect(mocked.getApiErrorMessage(new Error('offline'), 'fallback')).toBe('offline');
    expect(mocked.getApiErrorMessage({}, 'fallback')).toBe('fallback');
  });

  it('never hands out the real axios instance', async () => {
    const realApi = await vi.importActual('../api');
    const mocked = mockApi(realApi);

    expect(mocked.default).not.toBe(realApi.default);
    for (const method of ['request', 'get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
      expect(vi.isMockFunction(mocked.default[method]), method).toBe(true);
      await expect(mocked.default[method]()).resolves.toEqual({ data: {} });
    }
  });

  it('lets a component call a function the test never stubbed', async () => {
    // The module mock at the top of this file is mockApi with no overrides, so
    // getMarketIndexes is unstubbed: MarketIndexes must render its empty state.
    render(<MarketIndexes />);
    expect(await screen.findByText(/No market index data yet/)).toBeInTheDocument();
  });
});
