import { useCallback, useEffect, useState } from 'react';
import { getPrices, getApiErrorMessage } from './api';

// GET /api/prices accepts at most 100 ids a request.
const PRICE_CHUNK = 100;

// An answer belongs to the ids it answers and to one attempt: kept but never
// shown once a newer request exists, so a retry or a new list reads as
// loading until its own answer lands.
const NO_ANSWER = Object.freeze({ key: null, attempt: null, status: 'idle', prices: {}, error: null });

/**
 * The guide prices of a list of stored rows (Saved, Frequent): the catalogue
 * answers every id once, in requests of at most 100 ids, all sent at once.
 *
 * The request is keyed by the ids themselves, so a page's filters (which only
 * hide rows) never ask again, and nothing polls: the list is asked once per
 * visit, and again only when the ids change or the page retries.
 *
 * `{ prices, loading, error, retry }`: `prices` is the route's own map
 * (`{ [itemId]: { price, source, timestamp, … } }`, empty while loading or
 * after a failure); only the entries are kept, so the answer's top-level
 * `fetchedAt` (the guide-price catalogue's last fetch) passes by — the
 * endpoint's age reading lives in `priceAge.js`. `loading` is true from the
 * moment ids exist until their answer lands; `error` is the message of a
 * failed answer; `retry` asks again.
 */
export function useCataloguePrices(ids) {
  const key = ids.join(',');
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState(NO_ANSWER);

  useEffect(() => {
    if (key === '') return undefined;
    let cancelled = false;
    // Read the ids from the key, so this effect depends on what they are and
    // never on the array they arrived in.
    const list = key.split(',');
    const chunks = [];
    for (let index = 0; index < list.length; index += PRICE_CHUNK) {
      chunks.push(list.slice(index, index + PRICE_CHUNK));
    }
    Promise.all(chunks.map((chunk) => getPrices(chunk))).then(
      (responses) => {
        if (cancelled) return; // a newer request owns the list
        const loaded = {};
        for (const response of responses) {
          // The backend answers { fetchedAt, prices: { [itemId]: { price,
          // source, timestamp, … } } } (backend/src/routes/prices.js); only
          // the entries are kept here.
          Object.assign(loaded, (response.data && response.data.prices) || {});
        }
        setAnswer({ key, attempt, status: 'ready', prices: loaded, error: null });
      },
      (err) => {
        if (cancelled) return;
        console.error('Price fetch error:', err);
        setAnswer({
          key,
          attempt,
          status: 'error',
          prices: {},
          error: getApiErrorMessage(err, 'Could not load prices')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [key, attempt]);

  // The answer on screen is the one to the latest request; everything about
  // the state follows from that, so nothing is set to describe it.
  const current = answer.key === key && answer.attempt === attempt ? answer : NO_ANSWER;
  const loading = key !== '' && current.status === 'idle';

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return { prices: current.prices, loading, error: current.error, retry };
}
