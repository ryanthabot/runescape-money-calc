// Regression tests for the Bucket response-shape guard (issue #224).
//
// `fetchPage` must classify a 200 body strictly:
// - {error}      -> reject with the Bucket query error (as always)
// - {bucket: []} -> resolve [] (a genuine empty page: valid end-of-data)
// - {bucket: [...]} -> resolve the rows
// - anything else -> reject as an UNREADABLE response, never as an empty
//   page. Reading a malformed-but-200 body as [] makes fetchAllRows report
//   end-of-data, and wikiHarvest's replace sweep then deletes every stored
//   wiki-sourced method.
//
// The harvest-level consequences (rows survive, status 'error') live in
// methodsHarvestBadResponse.test.js.
jest.mock('axios', () => {
  const get = jest.fn();
  const create = jest.fn(() => ({ get }));
  return { __esModule: true, default: { get, create }, get, create };
});

const axiosMock = require('axios').default;

// Fresh module (and so a fresh politeness budget) per test: no cross-test
// scheduling state, exactly one request per single-page answer.
function loadWikiBucket() {
  let wikiBucket;
  jest.isolateModules(() => {
    wikiBucket = require('../src/services/wikiBucket');
  });
  return wikiBucket;
}

describe('wikiBucket response-shape classification', () => {
  let wikiBucket;

  beforeEach(() => {
    jest.useFakeTimers();
    wikiBucket = loadWikiBucket();
    axiosMock.get.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // Drive the fetch to settlement on the fake clock (retries, if any, wait
  // in real setTimeouts), then return the original promise for rejects /
  // resolves assertions.
  async function settled(promise) {
    let done = false;
    promise.then(
      () => { done = true; },
      () => { done = true; }
    );
    for (let i = 0; i < 200 && !done; i += 1) {
      await jest.advanceTimersByTimeAsync(1000);
    }
    if (!done) throw new Error('fetch never settled under the fake clock');
    return promise;
  }

  test('an array bucket resolves its rows', async () => {
    const rows = [{ page_name: 'Steel bar' }, { page_name: 'Air rune' }];
    axiosMock.get.mockResolvedValue({ data: { bucket: rows } });

    await expect(settled(wikiBucket.fetchAllRows('recipe', ['page_name']))).resolves.toEqual(rows);
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
  });

  test('an empty bucket is a valid empty page answered by one request', async () => {
    axiosMock.get.mockResolvedValue({ data: { bucket: [] } });

    await expect(settled(wikiBucket.fetchAllRows('recipe', ['page_name']))).resolves.toEqual([]);
    // One page, no retries, no further pagination: end-of-data as before.
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
  });

  test('an error body rejects with the Bucket query error', async () => {
    axiosMock.get.mockResolvedValue({ data: { error: { code: 'badquery', info: 'boom' } } });

    // Throws exactly as before the guard: a readable error answer rides the
    // same retry loop as transport faults and still rejects in the end.
    await expect(settled(wikiBucket.fetchAllRows('recipe', ['page_name']))).rejects.toThrow(
      'Bucket query error'
    );
  });

  test.each([
    ['an empty object', {}],
    ['JSON without a bucket key (a proxy answering JSON)', { ok: true, rows: 3 }],
    ['a non-array bucket value', { bucket: 'nope' }],
    ['an HTML body', '<!DOCTYPE html><html><body>challenge</body></html>'],
    ['a null body', null],
    ['no body at all', undefined]
  ])('%s rejects as an unexpected Bucket response shape', async (_name, data) => {
    axiosMock.get.mockResolvedValue({ data });

    await expect(settled(wikiBucket.fetchAllRows('recipe', ['page_name']))).rejects.toThrow(
      /unexpected Bucket response shape/i
    );
    // Unreadable is unreadable on every retry too: exactly one attempt.
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
  });

  test('an unexpected shape propagates out of fetchAllRows (the harvest catch path sees it)', async () => {
    axiosMock.get.mockResolvedValue({ data: {} });

    await expect(settled(wikiBucket.fetchAllRows('money_making_guide', ['page_name']))).rejects.toThrow(
      /money_making_guide/
    );
  });
});
