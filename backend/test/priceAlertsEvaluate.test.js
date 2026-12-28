// Unit tests for the pure evaluateAlert (services/priceAlerts.js): each of
// the five kinds fires at and beyond its condition and not below it, a
// missing or non-positive price never fires a price kind, stops_falling
// needs both the fall and the rise, and on_date fires on and after its day
// and never before. Pure function: no database, no clock, no I/O.
const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const { evaluateAlert } = require('../src/services/priceAlerts');

// A fired alert must stay true when the price moves further in the kind's
// direction and false one step before it: every boundary is pinned from
// both sides, since an earlier assertion can hide a later one.
describe('evaluateAlert: above', () => {
  const alert = { kind: 'above', threshold: 100 };

  it('fires at the threshold', () => {
    expect(evaluateAlert(alert, { price: 100 })).toBe(true);
  });

  it('fires beyond the threshold', () => {
    expect(evaluateAlert(alert, { price: 150 })).toBe(true);
  });

  it('does not fire just below the threshold', () => {
    expect(evaluateAlert(alert, { price: 99.99 })).toBe(false);
  });

  it.each([undefined, null, 0, -1])('never fires without a usable price (%s)', (price) => {
    expect(evaluateAlert(alert, { price })).toBe(false);
  });

  it('never fires without a threshold (a corrupt row must not read as price >= 0)', () => {
    expect(evaluateAlert({ kind: 'above', threshold: null }, { price: 150 })).toBe(false);
  });
});

describe('evaluateAlert: below', () => {
  const alert = { kind: 'below', threshold: 100 };

  it('fires at the threshold', () => {
    expect(evaluateAlert(alert, { price: 100 })).toBe(true);
  });

  it('fires beyond the threshold (lower)', () => {
    expect(evaluateAlert(alert, { price: 50 })).toBe(true);
  });

  it('does not fire just above the threshold', () => {
    expect(evaluateAlert(alert, { price: 100.01 })).toBe(false);
  });

  it('never fires without a price', () => {
    expect(evaluateAlert(alert, {})).toBe(false);
  });

  it('never fires at a 0 price (a stored 0 is an unknown, not a crash)', () => {
    expect(evaluateAlert(alert, { price: 0 })).toBe(false);
  });
});

describe('evaluateAlert: percent_move', () => {
  it.each([
    ['up fires at the threshold', { kind: 'percent_move', threshold: 10, direction: 'up', base_price: 1000 }, { price: 1100 }, true],
    ['up fires beyond the threshold', { kind: 'percent_move', threshold: 10, direction: 'up', base_price: 1000 }, { price: 1200 }, true],
    ['up does not fire just below it', { kind: 'percent_move', threshold: 10, direction: 'up', base_price: 1000 }, { price: 1099 }, false],
    ['down fires at the threshold', { kind: 'percent_move', threshold: 10, direction: 'down', base_price: 1000 }, { price: 900 }, true],
    ['down fires beyond the threshold', { kind: 'percent_move', threshold: 10, direction: 'down', base_price: 1000 }, { price: 800 }, true],
    ['down does not fire just above it', { kind: 'percent_move', threshold: 10, direction: 'down', base_price: 1000 }, { price: 901 }, false],
    ['a move in the other direction does not fire', { kind: 'percent_move', threshold: 10, direction: 'up', base_price: 1000 }, { price: 500 }, false],
    ['a missing base_price does not fire', { kind: 'percent_move', threshold: 10, direction: 'up', base_price: null }, { price: 1100 }, false],
    ['a 0 base_price does not fire', { kind: 'percent_move', threshold: 10, direction: 'up', base_price: 0 }, { price: 1100 }, false],
    ['an unknown direction does not fire', { kind: 'percent_move', threshold: 10, direction: 'sideways', base_price: 1000 }, { price: 1100 }, false]
  ])('%s', (_name, alert, context, expected) => {
    expect(evaluateAlert(alert, context)).toBe(expected);
  });
});

describe('evaluateAlert: stops_falling', () => {
  // Armed at 1000, watching for a fall of at least 10%.
  const alert = { kind: 'stops_falling', threshold: 10, base_price: 1000 };

  it('fires when the item has fallen the threshold and risen above the previous close', () => {
    expect(evaluateAlert(alert, { price: 850, previousClose: 800 })).toBe(true);
  });

  it('fires at the fall threshold', () => {
    expect(evaluateAlert(alert, { price: 900, previousClose: 850 })).toBe(true);
  });

  it('does not fire before the fall reaches the threshold', () => {
    expect(evaluateAlert(alert, { price: 910, previousClose: 850 })).toBe(false);
  });

  it('does not fire while the price is still falling (at or below the previous close)', () => {
    expect(evaluateAlert(alert, { price: 790, previousClose: 800 })).toBe(false);
    expect(evaluateAlert(alert, { price: 800, previousClose: 800 })).toBe(false);
  });

  it('needs the previous close: without a stored rise there is nothing to point at', () => {
    expect(evaluateAlert(alert, { price: 850, previousClose: null })).toBe(false);
    expect(evaluateAlert(alert, { price: 850 })).toBe(false);
  });

  it('needs a base_price to measure the fall from', () => {
    expect(evaluateAlert({ kind: 'stops_falling', threshold: 10 }, { price: 850, previousClose: 800 })).toBe(false);
  });
});

describe('evaluateAlert: on_date', () => {
  const alert = { kind: 'on_date', target_date: '2027-06-01' };

  it('fires on its day', () => {
    expect(evaluateAlert(alert, { today: '2027-06-01' })).toBe(true);
  });

  it('fires after its day', () => {
    expect(evaluateAlert(alert, { today: '2027-06-02' })).toBe(true);
  });

  it('never fires before its day', () => {
    expect(evaluateAlert(alert, { today: '2027-05-31' })).toBe(false);
  });

  it('fires without a price — the day alone decides', () => {
    expect(evaluateAlert(alert, { today: '2027-06-01', price: undefined, previousClose: null })).toBe(true);
  });

  it('does not fire without a target_date or with a malformed one', () => {
    expect(evaluateAlert({ kind: 'on_date' }, { today: '2027-06-01' })).toBe(false);
    expect(evaluateAlert({ kind: 'on_date', target_date: 'June 1st' }, { today: '2027-06-01' })).toBe(false);
  });
});

describe('evaluateAlert: contract', () => {
  it('answers false for a kind it does not know (a corrupt row never throws)', () => {
    expect(evaluateAlert({ kind: 'sometime', threshold: 5 }, { price: 150 })).toBe(false);
    expect(evaluateAlert(null, { price: 150 })).toBe(false);
  });

  it('is pure: the same inputs answer the same way and the alert is not mutated', () => {
    const alert = { kind: 'percent_move', threshold: 10, direction: 'up', base_price: 1000 };
    const frozen = JSON.stringify(alert);
    const context = { price: 1100, previousClose: 900, today: '2027-06-01' };
    const first = evaluateAlert(alert, context);
    const second = evaluateAlert(alert, context);
    expect(first).toBe(true);
    expect(second).toBe(first);
    expect(JSON.stringify(alert)).toBe(frozen);
    expect(context).toEqual({ price: 1100, previousClose: 900, today: '2027-06-01' });
  });
});
