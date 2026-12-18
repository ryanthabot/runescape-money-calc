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
  let axiosMock;
  jest.isolateModules(() => {
    axiosMock = require('axios').default;
    wiki = require('../src/services/wiki');
  });
  return { wiki, axiosMock };
}

describe('resolveTitles returns a pure Map', () => {
  test('no own string properties are bolted onto the Map instance', async () => {
    const { wiki, axiosMock } = setup();
    axiosMock.get.mockResolvedValue({
      data: { query: { pages: [{ pageid: 7, title: 'constructor' }] } }
    });
    const res = await wiki.resolveTitles(['constructor']);
    expect(res instanceof Map).toBe(true);
    expect(typeof res.size).toBe('number');
    expect(res.size).toBe(1);
    expect(Object.keys(res)).toEqual([]);
    expect(res.get('constructor')).toMatchObject({
      title: 'constructor',
      page_id: 7,
      missing: false
    });
  });
});