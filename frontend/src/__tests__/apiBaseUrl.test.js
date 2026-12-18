import { describe, it, expect, vi } from 'vitest';

// axios is replaced so that creating the client sends nothing and can be
// inspected. The api module itself is not stubbed: this file tests how it is
// built, not what its functions do.
const axios = vi.hoisted(() => {
  const client = { get: vi.fn(), post: vi.fn() };
  return { client, create: vi.fn(() => client) };
});
vi.mock('axios', () => ({ default: { create: axios.create } }));

// The helper under test, and the real axios for how it joins a base and a path.
const { DEV_API_URL, resolveApiBaseUrl } = await vi.importActual('../apiBaseUrl');
const realAxios = await vi.importActual('axios');

describe('resolveApiBaseUrl', () => {
  it('lets an explicit VITE_API_URL win, in a built app and in the dev server alike', () => {
    expect(resolveApiBaseUrl({ DEV: false, VITE_API_URL: 'http://127.0.0.1:3103' })).toBe(
      'http://127.0.0.1:3103'
    );
    expect(resolveApiBaseUrl({ DEV: true, VITE_API_URL: 'http://127.0.0.1:3103' })).toBe(
      'http://127.0.0.1:3103'
    );
    expect(resolveApiBaseUrl({ DEV: false, VITE_API_URL: ' https://example.invalid/api ' })).toBe(
      'https://example.invalid/api'
    );
  });

  it("is relative in a built app with no VITE_API_URL, so calls land on the page's own origin", () => {
    expect(resolveApiBaseUrl({ DEV: false, VITE_API_URL: undefined })).toBe('');
    expect(resolveApiBaseUrl({ DEV: false, PROD: true })).toBe('');
    expect(resolveApiBaseUrl({ DEV: false, VITE_API_URL: '' })).toBe('');
    expect(resolveApiBaseUrl({ DEV: false, VITE_API_URL: '   ' })).toBe('');
  });

  it('keeps http://127.0.0.1:3003 for the dev server with no VITE_API_URL', () => {
    expect(DEV_API_URL).toBe('http://127.0.0.1:3003');
    expect(resolveApiBaseUrl({ DEV: true })).toBe('http://127.0.0.1:3003');
    expect(resolveApiBaseUrl({ DEV: true, VITE_API_URL: '' })).toBe('http://127.0.0.1:3003');
  });

  it('treats a missing, empty or wrongly typed value as unset', () => {
    expect(resolveApiBaseUrl(undefined)).toBe('');
    expect(resolveApiBaseUrl({})).toBe('');
    expect(resolveApiBaseUrl({ DEV: true, VITE_API_URL: 3003 })).toBe('http://127.0.0.1:3003');
  });
});

describe('how axios joins the base with a request path', () => {
  const uri = (env) => realAxios.getUri({ baseURL: resolveApiBaseUrl(env), url: '/api/search', params: { query: 'yew' } });

  it('keeps a built app on the page that served it', () => {
    expect(uri({ DEV: false })).toBe('/api/search?query=yew');
  });

  it('sends the dev server to the backend on 3003, or wherever VITE_API_URL says', () => {
    expect(uri({ DEV: true })).toBe('http://127.0.0.1:3003/api/search?query=yew');
    expect(uri({ DEV: true, VITE_API_URL: 'http://127.0.0.1:3103/' })).toBe('http://127.0.0.1:3103/api/search?query=yew');
  });
});

describe('the api client', () => {
  it('takes its base URL from the helper and the build environment', async () => {
    const { default: api } = await import('../api');

    expect(axios.create).toHaveBeenCalledTimes(1);
    expect(axios.create).toHaveBeenCalledWith(
      expect.objectContaining({ baseURL: resolveApiBaseUrl(import.meta.env) })
    );
    expect(api).toBe(axios.client);
  });
});
