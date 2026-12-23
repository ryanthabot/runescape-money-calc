import { describe, it, expect } from 'vitest';
import { oldestInstant, priceAgeAt } from '../priceAge';

// The shared age rules for GET /api/prices answers, pinned here because both
// pages that show them (SavedItems, CollectionDetail) must read the same
// figures the same way.

const FETCHED_AT = '2026-12-21T12:00:00.000Z';
const FEED_AT = '2026-12-22T09:00:00.000Z';

describe('priceAgeAt', () => {
  it('ages a feed-priced figure by the block instant for the item', () => {
    expect(priceAgeAt({ price: 100, source: 'latest', timestamp: FEED_AT }, FETCHED_AT)).toBe(FEED_AT);
  });

  it('ages a catalogue-priced figure by the catalogue fetch the response named', () => {
    // The dump price is the guide prices': its age is the catalogue's, even
    // when the block also spoke for the item (its timestamp is the feed's
    // fact about the item, not about this price).
    expect(priceAgeAt({ price: 1, source: 'dump', timestamp: FEED_AT }, FETCHED_AT)).toBe(FETCHED_AT);
    expect(priceAgeAt({ price: 1, source: 'dump', timestamp: null }, FETCHED_AT)).toBe(FETCHED_AT);
  });

  it('answers no instant for a feed-priced figure the block carried none for', () => {
    // fetchedAt describes the catalogue, not this /latest price — the age is
    // unknown (the shared em dash), never the catalogue's.
    expect(priceAgeAt({ price: 100, source: 'latest', timestamp: null }, FETCHED_AT)).toBeNull();
  });

  it('answers no instant when the block instant does not parse', () => {
    // A junk instant from the feed is no instant: like oldestInstant, the
    // answer reads it through Date.parse and degrades to null, so the row
    // shows the unknown figure — never a chip built on an unreadable moment.
    expect(priceAgeAt({ price: 100, source: 'latest', timestamp: 'not-a-date' }, FETCHED_AT)).toBeNull();
    expect(priceAgeAt({ price: 100, source: 'latest', timestamp: '2026-13-99T99:00:00Z' }, FETCHED_AT)).toBeNull();
    expect(priceAgeAt({ price: 100, source: 'latest', timestamp: '' }, FETCHED_AT)).toBeNull();
    expect(priceAgeAt({ price: 100, source: 'latest', timestamp: '   ' }, FETCHED_AT)).toBeNull();
    expect(priceAgeAt({ price: 100, source: 'latest' }, FETCHED_AT)).toBeNull();
    // The catalogue fetch a dump-priced figure ages by reads the same way:
    // a fetch that names no instant leaves the figure's age unknown, and a
    // junk block instant never reaches the answer there at all.
    expect(priceAgeAt({ price: 1, source: 'dump', timestamp: FEED_AT }, 'not-a-date')).toBeNull();
    expect(priceAgeAt({ price: 1, source: 'dump', timestamp: null }, '')).toBeNull();
    expect(priceAgeAt({ price: 100, source: 'dump', timestamp: 'not-a-date' }, null)).toBeNull();
  });

  it('answers no instant when the catalogue fetch is unknown either', () => {
    expect(priceAgeAt({ price: 1, source: 'dump', timestamp: null }, null)).toBeNull();
    expect(priceAgeAt({ price: 1, source: 'dump' }, undefined)).toBeNull();
  });

  it('answers no instant for a row with no figure: no entry or a null price', () => {
    expect(priceAgeAt(undefined, FETCHED_AT)).toBeNull();
    expect(priceAgeAt(null, FETCHED_AT)).toBeNull();
    expect(priceAgeAt({ price: null, source: 'unknown', timestamp: FEED_AT }, FETCHED_AT)).toBeNull();
  });
});

describe('oldestInstant', () => {
  it('returns the oldest of the instants, as ISO', () => {
    expect(oldestInstant([FEED_AT, FETCHED_AT])).toBe(FETCHED_AT);
    expect(oldestInstant([FETCHED_AT])).toBe(FETCHED_AT);
  });

  it('ignores values that name no instant and answers null when none does', () => {
    expect(oldestInstant([null, undefined, 'not-a-date'])).toBeNull();
    expect(oldestInstant([])).toBeNull();
    expect(oldestInstant([null, FETCHED_AT])).toBe(FETCHED_AT);
  });
});
