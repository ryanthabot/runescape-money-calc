import { describe, it, expect, vi, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';

// This file uses the helper itself, so a component importing '../api' here is
// wired exactly as a page is in every other test file.
vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import * as mockedApi from '../api';
import { mockApi } from '../test/apiMock';

const testsDir = __dirname;
const apiFile = path.resolve(testsDir, '..', 'api.js');

const HELPER_FORM = `vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});`;

// Walk the source outside string literals and collect every vi.mock(...) /
// vi.doMock(...) call: a mock statement written as an example inside a test's
// string is data, not a mock.
function mockCalls(source) {
  const calls = [];
  let i = 0;
  let quote = null;

  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      i++;
      continue;
    }

    const match = /^vi\.(?:mock|doMock)\s*\(/.exec(source.slice(i));
    if (!match) {
      i++;
      continue;
    }

    const open = i + match[0].length - 1;
    const close = matchingParen(source, open);
    calls.push({ start: i, end: close, open });
    i = close + 1;
  }

  return calls;
}

// The index of the paren closing the one at openIndex, skipping strings.
function matchingParen(source, openIndex) {
  let depth = 0;
  let quote = null;

  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }

  return source.length - 1;
}

// The first argument when it is a plain string literal, else null.
function firstArgLiteral(source, openIndex) {
  let i = openIndex + 1;
  while (i < source.length && /\s/.test(source[i])) i++;

  const quote = source[i];
  if (quote !== "'" && quote !== '"') return null;

  let value = '';
  for (i++; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') {
      value += source[i + 1];
      i++;
      continue;
    }
    if (ch === quote) return value;
    value += ch;
  }

  return null;
}

// Does a module specifier point at frontend/src/api.js from this test file?
function resolvesToApi(specifier, filePath) {
  if (!specifier) return false;
  const resolved = path.resolve(path.dirname(filePath), specifier);
  return resolved === apiFile || `${resolved}.js` === apiFile;
}

// Every wholesale api stub: the first argument names src/api.js (extension or
// not) and the statement has no importOriginal/importActual to build on.
function findApiMocks(source, filePath) {
  return mockCalls(source)
    .filter((call) => resolvesToApi(firstArgLiteral(source, call.open), filePath))
    .filter((call) => {
      const statement = source.slice(call.start, call.end + 1);
      return !/\bimport(?:Original|Actual)\b/.test(statement);
    })
    .map((call) => {
      const line = source.slice(0, call.start).split('\n').length;
      return {
        file: filePath,
        line,
        message:
          `${path.basename(filePath)}:${line}: do not stub the api module wholesale ` +
          `(a bare automock or a hand-written list of functions). Write:\n${HELPER_FORM}`
      };
    });
}

const testFile = (name) => path.join(testsDir, name);

describe('every test file stubs the api module through mockApi', () => {
  it('finds no wholesale api stub under __tests__', () => {
    const files = fs.readdirSync(testsDir).filter((name) => name.endsWith('.js'));
    expect(files.length).toBeGreaterThan(0);
    const findings = files.flatMap((name) => {
      const filePath = testFile(name);
      return findApiMocks(fs.readFileSync(filePath, 'utf8'), filePath);
    });
    expect(findings.map((finding) => finding.message)).toEqual([]);
  });

  it('flags the bare automock', () => {
    const findings = findApiMocks("vi.mock('../api');", testFile('wikiViews.test.js'));
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(1);
    expect(findings[0].message).toContain('wikiViews.test.js:1');
    expect(findings[0].message).toContain(HELPER_FORM);
  });

  it('flags a hand-written factory and reports its line', () => {
    const source = `import { vi } from 'vitest';\n\nvi.mock('../api', () => ({\n  getMethods: vi.fn(),\n}));\n`;
    const findings = findApiMocks(source, testFile('MyMethods.test.js'));
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(3);
  });

  it('flags vi.doMock and the .js extension', () => {
    const findings = findApiMocks("vi.doMock('../api.js', () => ({}));", testFile('deepLinks.test.js'));
    expect(findings).toHaveLength(1);
  });

  it('accepts the helper form', () => {
    expect(findApiMocks(HELPER_FORM, testFile('wikiRowLinks.test.js'))).toEqual([]);
  });

  it('accepts a factory that imports the actual module', () => {
    const source = `vi.mock('../api', async () => {\n  const actual = await vi.importActual('../api');\n  return { ...actual, searchAll: vi.fn() };\n});`;
    expect(findApiMocks(source, testFile('GlobalSearch.test.js'))).toEqual([]);
  });

  it('accepts a mock of another module (api.test.js mocks axios)', () => {
    const source = `const http = vi.hoisted(() => ({ get: vi.fn() }));\nvi.mock('axios', () => ({ default: { create: vi.fn(() => http) } }));`;
    expect(findApiMocks(source, testFile('api.test.js'))).toEqual([]);
    expect(findApiMocks("vi.mock('../money');", testFile('money.test.js'))).toEqual([]);
  });

  it('ignores a mock statement written inside a string', () => {
    const source = `it('example', () => {\n  const example = "vi.mock('../api')";\n});`;
    expect(findApiMocks(source, testFile('apiMockGuard.test.js'))).toEqual([]);
  });
});

describe('mockApi', () => {
  let realApi;

  beforeAll(async () => {
    realApi = await vi.importActual('../api');
  });

  it('mocks exactly the real module’s function exports', () => {
    const mocked = mockApi(realApi);
    expect(Object.keys(mocked).sort()).toEqual(Object.keys(realApi).sort());
    for (const name of Object.keys(realApi)) {
      if (typeof realApi[name] === 'function' && name !== 'default') {
        expect(vi.isMockFunction(mocked[name]), name).toBe(true);
      }
    }
  });

  it('answers an unstubbed call with an empty axios response', async () => {
    const mocked = mockApi(realApi);
    await expect(mocked.getScreener({})).resolves.toEqual({ data: {} });
  });

  it('never hands a test the real axios instance', async () => {
    const mocked = mockApi(realApi);
    expect(mocked.default).not.toBe(realApi.default);
    for (const method of ['request', 'get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
      expect(vi.isMockFunction(mocked.default[method]), method).toBe(true);
      await expect(mocked.default[method]('/anything')).resolves.toEqual({ data: {} });
    }
  });

  it('delegates getApiErrorMessage to the real function', () => {
    const mocked = mockApi(realApi);
    expect(mocked.getApiErrorMessage(new Error('boom'))).toBe('boom');
    expect(mocked.getApiErrorMessage(null, 'fallback')).toBe('fallback');
  });

  it('lets an override win', async () => {
    const answer = { data: { items: [] } };
    const mocked = mockApi(realApi, { getScreener: vi.fn(() => Promise.resolve(answer)) });
    await expect(mocked.getScreener({})).resolves.toBe(answer);
  });

  it('renders a component that calls a function the test never stubbed', async () => {
    // The shape of MarketIndexes.js:35: a child added to a page calls an api
    // function and reads the promise it returns.
    function ChildAddedLater() {
      const [status, setStatus] = useState('loading');
      useEffect(() => {
        mockedApi.getScreener().then(() => setStatus('ready'));
      }, []);
      return <p>{status}</p>;
    }

    render(<ChildAddedLater />);
    expect(await screen.findByText('ready')).toBeInTheDocument();
  });
});
