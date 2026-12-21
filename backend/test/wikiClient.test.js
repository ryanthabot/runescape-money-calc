// Client-level tests for the wiki API client's raw page fetch (used for the
// GE bulk data modules). No live network: axios is mocked.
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

describe('fetchRawPage', () => {
  test('asks the API for the page wikitext and returns it', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: { wikitext: '{"1": 2}' } } });

    await expect(wiki.fetchRawPage('Module:GEPricesByIDs/data.json')).resolves.toBe('{"1": 2}');

    const [url, options] = axiosMock.get.mock.calls[0];
    expect(url).toBe('https://runescape.wiki/api.php');
    expect(options.params).toMatchObject({
      action: 'parse',
      page: 'Module:GEPricesByIDs/data.json',
      prop: 'wikitext',
      redirects: 1,
      format: 'json',
      formatversion: 2
    });
    expect(options.headers['User-Agent']).toMatch(/^RS3-MoneyCalc\/2\.0 /);
  });

  test('turns an API error into a 502', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { error: { code: 'missingtitle' } } });

    await expect(wiki.fetchRawPage('Nope')).rejects.toMatchObject({ status: 502 });
  });

  // A 200 whose body lacks the expected shape is unreadable, never empty
  // data: parse-to-'' here would reach fetchNumericModule's degrade-to-{}
  // and cache a price-stripped catalogue as a successful refresh for the
  // full hour (issues #491/#364).
  test('rejects a 200 body without a parse object', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: {} }); // an HTML error page, a truncated body
    await expect(wiki.fetchRawPage('Module:GEPricesByIDs/data.json')).rejects.toMatchObject({
      name: 'UnreadableGuideResponse',
      status: 502
    });
    await expect(wiki.fetchRawPage('Module:GEPricesByIDs/data.json')).rejects.toThrow(
      /Unexpected parse response shape \(wiki parse\): \{\}/
    );
  });

  test('rejects a non-object parse', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: null } });
    await expect(wiki.fetchRawPage('Module:GEPricesByIDs/data.json')).rejects.toMatchObject({
      status: 502
    });
  });

  test('rejects a wikitext present but not a string', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: { wikitext: 42 } } });
    await expect(wiki.fetchRawPage('Module:GEPricesByIDs/data.json')).rejects.toMatchObject({
      name: 'UnreadableGuideResponse',
      status: 502
    });
  });

  test('rejects a wikitext present but null', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: { wikitext: null } } });
    await expect(wiki.fetchRawPage('Module:GEPricesByIDs/data.json')).rejects.toMatchObject({
      status: 502
    });
  });

  // Issue #603 (re-entry of #584): a parse-shaped body with NO wikitext key is
  // the same unreadable-body signal the wrong-typed case is. The old fallthrough
  // resolved '' here, and '' reaches fetchNumericModule, which degrades it to {},
  // so fetchCatalog merged and cached a price-stripped catalogue as a successful
  // refresh for the full hour.
  test('rejects a parse object with no wikitext key', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: {} } });
    await expect(wiki.fetchRawPage('Module:GEPricesByIDs/data.json')).rejects.toMatchObject({
      name: 'UnreadableGuideResponse',
      status: 502
    });
    await expect(wiki.fetchRawPage('Module:GEPricesByIDs/data.json')).rejects.toThrow(
      /Unexpected parse response shape \(wiki parse\): /
    );
  });

  // The documented case the guard must keep: a genuine empty-string wikitext
  // PRESENT in the response still resolves '' (an absent key does not).
  test('resolves a genuine empty-string wikitext as an empty string', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { parse: { wikitext: '' } } });
    await expect(wiki.fetchRawPage('Empty')).resolves.toBe('');
  });
});
