import { describe, it, expect, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import useChunkedList from '../useChunkedList';

// The chunked-list machine's own contract, at the seam the pages use
// (HighAlch.js, ShopDeals.js, Trades.js, Search.js) and the next adopter
// will: one chunk at a time, appends at offset = items.length, a failed first
// chunk as the page's error while a failed later chunk is the list's own, the
// sentinel quiet until that chunk's Retry, a new query reading as loading from
// its first chunk, a re-read keeping the rows marked refreshing, and an answer
// to anything older than the current query dropped. The pages' suites pin the
// same contract through rendering; this one pins the machine itself.

const item = (id) => ({ id, name: `Item ${id}` });

// The hook with the options a page hands it. `fetchChunk` answers the
// response data the way the pages' api calls do.
function renderList({ key = 'q1', fetchChunk, onChunkLoad, onChunkError } = {}) {
  const fetch =
    fetchChunk ||
    vi.fn().mockResolvedValue({
      items: [],
      total: 0
    });
  const options = {
    key,
    fetchChunk: fetch,
    getErrorMessage: (err) => err.message,
    onChunkLoad,
    onChunkError
  };
  const view = renderHook((opts) => useChunkedList(opts), { initialProps: options });
  const rerenderKey = (nextKey) => view.rerender({ ...options, key: nextKey });
  return { ...view, fetch, rerenderKey };
}

describe('useChunkedList answers', () => {
  it('asks the first chunk at offset 0 and answers ready with its items', async () => {
    const { result, fetch } = renderList({
      fetchChunk: vi.fn().mockResolvedValue({ items: [item(1), item(2)], total: 5 })
    });
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenLastCalledWith(0);
    expect(result.current.list.status).toBe('ready');
    expect(result.current.list.items).toEqual([item(1), item(2)]);
    expect(result.current.list.total).toBe(5);
    expect(result.current.loadingMore).toBe(false);
    expect(result.current.chunkFailed).toBe(false);
  });

  it('loadMore appends the next chunk at offset = items.length and stops at total', async () => {
    const onChunkLoad = vi.fn();
    const { result, fetch } = renderList({
      fetchChunk: vi
        .fn()
        .mockResolvedValueOnce({ items: [item(1)], total: 2 })
        .mockResolvedValueOnce({ items: [item(2)], total: 2 }),
      onChunkLoad
    });
    await waitFor(() => expect(result.current.list.items).toEqual([item(1)]));

    act(() => result.current.loadMore());
    // The rows stay while the next chunk is out, and it reads as loading more.
    expect(result.current.list.items).toEqual([item(1)]);
    expect(result.current.loadingMore).toBe(true);
    await waitFor(() => expect(result.current.list.items).toEqual([item(1), item(2)]));
    expect(fetch).toHaveBeenLastCalledWith(1);
    // Appended, never replacing the first chunk; the append is not a fresh read.
    expect(onChunkLoad).toHaveBeenLastCalledWith({ items: [item(2)], total: 2 }, { fresh: false });

    // The whole list is on screen: further sentinel hits ask nothing.
    act(() => result.current.loadMore());
    act(() => result.current.loadMore());
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.loadingMore).toBe(false);
  });

  it('holds to one fetch while a chunk is out: a sentinel still in view never asks again', async () => {
    let release;
    const { result, fetch } = renderList({
      fetchChunk: vi
        .fn()
        .mockResolvedValueOnce({ items: [item(1)], total: 2 })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = resolve;
            })
        )
    });
    await waitFor(() => expect(result.current.list.items).toEqual([item(1)]));

    act(() => result.current.loadMore());
    act(() => result.current.loadMore());
    act(() => result.current.loadMore());
    expect(fetch).toHaveBeenCalledTimes(2);

    release({ items: [item(2)], total: 2 });
    await waitFor(() => expect(result.current.list.items).toEqual([item(1), item(2)]));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('useChunkedList failures', () => {
  it('a failed first chunk is the page error; retry asks from the first chunk again', async () => {
    const onChunkLoad = vi.fn();
    const onChunkError = vi.fn();
    const { result, fetch } = renderList({
      fetchChunk: vi
        .fn()
        .mockRejectedValueOnce(new Error('wiki did not answer'))
        .mockResolvedValueOnce({ items: [item(1)], total: 1 }),
      onChunkLoad,
      onChunkError
    });
    await waitFor(() => expect(result.current.list.status).toBe('error'));
    expect(result.current.list.message).toBe('wiki did not answer');
    expect(result.current.list.items).toEqual([]);
    expect(onChunkError).toHaveBeenCalledWith(expect.any(Error), { fresh: true });

    act(() => result.current.retry());
    // The retry reads as loading until its own answer lands.
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.list.status).toBe('ready'));
    expect(fetch).toHaveBeenLastCalledWith(0);
    expect(onChunkLoad).toHaveBeenLastCalledWith({ items: [item(1)], total: 1 }, { fresh: true });
  });

  it('a failed later chunk is the list\u2019s own failure: the rows stay and its Retry asks at its offset', async () => {
    const onChunkError = vi.fn();
    let release;
    const { result, fetch } = renderList({
      fetchChunk: vi
        .fn()
        .mockResolvedValueOnce({ items: [item(1), item(2)], total: 3 })
        // The sentinel's chunk fails like any other…
        .mockRejectedValueOnce(new Error('chunk 2 dropped'))
        // …and its Retry hangs until the test releases it.
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = resolve;
            })
        ),
      onChunkError
    });
    await waitFor(() => expect(result.current.list.items).toEqual([item(1), item(2)]));

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.chunkFailed).toBe(true));
    // Never the page's error: the rows and the count stay under it, and the
    // page's own side effects learn the chunk was not a fresh read.
    expect(result.current.list.status).toBe('ready');
    expect(result.current.list.items).toEqual([item(1), item(2)]);
    expect(result.current.list.total).toBe(3);
    expect(result.current.loadingMore).toBe(false);
    expect(onChunkError).toHaveBeenLastCalledWith(expect.any(Error), { fresh: false });

    // The sentinel is still in view and keeps reporting it: nothing is asked
    // again — not even a retry — until the Retry is clicked. No retry storm.
    act(() => result.current.loadMore());
    act(() => result.current.loadMore());
    expect(fetch).toHaveBeenCalledTimes(2);

    // Retry asks for the same chunk, never from the first: the rows stay and
    // the chunk reads as loading more.
    act(() => result.current.retryChunk());
    expect(result.current.chunkFailed).toBe(false);
    expect(result.current.loadingMore).toBe(true);
    expect(result.current.list.items).toEqual([item(1), item(2)]);
    release({ items: [item(3)], total: 3 });
    await waitFor(() => expect(result.current.list.items).toEqual([item(1), item(2), item(3)]));
    expect(fetch).toHaveBeenLastCalledWith(2);
    expect(result.current.chunkFailed).toBe(false);
  });
});

