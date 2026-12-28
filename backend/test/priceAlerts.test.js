// Service tests for runAlerts and the onFired hook (services/priceAlerts.js)
// on the throwaway database: an alert fires once and keeps triggered_at, a
// triggered alert is never evaluated again, re-arm (the route) resets it with
// the new base price, an item without a price is skipped, and a failure is
// logged without ever failing the run. The catalogue comes from the shared
// mock — the Abyssal whip (4151) has guide price 1523456, the Unpriced relic
// (901) has none.
const { useThrowawayDataDir } = require('./setup');
const dataDir = useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { getDatabase } = require('../src/models/database');
const priceAlerts = require('../src/services/priceAlerts');

const db = getDatabase();
const WHIP_GUIDE_PRICE = 1523456;

// Computed from the clock, not fixed text, so the suite never ages.
const TODAY = priceAlerts.utcDay();
const YESTERDAY = priceAlerts.utcDay(new Date(Date.now() - 24 * 60 * 60 * 1000));
const NEXT_WEEK = priceAlerts.utcDay(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));

function insertAlert(over = {}) {
  const row = {
    item_id: 4151,
    kind: 'above',
    threshold: 100,
    direction: null,
    target_date: null,
    base_price: null,
    ...over
  };
  const info = db
    .prepare(
      'INSERT INTO price_alerts (item_id, kind, threshold, direction, target_date, base_price) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(row.item_id, row.kind, row.threshold, row.direction, row.target_date, row.base_price);
  return Number(info.lastInsertRowid);
}

function insertHistory(itemId, day, price) {
  db.prepare('INSERT INTO price_history (item_id, day, price, volume) VALUES (?, ?, ?, ?)').run(
    itemId,
    day,
    price,
    10
  );
}

function alertById(id) {
  return db.prepare('SELECT * FROM price_alerts WHERE id = ?').get(id);
}

describe('runAlerts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.prepare('DELETE FROM price_alerts').run();
    db.prepare('DELETE FROM price_history').run();
  });

  it('fires a matching alert once and keeps triggered_at and trigger_price', async () => {
    const id = insertAlert({ kind: 'above', threshold: 100 });
    insertHistory(4151, TODAY, 150);

    const fired = await priceAlerts.runAlerts(db);
    expect(fired).toBe(1);

    const row = alertById(id);
    expect(row.state).toBe('triggered');
    expect(row.trigger_price).toBe(150);
    expect(Number.isNaN(Date.parse(row.triggered_at))).toBe(false);
    const afterFirst = row.triggered_at;

    // A triggered alert is never evaluated again: the same observation
    // cannot hand it out twice.
    expect(await priceAlerts.runAlerts(db)).toBe(0);
    expect(alertById(id)).toEqual(row);
    expect(alertById(id).triggered_at).toBe(afterFirst);
  });

  it('does not fire an alert whose condition is not met', async () => {
    const id = insertAlert({ kind: 'above', threshold: 100 });
    insertHistory(4151, TODAY, 99);

    expect(await priceAlerts.runAlerts(db)).toBe(0);
    expect(alertById(id).state).toBe('active');
    expect(alertById(id).triggered_at).toBeNull();
  });

  it('falls back to the catalogue guide price when today has no stored row', async () => {
    const id = insertAlert({ kind: 'below', threshold: 2000000 });

    const fired = await priceAlerts.runAlerts(db);
    expect(fired).toBe(1);
    expect(alertById(id).trigger_price).toBe(WHIP_GUIDE_PRICE);
  });

  it("prefers today's stored row over the catalogue price", async () => {
    const id = insertAlert({ kind: 'above', threshold: 100 });
    insertHistory(4151, TODAY, 150);

    await priceAlerts.runAlerts(db);
    // 150 (the snapshot), not 1523456 (the stale catalogue guide price).
    expect(alertById(id).trigger_price).toBe(150);
  });

  it('reads a stored 0-price day as unknown and falls back to the catalogue', async () => {
    const id = insertAlert({ kind: 'above', threshold: 1000000 });
    insertHistory(4151, TODAY, 0);

    const fired = await priceAlerts.runAlerts(db);
    expect(fired).toBe(1);
    expect(alertById(id).trigger_price).toBe(WHIP_GUIDE_PRICE);
  });

  it('skips an alert for an item nothing prices', async () => {
    const id = insertAlert({ item_id: 901, kind: 'below', threshold: 1000000 });

    expect(await priceAlerts.runAlerts(db)).toBe(0);
    expect(alertById(id).state).toBe('active');

    // Even a stored 0-price day (volume without a price) must not read as a
    // price: still skipped.
    insertHistory(901, TODAY, 0);
    expect(await priceAlerts.runAlerts(db)).toBe(0);
    expect(alertById(id).state).toBe('active');
  });

  it('fires a percent_move from base_price in its direction only', async () => {
    const down = insertAlert({ kind: 'percent_move', threshold: 10, direction: 'down', base_price: 1000 });
    const up = insertAlert({ kind: 'percent_move', threshold: 10, direction: 'up', base_price: 1000 });
    insertHistory(4151, TODAY, 900);

    expect(await priceAlerts.runAlerts(db)).toBe(1);
    expect(alertById(down).state).toBe('triggered');
    expect(alertById(down).trigger_price).toBe(900);
    expect(alertById(up).state).toBe('active');
  });

  it('fires stops_falling only when it has fallen the threshold AND risen above the previous close', async () => {
    const both = insertAlert({ kind: 'stops_falling', threshold: 10, base_price: 1000 });
    const stillFalling = insertAlert({ kind: 'stops_falling', threshold: 10, base_price: 1000, item_id: 995 });
    const noYesterday = insertAlert({ kind: 'stops_falling', threshold: 10, base_price: 1000, item_id: 1513 });

    // 4151: fell 15% from base (1000 -> 850) and is up on yesterday's 800.
    insertHistory(4151, YESTERDAY, 800);
    insertHistory(4151, TODAY, 850);
    // 995: fell 15% (1000 -> 850) but is still below yesterday's 860.
    insertHistory(995, YESTERDAY, 860);
    insertHistory(995, TODAY, 850);
    // 1513: fell 15% (1000 -> 850) with no stored close before today.
    insertHistory(1513, TODAY, 850);

    expect(await priceAlerts.runAlerts(db)).toBe(1);
    expect(alertById(both).state).toBe('triggered');
    expect(alertById(stillFalling).state).toBe('active');
    expect(alertById(noYesterday).state).toBe('active');
  });

  it('fires an on_date alert on its day with no price anywhere', async () => {
    const due = insertAlert({ kind: 'on_date', target_date: TODAY, item_id: 901 });
    const future = insertAlert({ kind: 'on_date', target_date: NEXT_WEEK, item_id: 901 });

    expect(await priceAlerts.runAlerts(db)).toBe(1);
    const row = alertById(due);
    expect(row.state).toBe('triggered');
    expect(row.trigger_price).toBeNull(); // nothing prices the relic; the day alone decided
    expect(alertById(future).state).toBe('active');
  });

  it('answers 0 without touching the catalogue when nothing is armed', async () => {
    const weirdgloop = require('../src/services/weirdgloop');
    expect(await priceAlerts.runAlerts(db)).toBe(0);
    expect(weirdgloop.getItemMapping).not.toHaveBeenCalled();
  });

  it('a corrupt alert row is skipped; the other alerts still fire', async () => {
    const corrupt = insertAlert({ kind: 'sometime', threshold: 5 });
    const good = insertAlert({ kind: 'above', threshold: 100 });
    insertHistory(4151, TODAY, 150);

    expect(await priceAlerts.runAlerts(db)).toBe(1);
    expect(alertById(corrupt).state).toBe('active');
    expect(alertById(good).state).toBe('triggered');
  });

  it('a failing catalogue read rejects — the poller’s own guard is what keeps it from the tick', async () => {
    const weirdgloop = require('../src/services/weirdgloop');
    const id = insertAlert({ kind: 'above', threshold: 100 });
    insertHistory(4151, TODAY, 150);
    weirdgloop.getItemMapping.mockRejectedValueOnce(new Error('item data unavailable'));

    await expect(priceAlerts.runAlerts(db)).rejects.toThrow('item data unavailable');
    // The alert is untouched: the next successful snapshot evaluates it.
    expect(alertById(id).state).toBe('active');
    expect(alertById(id).triggered_at).toBeNull();
  });
});

