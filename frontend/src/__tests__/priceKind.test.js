import { describe, it, expect } from 'vitest';
import {
  PRICE_KIND,
  NOT_IN_CATALOGUE,
  BASIS_LABEL,
  priceKind,
  cataloguePrice,
  watchlistPrice,
  priceAge,
  pricesFetchedAt,
  basisPrice,
  methodBasisWords,
  describePriceBasis
} from '../priceKind';
import { formatAge } from '../timeAgo';

// The words of a price's kind, and the one reading of a stored row's price
// (docs/design/direction.md, section 6.19): the route's own label in words,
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
  it('is the moment the oldest priced figure was fetched: a list is as fresh as its oldest figure', () => {
    const oldest = Date.parse('2026-12-18T00:00:00.000Z');
    const newest = Date.parse('2026-12-18T01:00:00.000Z');
    expect(
      pricesFetchedAt([
        { value: 1600000, fetched_at: new Date(newest).toISOString() },
        { value: 400000, fetched_at: new Date(oldest).toISOString() }
      ])
    ).toBe(oldest);
  });

  // The portfolio snapshot's rule (services/portfolioSnapshot.js
  // summaryPriceMeta, priceAge.js oldestInstant): among the priced rows the
  // stalest instant is unknown when any priced figure carries no readable one
  // — the list may be staler than any instant the readable rows carry — so
  // one unreadable input makes the answer null, never the oldest of the rest,
  // which would claim an "updated X ago" the figures do not hold. GET
  // /api/watchlist serves exactly this shape for a /latest quote whose feed
  // entry carries no readable instant (routes/watchlist.js NO_INSTANT_META).
  it('is null when a priced figure carries no readable instant, not the oldest of the rest', () => {
    const at = Date.parse('2026-12-18T00:00:00.000Z');
    expect(
      pricesFetchedAt([
        { value: 100, fetched_at: null },
        { value: 200, fetched_at: new Date(at).toISOString() }
      ])
    ).toBeNull();
    expect(
      pricesFetchedAt([
        { value: 100, fetched_at: 'not a date' },
        { value: 200, fetched_at: new Date(at).toISOString() }
      ])
    ).toBeNull();
  });

  // watchlistPrice's own distinction: a row with no figure (value null — the
  // route's unknown, a 0 included) has nothing to age and contributes
  // nothing.
  it('skips rows with no figure, and is null when no priced row says', () => {
    const at = Date.parse('2026-12-18T00:00:00.000Z');
    expect(
      pricesFetchedAt([
        { value: null, fetched_at: null },
        { value: 200, fetched_at: new Date(at).toISOString() },
        null
      ])
    ).toBe(at);
    expect(pricesFetchedAt([])).toBeNull();
    expect(pricesFetchedAt([{ value: 100, fetched_at: 'not a date' }])).toBeNull();
    expect(pricesFetchedAt([{ value: null, fetched_at: 'not a date' }])).toBeNull();
    expect(pricesFetchedAt([{ value: 0, fetched_at: new Date(at).toISOString() }])).toBeNull();
  });
});

// The methods and guides price their figures on the real-time basis (issue
// #1513): a decorated entry names its kind and age with the guide price
// beside, and a response says what its figures are priced on.

