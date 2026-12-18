// Reference helper used by the scout to verify #103 on 8208c98 (the merge that
// broke master): with this file and the six conversions, and nothing else,
// the frontend suite passed 154 tests in 24 files on vitest 5.1.2.
// A starting point for the session, not a design decision: the tests, the
// guard and the documentation line are still to be written.
import { vi } from 'vitest';

// What an unstubbed call answers: the shape of an axios response with an empty
// body, so a component renders its empty state instead of throwing.
const EMPTY_ANSWER = () => Promise.resolve({ data: {} });

const VERBS = ['request', 'get', 'delete', 'head', 'options', 'post', 'put', 'patch'];

export function mockApi(realModule, overrides = {}) {
  const mock = {};
  for (const [name, value] of Object.entries(realModule)) {
    if (name === 'default') continue;
    if (typeof value !== 'function') {
      mock[name] = value;
      continue;
    }
    // getApiErrorMessage is pure, so a test gets the app's real message.
    mock[name] = vi.fn(name === 'getApiErrorMessage' ? value : EMPTY_ANSWER);
  }
  // The default export is the axios instance; a test never gets the real one.
  mock.default = Object.fromEntries(VERBS.map((verb) => [verb, vi.fn(EMPTY_ANSWER)]));
  return { ...mock, ...overrides };
}
