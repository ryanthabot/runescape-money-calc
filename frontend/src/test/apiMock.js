import { vi } from 'vitest';

// A test that stubs the api module wholesale claims to know every api function
// the pages it renders will ever call. Build the mock from the real module
// instead: every named function export becomes a vi.fn() answering with an
// empty axios response, so a page calling one the test never thought about
// renders its empty state instead of throwing on `undefined.then`.
const emptyResponse = () => Promise.resolve({ data: {} });

// The default export is the shared axios instance. A test must never get the
// real one - its methods would send requests - so it becomes an object of
// mocks with the same answers.
const AXIOS_METHODS = ['request', 'get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

export function mockApi(realModule, overrides = {}) {
  const mocked = {};

  for (const [name, value] of Object.entries(realModule)) {
    if (name === 'default') continue;
    if (typeof value !== 'function') {
      // Any other named export passes through unchanged (there is none today).
      mocked[name] = value;
    } else if (name === 'getApiErrorMessage') {
      // Pure: keep the app's real message unless a test sets its own.
      mocked[name] = vi.fn((...args) => realModule.getApiErrorMessage(...args));
    } else {
      mocked[name] = vi.fn(emptyResponse);
    }
  }

  mocked.default = Object.fromEntries(AXIOS_METHODS.map((method) => [method, vi.fn(emptyResponse)]));

  // Overrides come last, so a test can replace any of the above.
  return { ...mocked, ...overrides };
}
