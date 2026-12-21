// Regression tests for the fetchAllRows page/row cap (issue #841).
//
// The paginator ends on a short page because the Bucket API has no total
// count. An upstream that keeps answering FULL pages (never advancing the
// offset, or a bucket that grows under the read) would otherwise loop forever
// and grow `all` without bound: the read must stop at the cap with an error
// that names the cap and the bucket.
jest.mock('axios', () => {
  const get = jest.fn();
  const create = jest.fn(() => ({ get }));
  return { __esModule: true, default: { get, create }, get, create };
});

const axiosMock = require('axios').default;

// Fresh module (and so a fresh politeness budget) per test: no cross-test
// scheduling state.
function loadWikiBucket() {
  let wikiBucket;
  jest.isolateModules(() => {
    wikiBucket = require('../src/services/wikiBucket');
  });
  return wikiBucket;
}

describe('wikiBucket pagination cap', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    axiosMock.get.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // Drive the fetch to settlement on the fake clock (the shared limiter spaces
  // every page start by 200 ms in real timers), then return the original
  // promise for the rejects assertion.
  async function settled(promise) {
    let done = false;
    promise.then(
      () => { done = true; },
      () => { done = true; }
    );
    for (let i = 0; i < 400 && !done; i += 1) {
      await jest.advanceTimersByTimeAsync(1000);
    }
    if (!done) throw new Error('fetch never settled under the fake clock');
    return promise;
  }

  test('a normal multi-page read still returns every row', async () => {
    const wikiBucket = loadWikiBucket();
    const pages = [
      [{ page_name: 'a' }, { page_name: 'b' }],
      [{ page_name: 'c' }]
    ];
    let page = 0;
    axiosMock.get.mockImplementation(async () => ({ data: { bucket: pages[page++] || [] } }));

    await expect(
      settled(wikiBucket.fetchAllRows('recipe', ['page_name'], { limit: 2 }))
    ).resolves.toEqual([{ page_name: 'a' }, { page_name: 'b' }, { page_name: 'c' }]);
    expect(axiosMock.get).toHaveBeenCalledTimes(2);
  });

  test('an upstream that never returns a short page is stopped by the row cap', async () => {
    const wikiBucket = loadWikiBucket();
    const fullPage = Array.from({ length: 500 }, (_, i) => ({ page_name: `row ${i}` }));
    axiosMock.get.mockResolvedValue({ data: { bucket: fullPage } });

    const read = settled(wikiBucket.fetchAllRows('endless_bucket', ['page_name']));

    await expect(read).rejects.toThrow("Bucket 'endless_bucket'");
    await expect(read).rejects.toThrow(/100000-row fetch cap/);
  });
});