describe('useChunkedList re-reads', () => {
  it('refresh asks from the first chunk while the rows stay, marked refreshing, and the sentinel waits', async () => {
    let releaseRefresh;
    const { result, fetch } = renderList({
      fetchChunk: vi
        .fn()
        .mockResolvedValueOnce({ items: [item(1), item(2)], total: 3 })
        .mockResolvedValueOnce({ items: [item(3)], total: 3 })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              releaseRefresh = resolve;
            })
        )
    });
    await waitFor(() => expect(result.current.list.items).toEqual([item(1), item(2)]));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.list.items).toEqual([item(1), item(2), item(3)]));

    // After a change is saved: the same query, read again from its first
    // chunk, with the rows on screen kept and marked busy.
    act(() => result.current.refresh());
    expect(result.current.refreshing).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(result.current.list.items).toEqual([item(1), item(2), item(3)]);
    // The sentinel asks nothing while the re-read is on its way.
    act(() => result.current.loadMore());
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenLastCalledWith(0);

    await act(async () => {
      releaseRefresh({ items: [item(9)], total: 1 });
    });
    await waitFor(() => expect(result.current.list.items).toEqual([item(9)]));
    expect(result.current.refreshing).toBe(false);
  });
});

describe('useChunkedList data', () => {
  it("keeps the answer's data beside the rows, through a failed later chunk", async () => {
    const { result } = renderList({
      fetchChunk: vi
        .fn()
        .mockResolvedValueOnce({ items: [item(1)], total: 2, non_iso_count: 3 })
        .mockRejectedValueOnce(new Error('chunk 2 dropped'))
    });
    await waitFor(() => expect(result.current.list.status).toBe('ready'));
    expect(result.current.list.data).toEqual({ items: [item(1)], total: 2, non_iso_count: 3 });

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.chunkFailed).toBe(true));
    // The kept rows' own data outlives the failed chunk: it is the answer
    // they came from.
    expect(result.current.list.data).toEqual({ items: [item(1)], total: 2, non_iso_count: 3 });
  });

  it('a failed first chunk shows no data from the query before it', async () => {
    const { result, rerenderKey } = renderList({
      fetchChunk: vi
        .fn()
        .mockResolvedValueOnce({ items: [item(1)], total: 1, table: 'old' })
        .mockRejectedValueOnce(new Error('new query failed'))
    });
    await waitFor(() => expect(result.current.list.status).toBe('ready'));
    rerenderKey('q2');
    await waitFor(() => expect(result.current.list.status).toBe('error'));
    expect(result.current.list.data).toBeNull();
  });
});