describe('basisPrice (a method entry on the price basis)', () => {
  it('reads the basis price with its kind and age, and the guide price beside', () => {
    expect(
      basisPrice({
        price: 736,
        price_kind: 'instant-buy',
        price_time: '2026-12-17T22:24:50.000Z',
        price_age_seconds: 190,
        guide_price: 211
      })
    ).toEqual({ value: 736, kind: 'Instant buy', age: '3 min ago', kindAndAge: 'Instant buy · 3 min ago', guide: 211 });
    expect(basisPrice({ price: 75000, price_kind: 'instant-sell', price_age_seconds: 321, guide_price: 1523456 })).toMatchObject(
      { value: 75000, kind: 'Instant sell', kindAndAge: 'Instant sell · 5 min ago', guide: 1523456 }
    );
    // A guide-price fallback says so, and the guide price is the same figure.
    expect(basisPrice({ price: 1324, price_kind: 'guide', price_age_seconds: 3600, guide_price: 1324 })).toMatchObject({
      kindAndAge: 'Guide price (daily) · 1 hr ago',
      guide: 1324
    });
    expect(basisPrice({ price: 500, price_kind: 'fixed-cost', price_age_seconds: null, guide_price: 800 })).toMatchObject({
      kind: 'Wiki fixed cost',
      age: '',
      kindAndAge: 'Wiki fixed cost',
      guide: 800
    });
  });

  it('is unknown, never 0, and states no kind or age it was not given', () => {
    expect(basisPrice({ price: null, price_kind: null, guide_price: null })).toEqual({
      value: null,
      kind: '',
      age: '',
      kindAndAge: '',
      guide: null
    });
    // The catalogue's 0 is an unknown, whatever the kind says; so is a 0 guide.
    expect(basisPrice({ price: 0, price_kind: 'guide', price_age_seconds: 5, guide_price: 0 })).toMatchObject({
      value: null,
      guide: null
    });
    // An entry from an older route (no basis fields): the price, nothing else.
    expect(basisPrice({ price: 45, total: 45 })).toEqual({ value: 45, kind: '', age: '', kindAndAge: '', guide: null });
    // A kind the words have not met: the price stands, no kind is guessed.
    expect(basisPrice({ price: 45, price_kind: 'something-new', price_age_seconds: 5 })).toMatchObject({
      value: 45,
      kind: '',
      kindAndAge: ''
    });
    expect(basisPrice(undefined).value).toBeNull();
  });
});

describe('methodBasisWords', () => {
  it('names the basis one method is on, and the items that fell back to the guide price', () => {
    expect(methodBasisWords({ basis: 'realtime', counts: { guide: 0 } })).toBe('real-time prices');
    expect(methodBasisWords({ basis: 'realtime', counts: { guide: 1 } })).toBe(
      'real-time prices (1 item on the guide price)'
    );
    expect(methodBasisWords({ basis: 'realtime', counts: { guide: 3 } })).toBe(
      'real-time prices (3 items on the guide price)'
    );
    expect(methodBasisWords({ basis: 'guide', counts: { guide: 3 } })).toBe('guide prices');
  });

  it('says nothing for no basis, or one it has not met', () => {
    expect(methodBasisWords(undefined)).toBe('');
    expect(methodBasisWords(null)).toBe('');
    expect(methodBasisWords({ basis: 'something-new' })).toBe('');
    expect(methodBasisWords({ basis: 'realtime' })).toBe('real-time prices');
  });
});

describe('describePriceBasis (the header note of a list response)', () => {
  const realtime = {
    basis: 'realtime',
    fetched_at: '2026-12-17T22:28:00.000Z',
    counts: { 'instant-buy': 2, 'instant-sell': 1, guide: 1, 'fixed-cost': 0, unknown: 0 }
  };

  it('says the two-sided rule and how many items fell back to the guide price', () => {
    expect(describePriceBasis(realtime)).toBe(
      'Real-time prices: inputs at the instant-buy price, outputs at the instant-sell price; ' +
        '1 of 4 items had no trade in the last 15 minutes and use the guide price.'
    );
    expect(describePriceBasis({ ...realtime, counts: { 'instant-buy': 2, 'instant-sell': 2, guide: 0 } })).toBe(
      'Real-time prices: inputs at the instant-buy price, outputs at the instant-sell price, every item from a fresh trade.'
    );
  });

  it('says why the guide price priced everything: nothing fresh, or no feed', () => {
    expect(describePriceBasis({ basis: 'guide', fetched_at: '2026-12-18T10:00:00.000Z', counts: { guide: 3 } })).toBe(
      'Guide prices: no item had a trade in the last 15 minutes, so every figure uses the daily guide price.'
    );
    expect(describePriceBasis({ basis: 'guide', fetched_at: null, counts: { guide: 3 } })).toBe(
      'Guide prices: the real-time feed is unavailable, so every figure uses the daily guide price.'
    );
  });

  it('is nothing for no basis, or one it has not met', () => {
    expect(describePriceBasis(undefined)).toBeNull();
    expect(describePriceBasis(null)).toBeNull();
    expect(describePriceBasis({ basis: 'something-new', counts: {} })).toBeNull();
    expect(BASIS_LABEL).toEqual({ realtime: 'Real-time prices', guide: 'Guide prices' });
  });
});