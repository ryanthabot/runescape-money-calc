import { describe, it, expect } from 'vitest';
import {
  PRICE_KIND,
  NOT_IN_CATALOGUE,
  priceKind,
  cataloguePrice,
  watchlistPrice,
  priceAge,
  pricesFetchedAt
} from '../priceKind';
import { formatAge } from '../timeAgo';

// The words of a price's kind, and the one reading of a stored row's price
// (docs/design/direction.md, section 6.18): the route's own label in words,
// an unknown as null with the reason beside it, and never a fabricated 0.

describe('priceKind', () => {
  it('names the route’s three labels', () => {
    expect(priceKind('latest')).toBe('Guide price (latest)');
    expect(priceKind('dump')).toBe('Guide price (daily)');
    expect(priceKind('unknown')).toBe('No Grand Exchange price');
  });

  it('writes a label it has not met as it came, and nothing as the unknown', () => {
    expect(priceKind('something-new')).toBe('something-new');
    expect(priceKind(undefined)).toBe(PRICE_KIND.unknown);
    expect(priceKind('')).toBe(PRICE_KIND.unknown);
  });
});

describe('cataloguePrice (GET /api/prices)', () => {
  it('takes the figure and its kind from the route’s entry', () => {
    expect(cataloguePrice({ price: 1600000, source: 'latest' })).toEqual({
      value: 1600000,
      kind: 'Guide price (latest)'
    });
    expect(cataloguePrice({ price: 214, source: 'dump' })).toEqual({
      value: 214,
      kind: 'Guide price (daily)'
    });
  });

  it('is unknown, never 0, when the route has no number', () => {
    expect(cataloguePrice({ price: null, source: 'unknown' })).toEqual({
      value: null,
      kind: 'No Grand Exchange price'
    });
    // A Grand Exchange price is never really zero: the catalogue's 0 is an
    // unknown, whatever the source says.
    expect(cataloguePrice({ price: 0, source: 'dump' })).toEqual({
      value: null,
      kind: 'No Grand Exchange price'
    });
    expect(cataloguePrice({ price: 'NaN', source: 'latest' }).value).toBeNull();
  });

  it('says when the catalogue left the id out altogether', () => {
    expect(cataloguePrice(undefined)).toEqual({ value: null, kind: NOT_IN_CATALOGUE });
    expect(cataloguePrice(null)).toEqual({ value: null, kind: 'Not in the catalogue' });
  });
});

describe('watchlistPrice (GET /api/watchlist)', () => {
  it('reads the figure with its kind and its age, in the working line’s grammar', () => {
    const price = watchlistPrice({
      value: 1600000,
      kind: 'latest',
      fetched_at: '2026-12-18T00:00:00.000Z',
      age_seconds: 300
    });
    expect(price.value).toBe(1600000);
    expect(price.kind).toBe('Guide price (latest)');
    expect(price.age).toBe('5 min ago');
    expect(price.kindAndAge).toBe('Guide price (latest) · 5 min ago');
  });

  it('is null with kind unknown when no source prices the item, and states no age', () => {
    const price = watchlistPrice({ value: null, kind: 'unknown', fetched_at: '2026-12-18T00:00:00.000Z', age_seconds: 300 });
    expect(price).toEqual({
      value: null,
      kind: 'No Grand Exchange price',
      age: '',
      kindAndAge: 'No Grand Exchange price'
    });
    // A fabricated 0 is an unknown too, and so is a missing price object.
    expect(watchlistPrice({ value: 0, kind: 'latest' }).value).toBeNull();
    expect(watchlistPrice(undefined).kindAndAge).toBe('No Grand Exchange price');
    expect(watchlistPrice(null).value).toBeNull();
  });

  it('ages by the fetched moment when the route answers no age in seconds', () => {
    const fetchedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const price = watchlistPrice({ value: 214, kind: 'dump', fetched_at: fetchedAt, age_seconds: null });
    expect(price.age).toBe('2 hr ago');
    expect(price.kindAndAge).toBe('Guide price (daily) · 2 hr ago');
  });

  it('says only the kind when the route answers no moment at all', () => {
    const price = watchlistPrice({ value: 214, kind: 'dump' });
    expect(price.age).toBe('');
    expect(price.kindAndAge).toBe('Guide price (daily)');
  });

  it('takes the age in seconds over the fetched moment, in the shared words', () => {
    expect(priceAge({ age_seconds: 45, fetched_at: '2020-01-01T00:00:00.000Z' })).toBe('45 sec ago');
    expect(priceAge({ age_seconds: 3 * 24 * 3600 })).toBe('3 days ago');
    expect(priceAge({ age_seconds: 3 * 24 * 3600 })).toBe(formatAge(3 * 24 * 3600));
    expect(priceAge({ age_seconds: -5, fetched_at: null })).toBe('');
    expect(priceAge(null)).toBe('');
  });
});

describe('pricesFetchedAt', () => {
  it('is the moment the oldest price was fetched: a list is as fresh as its oldest figure', () => {
    const oldest = Date.parse('2026-12-18T00:00:00.000Z');
    const newest = Date.parse('2026-12-18T01:00:00.000Z');
    expect(
      pricesFetchedAt([{ fetched_at: new Date(newest).toISOString() }, { fetched_at: new Date(oldest).toISOString() }])
    ).toBe(oldest);
  });

  it('skips rows that say nothing, and is null when none does', () => {
    const at = Date.parse('2026-12-18T00:00:00.000Z');
    expect(pricesFetchedAt([{ fetched_at: null }, { fetched_at: new Date(at).toISOString() }, null])).toBe(at);
    expect(pricesFetchedAt([])).toBeNull();
    expect(pricesFetchedAt([{ fetched_at: 'not a date' }])).toBeNull();
  });
});