describe('useChunkedList queries', () => {
  it('a new query reads as loading from its first chunk and never shows the old answer', async () => {
    let releaseNext;
    const { result, fetch, rerenderKey } = renderList({
      fetchChunk: vi
        .fn()
        .mockResolvedValueOnce({ items: [item(1)], total: 2 })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              releaseNext = resolve;
            })
        )
    });
    await waitFor(() => expect(result.current.list.items).toEqual([item(1)]));

    rerenderKey('q2');
    // No answer yet for the new query: it reads as loading, never as the old
    // query's rows.
    expect(result.current.loading).toBe(true);
    expect(result.current.list.items).toEqual([]);

    releaseNext({ items: [item(9)], total: 2 });
    await waitFor(() => expect(result.current.list.items).toEqual([item(9)]));
    // The new query started from its first chunk.
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(2, 0);
  });

  it('a key change from a later chunk restarts the new query at offset 0, fresh', async () => {
    const { result, fetch, rerenderKey } = renderList({
      fetchChunk: vi
        .fn()
        .mockResolvedValueOnce({ items: [item(1)], total: 3 })
        .mockResolvedValueOnce({ items: [item(2)], total: 3 })
        .mockResolvedValueOnce({ items: [item(8)], total: 3 })
    });
    await waitFor(() => expect(result.current.list.items).toEqual([item(1)]));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.list.items).toEqual([item(1), item(2)]));

    rerenderKey('q2');
    await waitFor(() => expect(result.current.list.items).toEqual([item(8)]));
    // From the first chunk, and a replacement — the old query's rows are gone.
    expect(fetch).toHaveBeenNthCalledWith(3, 0);
    expect(result.current.list.items).toEqual([item(8)]);
  });

  it('an answer to a query that has moved on is dropped: the newest request owns the list', async () => {
    let resolveOld;
    let resolveNew;
    const { result, rerenderKey } = renderList({
      fetchChunk: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveOld = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveNew = resolve;
            })
        )
    });
    // A second query starts while the first's chunk is still out.
    rerenderKey('q2');
    await waitFor(() => expect(result.current.loading).toBe(true));

    // The older request answers: it owns nothing — the list stays loading,
    // empty, until the newest one answers.
    await act(async () => {
      resolveOld({ items: [item(1)], total: 1 });
    });
    expect(result.current.list.items).toEqual([]);
    expect(result.current.loading).toBe(true);

    await act(async () => {
      resolveNew({ items: [item(2)], total: 1 });
    });
    await waitFor(() => expect(result.current.list.items).toEqual([item(2)]));
    expect(result.current.list.status).toBe('ready');
  });

  it('an older answer landing after the newest one is dropped too: the shown list keeps the newest answer', async () => {
    let resolveOld;
    let resolveNew;
    const { result, rerenderKey } = renderList({
      fetchChunk: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveOld = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveNew = resolve;
            })
        )
    });
    // A second query starts while the first's chunk is still out.
    rerenderKey('q2');
    await waitFor(() => expect(result.current.loading).toBe(true));

    // The newest request answers first: its rows are the list.
    await act(async () => {
      resolveNew({ items: [item(2)], total: 1 });
    });
    await waitFor(() => expect(result.current.list.items).toEqual([item(2)]));
    expect(result.current.list.status).toBe('ready');

    // The older request answers last. The derived `current` alone would mask a
    // raw write under the old key (it is never shown), so this order is what
    // pins the in-flight guard itself: the newest answer must still be shown.
    await act(async () => {
      resolveOld({ items: [item(1)], total: 1 });
    });
    expect(result.current.list.items).toEqual([item(2)]);
    expect(result.current.list.status).toBe('ready');
    expect(result.current.loading).toBe(false);
  });
});