describe('onFired', () => {
  let unsubscribers = [];

  function listen(fn) {
    const off = priceAlerts.onFired(fn);
    unsubscribers.push(off);
    return off;
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    for (const off of unsubscribers.splice(0)) off();
    db.prepare('DELETE FROM price_alerts').run();
    db.prepare('DELETE FROM price_history').run();
  });

  it('hands each fired alert to the listener exactly once, after its state has committed', async () => {
    const seen = [];
    const statesAtDelivery = [];
    listen((alert) => {
      seen.push(alert);
      // The update must already be committed when the listener runs.
      statesAtDelivery.push(alertById(alert.id).state);
    });
    const id = insertAlert({ kind: 'above', threshold: 100 });
    insertHistory(4151, TODAY, 150);

    const fired = await priceAlerts.runAlerts(db);
    expect(fired).toBe(1);
    expect(seen).toHaveLength(1);
    expect(statesAtDelivery).toEqual(['triggered']);
    expect(seen[0]).toMatchObject({
      id,
      item_id: 4151,
      item_name: 'Abyssal whip',
      kind: 'above',
      threshold: 100,
      // The payload reports the committed state, not the pre-update row's.
      state: 'triggered',
      trigger_price: 150,
      triggered_at: alertById(id).triggered_at
    });
  });

  it('a throwing listener is logged and the other listeners still hear the alert', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const second = jest.fn();
    listen(() => {
      throw new Error('no notification bus');
    });
    listen(second);
    const id = insertAlert({ kind: 'above', threshold: 100 });
    insertHistory(4151, TODAY, 150);

    try {
      expect(await priceAlerts.runAlerts(db)).toBe(1);
      expect(second).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls.some((call) => String(call[0]).includes('listener failed'))).toBe(true);
      expect(alertById(id).state).toBe('triggered');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('an async listener whose promise rejects is logged and does not fail the run', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    listen(() => Promise.reject(new Error('desktop gone')));
    const id = insertAlert({ kind: 'above', threshold: 100 });
    insertHistory(4151, TODAY, 150);

    try {
      expect(await priceAlerts.runAlerts(db)).toBe(1);
      // Let the rejection's .catch log run before asserting on it.
      await new Promise((resolve) => setImmediate(resolve));
      expect(errorSpy.mock.calls.some((call) => String(call[0]).includes('listener rejected'))).toBe(true);
      expect(alertById(id).state).toBe('triggered');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('unsubscribing stops the deliveries', async () => {
    const listener = jest.fn();
    const off = listen(listener);
    off();

    insertAlert({ kind: 'above', threshold: 100 });
    insertHistory(4151, TODAY, 150);
    expect(await priceAlerts.runAlerts(db)).toBe(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it('refuses a non-function listener', () => {
    expect(() => priceAlerts.onFired('notify')).toThrow(TypeError);
  });
});

// Last in the file: it closes the shared handle. A stored alert must survive
// closing and reopening the database in the same data directory — the same
// check the player's own app does across restarts.
describe('a stored alert survives reopen', () => {
  test('reopen in the same data directory keeps the row', () => {
    const info = db
      .prepare(
        'INSERT INTO price_alerts (item_id, kind, threshold, direction, target_date, base_price) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(4151, 'above', 2000000, null, null, WHIP_GUIDE_PRICE);
    const id = Number(info.lastInsertRowid);

    db.close();
    const reopened = new Database(path.join(dataDir, 'runescape_calc.db'), { readonly: true });
    try {
      const row = reopened.prepare('SELECT * FROM price_alerts WHERE id = ?').get(id);
      expect(row).toMatchObject({
        item_id: 4151,
        kind: 'above',
        threshold: 2000000,
        state: 'active',
        base_price: WHIP_GUIDE_PRICE
      });
    } finally {
      reopened.close();
    }

    // The WAL side files stay behind with the database; nothing else in this
    // file uses the closed handle.
    expect(fs.existsSync(path.join(dataDir, 'runescape_calc.db'))).toBe(true);
  });
});
