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

  test('returns an empty string when the page has no wikitext', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: {} });
    await expect(wiki.fetchRawPage('Empty')).resolves.toBe('');
  });
});
