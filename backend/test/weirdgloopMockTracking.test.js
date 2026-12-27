// The tracked wrapper around getItemMapping (makeTrackedMock) must describe
// the mock a suite actually serves, at the moment a suite looks (#901):
// - a wrapper held across mockReset/mockRestore must act on and read the
//   live mock, not the state object Jest deletes under it;
// - the two once-value queueing APIs must present the same cached state
//   before the call and the consumed one after it, whichever flavour the
//   suite used;
// - while cold after mockReset or a rejected value the index read must
//   answer null, like the real service's getItemIndexCached before its
//   first fetch;
// - every configuring method must return the wrapper itself (Jest's own
//   chain shape), so a chained second call acts through the wrapper and
//   keeps the tracked catalogue in step instead of escaping to the inner
//   mock (#913);
// - a permanent rejection clears the tracked catalogue, but a once rejection
//   leaves it: the calls after it still answer the last catalogue (#1055).
const weirdgloop = require('./weirdgloopMock');

describe('weirdgloopMock tracked wrapper (#901)', () => {
  afterEach(() => {
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemMapping.mockResolvedValue(weirdgloop.FIXTURE_ITEMS);
    weirdgloop.getItemMappingCached.mockClear();
    weirdgloop.getItemIndexCached.mockClear();
  });

  it('a wrapper held across mockReset acts on and reads the live mock afterwards', async () => {
    const held = weirdgloop.getItemMapping;
    weirdgloop.getItemMapping();

    expect(held.mock.calls).toHaveLength(1);

    weirdgloop.getItemMapping.mockReset();
    // The live mock answers no calls any more; the wrapper captured before
    // the reset must say the same thing.
    expect(weirdgloop.getItemMapping.mock.calls).toHaveLength(0);
    expect(held.mock.calls).toHaveLength(0);

    // And it still configures the live mock: a once-value queued through the
    // held wrapper is served by the module and both see the call.
    const catalogue = [{ id: 9701, name: 'After reset' }];
    held.mockResolvedValueOnce(catalogue);
    await expect(weirdgloop.getItemMapping()).resolves.toBe(catalogue);
    expect(held.mock.calls).toHaveLength(1);
    expect(weirdgloop.getItemMapping.mock.calls).toHaveLength(1);
  });

  it('a wrapper held across mockRestore reads the live mock state afterwards', () => {
    const held = weirdgloop.getItemMapping;
    weirdgloop.getItemMapping();

    held.mockRestore();
    expect(held.mock.calls).toHaveLength(0);
    // mockRestore is jest's mockReset: the tracked catalogue goes with it,
    // so both cold reads answer null like the real service.
    expect(weirdgloop.getItemMappingCached()).toBeNull();
    expect(weirdgloop.getItemIndexCached()).toBeNull();
  });

  it('queues a once-value with the same cached state before and after the call, whichever API a suite uses', async () => {
    weirdgloop.getItemMapping.mockReset();

    const syncCatalogue = [{ id: 9601, name: 'Sync once' }];
    weirdgloop.getItemMapping.mockReturnValueOnce(syncCatalogue);
    expect(weirdgloop.getItemMappingCached()).toBe(syncCatalogue);
    expect(weirdgloop.getItemIndexCached().byId.get(9601)).toBe(syncCatalogue[0]);
    await weirdgloop.getItemMapping();
    expect(weirdgloop.getItemMappingCached()).toBe(syncCatalogue);
    expect(weirdgloop.getItemIndexCached().byId.get(9601)).toBe(syncCatalogue[0]);

    weirdgloop.getItemMapping.mockReset();

    const asyncCatalogue = [{ id: 9602, name: 'Async once' }];
    weirdgloop.getItemMapping.mockResolvedValueOnce(asyncCatalogue);
    expect(weirdgloop.getItemMappingCached()).toBe(asyncCatalogue);
    expect(weirdgloop.getItemIndexCached().byId.get(9602)).toBe(asyncCatalogue[0]);
    await weirdgloop.getItemMapping();
    expect(weirdgloop.getItemMappingCached()).toBe(asyncCatalogue);
    expect(weirdgloop.getItemIndexCached().byId.get(9602)).toBe(asyncCatalogue[0]);
  });

  it('answers null from the index read while cold after mockReset or a rejected value, like the real service', () => {
    weirdgloop.getItemMapping.mockReset();

    expect(weirdgloop.getItemMappingCached()).toBeNull();
    expect(weirdgloop.getItemIndexCached()).toBeNull();

    weirdgloop.getItemMapping.mockRejectedValue(new Error('catalogue down'));
    expect(weirdgloop.getItemMappingCached()).toBeNull();
    expect(weirdgloop.getItemIndexCached()).toBeNull();
  });

  it('every configuring method returns the wrapper, so a chained second call keeps tracking (#913)', () => {
    const w = weirdgloop.getItemMapping;
    const catalogue = [{ id: 9702, name: 'Chain pin' }];
    const configuring = [
      ['mockClear'],
      ['mockReset'],
      ['mockRestore'],
      ['mockImplementation', () => catalogue],
      ['mockImplementationOnce', () => catalogue],
      ['mockResolvedValue', catalogue],
      ['mockResolvedValueOnce', catalogue],
      ['mockReturnValue', catalogue],
      ['mockReturnValueOnce', catalogue],
      ['mockRejectedValue', new Error('chain pin')],
      ['mockRejectedValueOnce', new Error('chain pin')],
      ['mockName', 'chain pin']
    ];

    for (const [name, arg] of configuring) {
      expect(w[name](arg)).toBe(w);
    }
  });

  it('a chained reset acts through the wrapper: the tracked catalogue goes with it (#913)', () => {
    const catalogue = [{ id: 9801, name: 'Chained reset' }];

    weirdgloop.getItemMapping.mockResolvedValue(catalogue).mockReset();

    // The reset must clear the tracked catalogue too: a reset mock answers
    // nothing, so neither read may keep describing the queued catalogue.
    expect(weirdgloop.getItemMappingCached()).toBeNull();
    expect(weirdgloop.getItemIndexCached()).toBeNull();
    // And it reached the live mock itself, not just the tracked catalogue:
    // no implementation is left and a call answers nothing.
    expect(weirdgloop.getItemMapping.getMockImplementation()).toBeUndefined();
    expect(weirdgloop.getItemMapping()).toBeUndefined();
  });

  it('a chained rejection acts through the wrapper: the tracked catalogue goes with it (#913)', async () => {
    const catalogue = [{ id: 9802, name: 'Chained reject' }];

    weirdgloop.getItemMapping.mockResolvedValue(catalogue).mockRejectedValue(new Error('catalogue down'));

    // The next call rejects, so the tracked catalogue must not keep saying
    // the queued catalogue is what the cached and index reads answer.
    expect(weirdgloop.getItemMappingCached()).toBeNull();
    expect(weirdgloop.getItemIndexCached()).toBeNull();
    // And the rejection reached the live mock itself: the next call rejects.
    await expect(weirdgloop.getItemMapping()).rejects.toThrow('catalogue down');
  });

  it('a once rejection keeps the last catalogue, because the calls after it still answer it (#1055)', async () => {
    // Cold: there is no catalogue to keep, so both reads stay null.
    weirdgloop.getItemMapping.mockReset();
    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('once down'));
    expect(weirdgloop.getItemMappingCached()).toBeNull();
    expect(weirdgloop.getItemIndexCached()).toBeNull();
    await expect(weirdgloop.getItemMapping()).rejects.toThrow('once down');

    // Warm: the once rejection is temporary, so both reads keep describing
    // the implementation the following calls fall back to - before the
    // rejected call, after it, and once a later call answers again.
    const catalogue = [{ id: 9901, name: 'Once reject' }];
    weirdgloop.getItemMapping.mockResolvedValue(catalogue);
    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('once down'));
    expect(weirdgloop.getItemMappingCached()).toBe(catalogue);
    expect(weirdgloop.getItemIndexCached().byId.get(9901)).toBe(catalogue[0]);
    await expect(weirdgloop.getItemMapping()).rejects.toThrow('once down');
    expect(weirdgloop.getItemMappingCached()).toBe(catalogue);
    expect(weirdgloop.getItemIndexCached().byId.get(9901)).toBe(catalogue[0]);
    await expect(weirdgloop.getItemMapping()).resolves.toBe(catalogue);
  });
});
