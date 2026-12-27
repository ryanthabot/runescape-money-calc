import { describe, it, expect } from 'vitest';
import { oldestInstant, priceAgeAt } from '../priceAge';

// The shared age rules for GET /api/prices answers, pinned here so every
// consumer of the priceAge seam reads the same figures the same way.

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

  it('answers no instant when the catalogue fetch is unknown either', () => {
    expect(priceAgeAt({ price: 1, source: 'dump', timestamp: null }, null)).toBeNull();
    expect(priceAgeAt({ price: 1, source: 'dump' }, undefined)).toBeNull();
  });

  it('answers no instant for a row with no figure: no entry or a null price', () => {
    expect(priceAgeAt(undefined, FETCHED_AT)).toBeNull();
    expect(priceAgeAt(null, FETCHED_AT)).toBeNull();
    expect(priceAgeAt({ price: null, source: 'unknown', timestamp: FEED_AT }, FETCHED_AT)).toBeNull();
  });

  it('answers no instant for an unreadable feed timestamp, never the junk value', () => {
    // A block instant that does not parse names no moment: passed through, the
    // pages would render a chip reading 'No data yet' on a row showing a price.
    // It degrades to the unknown figure (the em dash) instead.
    for (const timestamp of ['not-a-date', '', '   ']) {
      expect(priceAgeAt({ price: 100, source: 'latest', timestamp }, FETCHED_AT)).toBeNull();
    }
  });

  it('answers no instant for an unreadable catalogue fetch either', () => {
    for (const fetchedAt of ['not-a-date', '', '   ']) {
      expect(priceAgeAt({ price: 1, source: 'dump', timestamp: FEED_AT }, fetchedAt)).toBeNull();
    }
  });
});

describe('oldestInstant', () => {
  it('returns the oldest of the instants, as ISO', () => {
    expect(oldestInstant([FEED_AT, FETCHED_AT])).toBe(FETCHED_AT);
    expect(oldestInstant([FETCHED_AT])).toBe(FETCHED_AT);
  });

  it('answers null when any input names no instant — the portfolio rule', () => {
    // The portfolio snapshot's rule (backend summaryPriceMeta): a summary is
    // as fresh as its stalest used price, and when any used price carries no
    // readable instant the stalest is unknown — the summary may be staler
    // than any instant the readable ones carry. The oldest of the readable
    // rest would claim an "updated X ago" the figures do not hold.
    expect(oldestInstant([null, FETCHED_AT])).toBeNull();
    expect(oldestInstant([undefined, FETCHED_AT])).toBeNull();
    expect(oldestInstant(['not-a-date', FEED_AT])).toBeNull();
    expect(oldestInstant([FEED_AT, ''])).toBeNull();
  });

  it('answers null when no input names an instant, and for an empty list', () => {
    expect(oldestInstant([null, undefined, 'not-a-date'])).toBeNull();
    expect(oldestInstant([])).toBeNull();
  });
});
