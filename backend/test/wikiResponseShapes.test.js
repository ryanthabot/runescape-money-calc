// Regression tests for the wiki response-shape guards (issue #266).
//
// fetchGuideIndex and resolveTitles must classify a 200 body strictly:
// - a well-shaped body resolves normally
// - a body missing its query/embeddedin (or pages) rejects as an
//   unreadable response (status 502), never as an empty list / no titles.
jest.mock('axios', () => {
  const get = jest.fn();
  return { __esModule: true, default: { get }, get };
});

function setup() {
  jest.clearAllMocks();
  let wiki;
  let axiosMock;
  jest.isolateModules(() => {
    axiosMock = require('axios').default;
    wiki = require('../src/services/wiki');
  });
  return { wiki, axiosMock };
}

describe('wiki response-shape classification', () => {
  test('fetchGuideIndex rejects a 200 body without query', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: {} });

    await expect(wiki.fetchGuideIndex()).rejects.toMatchObject({ status: 502 });
    await expect(wiki.fetchGuideIndex()).rejects.toThrow(/response shape/i);
  });

  test('fetchGuideIndex rejects a non-array embeddedin', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { query: { embeddedin: 'nope' } } });

    await expect(wiki.fetchGuideIndex()).rejects.toMatchObject({ status: 502 });
  });

  test('fetchGuideIndex accepts an empty embeddedin array', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { query: { embeddedin: [] } } });

    await expect(wiki.fetchGuideIndex()).resolves.toEqual([]);
  });

  test('resolveTitles rejects a 200 body without query', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: {} });

    await expect(wiki.resolveTitles(['A'])).rejects.toMatchObject({ status: 502 });
    await expect(wiki.resolveTitles(['A'])).rejects.toThrow(/response shape/i);
  });

  test('resolveTitles rejects a non-array pages', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { query: { pages: 'nope' } } });

    await expect(wiki.resolveTitles(['A'])).rejects.toMatchObject({ status: 502 });
  });

  test('resolveTitles accepts a well-shaped body', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { query: { pages: [{ pageid: 1, title: 'A' }] } } });

    const res = await wiki.resolveTitles(['A']);
    expect(res.get('A')).toMatchObject({ missing: false, title: 'A' });
  });
});