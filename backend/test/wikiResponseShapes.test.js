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

describe('fetchGuidePage response-shape classification', () => {
  test('rejects a 200 body without parse', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: {} });

    await expect(wiki.fetchGuidePage('Money making guide/X')).rejects.toMatchObject({ status: 502 });
    await expect(wiki.fetchGuidePage('Money making guide/X')).rejects.toThrow(/response shape/i);
  });

  test('rejects a non-object parse', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: null } });

    await expect(wiki.fetchGuidePage('Money making guide/X')).rejects.toMatchObject({ status: 502 });
  });

  // A field present but wrong-shaped is an unreadable body, not a table-less
  // legacy page: reading it as '' used to resolve a legacy-shaped page and
  // count the page as cleanly synced (issue #491).
  test('rejects a wikitext present but not a string', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: { wikitext: 42, text: '<html></html>' } } });

    await expect(wiki.fetchGuidePage('Money making guide/X')).rejects.toMatchObject({
      name: 'UnreadableGuideResponse',
      status: 502
    });
    await expect(wiki.fetchGuidePage('Money making guide/X')).rejects.toThrow(
      /Unexpected parse response shape \(wiki parse\): /
    );
  });

  test('rejects a text present but not a string', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({
      data: { parse: { wikitext: '{{Mmgtable|Activity=Foo}}', text: null } }
    });

    await expect(wiki.fetchGuidePage('Money making guide/X')).rejects.toMatchObject({
      name: 'UnreadableGuideResponse',
      status: 502
    });
  });

  // An absent key is the same unreadable-body signal as a wrong-shaped one:
  // the wiki never really sent that field, so the page must not resolve as a
  // table-less legacy page (issue #645).
  test('rejects an absent wikitext key', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: { text: '<html></html>' } } });

    await expect(wiki.fetchGuidePage('Money making guide/X')).rejects.toMatchObject({
      name: 'UnreadableGuideResponse',
      status: 502
    });
    await expect(wiki.fetchGuidePage('Money making guide/X')).rejects.toThrow(
      /Unexpected parse response shape \(wiki parse\): /
    );
  });

  test('rejects an absent text key', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: { wikitext: '{{Mmgtable|Activity=Foo}}' } } });

    await expect(wiki.fetchGuidePage('Money making guide/X')).rejects.toMatchObject({
      name: 'UnreadableGuideResponse',
      status: 502
    });
  });

  test('accepts a genuine empty wikitext and text', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: { wikitext: '', text: '' } } });
    const page = await wiki.fetchGuidePage('Money making guide/Agility');
    expect(page.name).toBe('Agility'); // falls back to the page subpage title
    expect(page.rawWikitext).toBe('');
    expect(page.profitPerHourStated).toBeNull();
  });

  test('accepts a table-less legacy page', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({
      data: { parse: { wikitext: 'some legacy wikitext', text: '' } }
    });
    const page = await wiki.fetchGuidePage('Money making guide/Agility');
    expect(page.name).toBe('Agility');
    expect(page.profitPerHourStated).toBeNull();
    expect(page.rawWikitext).toBe('some legacy wikitext');
  });

  test('accepts a full mmg page', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({
      data: {
        parse: {
          wikitext: '{{Mmgtable|Activity=Foo}}',
          text: '<th>Profit</th><td>123</td>',
          pageid: 4321,
          revid: 8765
        }
      }
    });
    const page = await wiki.fetchGuidePage('Money making guide/Foo');
    expect(page.name).toBe('Foo');
    expect(page.rawWikitext).toBe('{{Mmgtable|Activity=Foo}}');
    // The stable page id travels beside the revision, for the review ledger.
    expect(page.pageId).toBe(4321);
    expect(page.revisionId).toBe(8765);
  });

  test('a parse without a page id or revision resolves both null', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: { wikitext: '', text: '' } } });
    const page = await wiki.fetchGuidePage('Money making guide/Agility');
    expect(page.pageId).toBeNull();
    expect(page.revisionId).toBeNull();
  });
});