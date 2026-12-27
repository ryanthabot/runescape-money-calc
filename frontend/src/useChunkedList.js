import { useCallback, useEffect, useRef, useState } from 'react';

// The chunked-list state machine behind the pages that append the next chunk
// as the shared table's sentinel comes into view (High Alch, Shop Deals,
// Trades, the market home's price tables, the Screener). One hook, so the next
// fix is written once and cannot drift between copies: it owns the query (the
// key, the revision of a re-read, the offset of the chunk being fetched — 0
// means a fresh query — and the attempt, bumped by every Retry), the list
// state, the freshness guard over in-flight answers, and everything derived
// from the answer shown. The hook never reorders rows: a chunk is appended to
// the list in the order the server sent it. The page keeps its own filters,
// its own sort (the shared table's sort stack over the loaded rows, or a
// server-side order baked into the query key), its own strip state and its
// own rendering: it hands the hook the query key it derives from its filters,
// a `fetchChunk` that asks the server for one chunk at a given offset, how to
// word a failure, and any side effects of its own answers.
//
// The machine's contract (DOCUMENTATION.md Part A, direction.md sections 6.14
// to 6.18):
// - only a failed first chunk is the page's error; a failed later chunk is the
//   list's own — the rows, the count and the loaded count stay, the failure
//   sits under the rows, and the sentinel stays quiet until that chunk's Retry.
// - `refresh()` after a change is saved reads the same query again from its
//   first chunk while the rows on screen stay, marked `refreshing`, and the
//   sentinel waits for the new answer: the rows belong to the query, the
//   revision only says they may be one save old.
// - the answer's own `data` is kept beside the rows, so a page's extra figures
//   (the trade log's unreadable-date count, a price table's name and price
//   meta, the Screener's history coverage) live exactly as long as the answer
//   they came from.

// What a failed later chunk says: the rows on screen are all that loaded, and
// the cause follows as the detail.
export const CHUNK_FAILED_MESSAGE = 'The rest of this list did not load.';

// A list answer belongs to one query, one revision and one attempt: an answer
// to anything older is kept but never shown, so a new query, or a retry from
// the first chunk, reads as loading until its own answer lands. `failed` is
// the offset of a chunk whose request failed: the rows before it stay, and the
// sentinel waits for that chunk's own Retry. `data` is the answer the rows came
// from, as the page's `fetchChunk` returned it.
const NO_LIST = Object.freeze({
  key: null,
  revision: 0,
  attempt: null,
  status: 'idle',
  items: [],
  total: 0,
  loaded: 0,
  failed: null,
  message: null,
  data: null
});

export default function useChunkedList({
  key,
  fetchChunk,
  getErrorMessage,
  onChunkLoad,
  onChunkError
}) {
  // The key, the revision, the offset and the attempt move together — every
  // filter change is a new query, and a new query starts from the first
  // chunk — so they live in one state and a key change resets the offset
  // during render instead of from an effect, the adjustment ItemIcon makes
  // when its src moves on. No effect ever runs with a new key and the old
  // query's offset.
  const [query, setQuery] = useState(() => ({ key, revision: 0, offset: 0, attempt: 0 }));
  if (query.key !== key) {
    setQuery({ key, revision: query.revision, offset: 0, attempt: query.attempt });
  }
  const [list, setList] = useState(NO_LIST);
  const fetchRef = useRef(0);

  useEffect(() => {
    const fresh = query.offset === 0;
    const requestId = fetchRef.current + 1;
    fetchRef.current = requestId;

    fetchChunk(query.offset)
      .then((data) => {
        if (requestId !== fetchRef.current) return; // a newer request owns the list
        const chunk = (data && data.items) || [];
        setList((previous) => ({
          key,
          revision: query.revision,
          attempt: query.attempt,
          status: 'ready',
          items: fresh ? chunk : [...(previous.key === key ? previous.items : []), ...chunk],
          total: (data && data.total) || 0,
          loaded: query.offset,
          failed: null,
          message: null,
          data: data || null
        }));
        if (onChunkLoad) onChunkLoad(data, { fresh });
      })
      .catch((err) => {
        if (requestId !== fetchRef.current) return;
        const message = getErrorMessage(err);
        setList((previous) =>
          // Only a failed first chunk is the page's error. A failed later
          // chunk is the list's own: the rows, the count and the loaded count
          // stay, and the failure is marked against that chunk for its Retry.
          fresh || previous.key !== key || previous.status !== 'ready'
            ? { ...NO_LIST, key, revision: query.revision, attempt: query.attempt, status: 'error', message }
            : { ...previous, attempt: query.attempt, failed: query.offset, message }
        );
        if (onChunkError) onChunkError(err, { fresh });
      });
    return () => {
      // A request still out when its effect is left belongs to no one.
      fetchRef.current += 1;
    };
  }, [key, query.revision, query.attempt, query.offset, fetchChunk, getErrorMessage, onChunkLoad, onChunkError]);

  // The answer shown is the one to the latest request. Everything about the
  // list's state follows from that: no answer yet is loading, an answer whose
  // chunk is still out is loading more. A failed chunk's Retry keeps the
  // offset, and the rows on screen are already the query's own, so they stay
  // under it; only a retry from the first chunk reads as loading again. A
  // re-read after a change keeps the same query's rows, marked busy, until
  // the answer to the new revision lands.
  const matches = list.key === key;
  const refreshing =
    matches && query.offset === 0 && list.status === 'ready' && list.revision !== query.revision;
  const current =
    matches &&
    (list.attempt === query.attempt || query.offset > 0) &&
    (list.revision === query.revision || refreshing)
      ? list
      : NO_LIST;
  const loading = current.status === 'idle';
  // A later chunk is out: being answered, or failed and waiting for its Retry.
  const chunkOut = current.status === 'ready' && query.offset > current.loaded;
  // The failure belongs to the attempt that met it: once Retry moves the
  // attempt on, the same chunk reads as loading again.
  const chunkFailed = chunkOut && current.failed === query.offset && current.attempt === query.attempt;
  const loadingMore = chunkOut && !chunkFailed;

  // Retry from the first chunk: the query is asked again from the top and
  // reads as loading until its own answer lands. Shop Deals asks the same
  // way when a harvest ends and the deals must be read again. The three
  // callbacks below are stable (they move the state they have), so a page's
  // own effect may take one as a dependency without churn.
  const retry = useCallback(() => setQuery((q) => ({ ...q, offset: 0, attempt: q.attempt + 1 })), []);
  // The failed chunk's Retry asks for it again where it is: the offset stays
  // and the attempt moves, so the rows stay and the chunk reads as loading.
  const retryChunk = useCallback(() => setQuery((q) => ({ ...q, attempt: q.attempt + 1 })), []);
  // A re-read of the same query after a change was saved: the first chunk again,
  // under a new revision, so the rows on screen stay until it answers.
  const refresh = useCallback(() => setQuery((q) => ({ ...q, offset: 0, revision: q.revision + 1 })), []);
  // The sentinel's way on: the next chunk at offset = items.length. It waits
  // while a chunk is out, has failed, or the query is being re-read — the
  // failed chunk's own Retry, or the re-read's answer, is the way on — so a
  // sentinel still in view never asks again.
  const loadMore = () => {
    if (current.status === 'ready' && !refreshing && !chunkOut && current.items.length < current.total) {
      setQuery((q) => ({ ...q, offset: current.items.length }));
    }
  };

  return {
    list: current,
    loading,
    loadingMore,
    chunkFailed,
    refreshing,
    retry,
    retryChunk,
    refresh,
    loadMore
  };
}
