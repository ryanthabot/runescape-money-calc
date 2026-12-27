// The mock's catalogue index must describe the mapping a suite currently
// answers, not the fixture it started with (#712): a suite that stubs
// getItemMapping alone would otherwise resolve ids and nicknames against the
// fixture catalogue and quietly find the wrong item.
const weirdgloop = require('./weirdgloopMock');

const FIXTURE_WHIP = 4151;

function stubCatalogue(items) {
  weirdgloop.getItemMapping.mockResolvedValue(items);
}

describe('weirdgloopMock catalogue index', () => {
  afterEach(() => {
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
    weirdgloop.getItemIndexCached.mockClear();
    weirdgloop.getItemMappingCached.mockClear();
  });

  it('answers the fixture index while the mapping is the fixture', () => {
    const index = weirdgloop.getItemIndexCached();
    expect(index.byId.get(FIXTURE_WHIP)).toBe(weirdgloop.FIXTURE_INDEX.byId.get(FIXTURE_WHIP));
    expect(index.byId.size).toBe(weirdgloop.FIXTURE_INDEX.byId.size);
  });

  it('follows a stubbed mapping: its id and nickname resolve, the fixture items do not', () => {
    const catalogue = [
      { id: 9101, name: 'Stub blade', examine: null, members: false, icon: null, highalch: 1, lowalch: 0, limit: null, value: 10, price: 10, volume: null }
    ];
    stubCatalogue(catalogue);

    const index = weirdgloop.getItemIndexCached();
    expect(index.byId.get(9101)).toBe(catalogue[0]);
    // The nickname matcher reads the same byId entries: the stub's name is
    // there, the fixture's whip is not.
    expect([...index.byId.values()].map((item) => item.name)).toContain('Stub blade');
    expect(index.byId.has(FIXTURE_WHIP)).toBe(false);
  });

  it('reflects an override that is replaced again (no stale cache)', () => {
    const first = [{ id: 9201, name: 'First stub' }];
    const second = [{ id: 9202, name: 'Second stub' }];

    stubCatalogue(first);
    expect(weirdgloop.getItemIndexCached().byId.has(9201)).toBe(true);

    stubCatalogue(second);
    const index = weirdgloop.getItemIndexCached();
    expect(index.byId.has(9202)).toBe(true);
    expect(index.byId.has(9201)).toBe(false);
  });

  it('follows a once mapping after the route has awaited it', async () => {
    const catalogue = [{ id: 9301, name: 'Once stub' }];
    weirdgloop.getItemMapping.mockResolvedValueOnce(catalogue);

    await weirdgloop.getItemMapping();
    const index = weirdgloop.getItemIndexCached();
    expect(index.byId.get(9301)).toBe(catalogue[0]);
    expect(index.byId.has(FIXTURE_WHIP)).toBe(false);
  });

  it('keeps the cached read in step with the index for a stubbed mapping', () => {
    const catalogue = [
      { id: 9401, name: 'Cached blade', examine: null, members: false, icon: null, highalch: 1, lowalch: 0, limit: null, value: 10, price: 10, volume: null }
    ];
    stubCatalogue(catalogue);

    expect(weirdgloop.getItemMappingCached()).toBe(catalogue);
    expect(weirdgloop.getItemIndexCached().byId.get(9401)).toBe(catalogue[0]);
  });

  it('keeps the cached read in step with the index for a spyOn override', async () => {
    const catalogue = [{ id: 9501, name: 'Spy blade' }];
    const spy = jest.spyOn(weirdgloop, 'getItemMapping').mockResolvedValue(catalogue);
    await weirdgloop.getItemMapping();

    expect(weirdgloop.getItemMappingCached()).toBe(catalogue);
    expect(weirdgloop.getItemIndexCached().byId.get(9501)).toBe(catalogue[0]);
    expect(weirdgloop.getItemIndexCached().byId.has(FIXTURE_WHIP)).toBe(false);

    spy.mockRestore();
  });

  it('returns null from the cached read after mockReset', () => {
    weirdgloop.getItemMapping.mockReset();
    expect(weirdgloop.getItemMappingCached()).toBeNull();
    // The index read goes cold with it: null, like the real service before
    // its first fetch — never an empty index (#901).
    expect(weirdgloop.getItemIndexCached()).toBeNull();
  });

  it('answers null from the index read for a null catalogue, like the cached read (#913)', () => {
    // A suite stubbing a failed or empty mapping read queues null: both
    // reads must then answer 'no catalogue' — the index read must not turn
    // the null into an empty index the cached read does not agree with.
    weirdgloop.getItemMapping.mockResolvedValue(null);

    expect(weirdgloop.getItemMappingCached()).toBeNull();
    expect(weirdgloop.getItemIndexCached()).toBeNull();
  });
});
