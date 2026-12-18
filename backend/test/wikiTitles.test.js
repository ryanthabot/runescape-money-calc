const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('axios', () => {
  const get = jest.fn();
  return { __esModule: true, default: { get }, get };
});
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

function setup() {
  jest.clearAllMocks();
  let wiki;
  let wikiTitles;
  let axiosMock;
  jest.isolateModules(() => {
    axiosMock = require('axios').default;
    wiki = require('../src/services/wiki');
    wikiTitles = require('../src/services/wikiTitles');
  });
  return { wiki, wikiTitles, axiosMock };
}

describe('wikiTitles', () => {
  test('resolveTitles: 120 titles -> 3 requests of at most 50 with action=query&redirects=1', async () => {
    const { wikiTitles, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({ data: { query: { pages: [] } } });

    const titles = Array.from({ length: 120 }, (_, i) => `T${i}`);
    await wikiTitles.resolveTitles(titles);

    expect(axiosMock.get).toHaveBeenCalledTimes(3);
    const sizes = axiosMock.get.mock.calls.map((c) => String(c[1].params.titles).split('|').length);
    expect(sizes).toEqual([50, 50, 20]);
    for (const call of axiosMock.get.mock.calls) {
      expect(call[1].params).toMatchObject({ action: 'query', redirects: 1 });
    }
  });

  test('resolveTitles: redirect chain A->B->C yields C title/page_id/url', async () => {
    const { wikiTitles, axiosMock, wiki } = setup();
    axiosMock.get.mockResolvedValue({
      data: {
        query: {
          normalized: [{ from: 'A', to: 'A' }],
          redirects: [{ from: 'A', to: 'B' }, { from: 'B', to: 'C' }],
          pages: [{ pageid: 3, title: 'C' }]
        }
      }
    });

    const res = await wikiTitles.resolveTitles(['A']);
    expect(res.get('A')).toEqual({
      title: 'C',
      page_id: 3,
      pageId: 3,
      missing: false,
      url: wiki.pageUrl('C')
    });
  });

  test('resolveTitles: missing page is cached with missing=1 and not re-fetched', async () => {
    const { wikiTitles, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({
      data: { query: { pages: [{ title: 'Nope', missing: true }] } }
    });

    const res = await wikiTitles.resolveTitles(['Nope']);
    expect(res.get('Nope')).toMatchObject({ missing: true, title: null, page_id: null });

    wikiTitles.cacheResult('Nope', res.get('Nope'));
    const cached = wikiTitles.getCached('Nope');
    expect(cached).toBeTruthy();
    expect(cached.missing).toBe(1);

    axiosMock.get.mockClear();
    await wikiTitles.resolvePendingTitles();
    expect(axiosMock.get).not.toHaveBeenCalled();
  });

  test('attachWiki: zero network calls on a cold cache', async () => {
    const { wikiTitles, wiki } = setup();
    const spy = jest.spyOn(wiki, 'apiRequest');

    const out = wikiTitles.attachWiki([{ type: 'skill', label: 'Fishing 68' }], new Map());
    expect(out[0].wiki).toBeNull();
    expect(spy).not.toHaveBeenCalled();

    spy.mockRestore();
  });

  test('attachWiki: positive {title,page_id,url} from a seeded cache row', async () => {
    const { wikiTitles, wiki } = setup();
    const { run } = require('../src/models/database');
    run(
      'INSERT INTO wiki_titles (input_title, title, page_id, missing, checked_at) VALUES (?, ?, ?, ?, ?)',
      ['Fishing', 'Fishing (skill)', 42, 0, new Date().toISOString()]
    );

    const out = wikiTitles.attachWiki([{ type: 'skill', label: 'Fishing 68' }], new Map());
    expect(out[0].wiki).toEqual({
      title: 'Fishing (skill)',
      page_id: 42,
      url: wiki.pageUrl('Fishing (skill)')
    });
  });

  test('resolvePendingTitles: resolves method+guide requirements in one batched call, then skips', async () => {
    const { wikiTitles, axiosMock } = setup();
    const { run } = require('../src/models/database');

    run(
      "INSERT INTO methods (name, requirements, source) VALUES (?, ?, 'custom')",
      ['m', JSON.stringify([{ type: 'skill', label: 'Agility 1' }])]
    );
    run(
      "INSERT INTO guides (name, requirements, origin) VALUES (?, ?, 'wiki')",
      ['g', JSON.stringify([{ type: 'skill', label: 'Cooking 1' }])]
    );

    axiosMock.get.mockResolvedValue({
      data: {
        query: {
          pages: [
            { pageid: 10, title: 'Fishing' },
            { pageid: 20, title: 'Cooking' }
          ]
        }
      }
    });

    await wikiTitles.resolvePendingTitles();
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
    const titles = String(axiosMock.get.mock.calls[0][1].params.titles).split('|');
    expect(titles).toEqual(expect.arrayContaining(['Agility', 'Cooking']));

    expect(wikiTitles.getCached('Agility')).toBeTruthy();
    expect(wikiTitles.getCached('Cooking')).toBeTruthy();

    axiosMock.get.mockClear();
    await wikiTitles.resolvePendingTitles();
    expect(axiosMock.get).not.toHaveBeenCalled();
  });
});