import { vi } from 'vitest';

// The shape of an axios response with an empty body. A component that calls a
// function the test never thought about then renders its empty state instead
// of throwing - and, unlike a rejection, it puts no error alert on the page.
const emptyResponse = () => Promise.resolve({ data: {} });

// The axios instance methods a test could reach through the default export.
const AXIOS_METHODS = ['request', 'get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

// Build a stub of frontend/src/api.js from the real module, so a function added
// later is a mock from the moment it exists: no test file lists api functions.
//
//   vi.mock('../api', async (importOriginal) => {
//     const { mockApi } = await import('../test/apiMock');
//     return mockApi(await importOriginal());
//   });
//
// overrides come last, for a test that needs its own answer up front.
export function mockApi(realModule, overrides = {}) {
  const mocked = {};

  for (const name of Object.keys(realModule)) {
    const value = realModule[name];

    if (name === 'default') {
      // Never hand a test the real axios instance: it would send requests.
      const instance = {};
      for (const method of AXIOS_METHODS) instance[method] = vi.fn(emptyResponse);
      mocked.default = instance;
      continue;
    }

    if (typeof value !== 'function') {
      // Not a function (there is none today): keep it as the real module has it.
      mocked[name] = value;
      continue;
    }

    if (name === 'getApiErrorMessage') {
      // Pure (api.js:12-19): a test sees the app's real message unless it sets
      // its own implementation.
      mocked[name] = vi.fn((...args) => value(...args));
      continue;
    }

    mocked[name] = vi.fn(emptyResponse);
  }

  return { ...mocked, ...overrides };
}
