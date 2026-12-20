const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

const exchangeStatus = require('../src/services/exchangeStatus');
const { getDatabase } = require('../src/models/database');

const SWEEP_AT = '2026-12-19T03:14:15.926Z';
const CATALOGUE = [4151, 1342, 995, 1513];
const MEMBERSHIP = [4151, 995]; // 1342 and 1513 are absent from the walk

describe('exchangeStatus.computeStatusRows', () => {
  it("marks membership items 'active' and catalogue-only items 'removed' with the stated reason", () => {
    const rows = exchangeStatus.computeStatusRows(CATALOGUE, MEMBERSHIP, SWEEP_AT);
    expect(rows).toEqual([
      { item_id: 4151, status: 'active', reason: null, sweep_at: SWEEP_AT },
      {
        item_id: 1342,
        status: 'removed',
        reason: `absent from Jagex's catalogue walk of ${SWEEP_AT}`,
        sweep_at: SWEEP_AT
      },
      { item_id: 995, status: 'active', reason: null, sweep_at: SWEEP_AT },
      {
        item_id: 1513,
        status: 'removed',
        reason: `absent from Jagex's catalogue walk of ${SWEEP_AT}`,
        sweep_at: SWEEP_AT
      }
    ]);
  });

  it('stamps every row with the sweep timestamp the label names', () => {
    const rows = exchangeStatus.computeStatusRows(CATALOGUE, MEMBERSHIP, SWEEP_AT);
    for (const row of rows) {
      expect(row.sweep_at).toBe(SWEEP_AT);
      if (row.status === 'removed') expect(row.reason).toContain(SWEEP_AT);
    }
  });

  it('deduplicates both inputs (a repeated catalogue id or membership id labels once)', () => {
    const rows = exchangeStatus.computeStatusRows(
      [4151, 4151, 1342],
      [4151, 4151],
      SWEEP_AT
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ item_id: 4151, status: 'active' });
    expect(rows[1]).toMatchObject({ item_id: 1342, status: 'removed' });
  });

  it('answers no rows for an empty catalogue and all-removed for an empty membership', () => {
    expect(exchangeStatus.computeStatusRows([], MEMBERSHIP, SWEEP_AT)).toEqual([]);
    const rows = exchangeStatus.computeStatusRows([4151], [], SWEEP_AT);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('removed');
  });
});

describe('exchangeStatus.applySweep', () => {
  beforeEach(() => {
    getDatabase().exec('DELETE FROM item_exchange_status;');
  });

  it('writes one row per catalogue item', () => {
    const written = exchangeStatus.applySweep(getDatabase(), CATALOGUE, MEMBERSHIP, SWEEP_AT);
    expect(written).toBe(4);
    const stored = getDatabase()
      .prepare('SELECT item_id, status, reason, sweep_at FROM item_exchange_status ORDER BY item_id')
      .all();
    expect(stored).toHaveLength(4);
    expect(stored.find((row) => row.item_id === 1342)).toMatchObject({
      status: 'removed',
      sweep_at: SWEEP_AT
    });
    expect(stored.find((row) => row.item_id === 4151)).toMatchObject({
      status: 'active',
      reason: null,
      sweep_at: SWEEP_AT
    });
  });

  it('rewrites whole: rows for items that left the catalogue are dropped, kept rows take the new sweep age', () => {
    exchangeStatus.applySweep(getDatabase(), CATALOGUE, MEMBERSHIP, SWEEP_AT);
    const newer = '2026-12-26T00:00:00.000Z';

    const second = exchangeStatus.applySweep(getDatabase(), [4151, 1342], [1342], newer);
    expect(second).toBe(2);

    const stored = getDatabase()
      .prepare('SELECT item_id, status, sweep_at FROM item_exchange_status ORDER BY item_id')
      .all();
    // 995 and 1513 are gone with the catalogue that named them; 4151
    // flipped to removed, 1342 to active, both at the second sweep's age.
    expect(stored).toEqual([
      { item_id: 4151, status: 'removed', sweep_at: newer },
      { item_id: 1342, status: 'active', sweep_at: newer }
    ]);
  });
});

describe('exchangeStatus.getStatusMap / view', () => {
  beforeEach(() => {
    getDatabase().exec('DELETE FROM item_exchange_status;');
    const db = getDatabase();
    const insert = db.prepare(
      'INSERT INTO item_exchange_status (item_id, status, reason, sweep_at) VALUES (?, ?, ?, ?)'
    );
    insert.run(4151, 'removed', `absent from Jagex's catalogue walk of ${SWEEP_AT}`, SWEEP_AT);
    insert.run(1342, 'active', null, SWEEP_AT);
  });

  it('returns the stored rows for the requested ids and omits unrowed ids', () => {
    const map = exchangeStatus.getStatusMap(getDatabase(), [4151, 1342, 995]);
    expect(map.size).toBe(2);
    expect(map.get(4151)).toMatchObject({ status: 'removed', sweep_at: SWEEP_AT });
    expect(map.get(1342)).toMatchObject({ status: 'active', reason: null });
    expect(map.has(995)).toBe(false);
  });

  it('answers an empty map for an empty id list (no IN () query)', () => {
    expect(exchangeStatus.getStatusMap(getDatabase(), [])).toEqual(new Map());
  });

  it('view() shapes a row and answers null for a missing one — never a guessed label', () => {
    const map = exchangeStatus.getStatusMap(getDatabase(), [4151, 995]);
    expect(exchangeStatus.view(map.get(4151))).toEqual({
      status: 'removed',
      reason: `absent from Jagex's catalogue walk of ${SWEEP_AT}`,
      sweep_at: SWEEP_AT
    });
    expect(exchangeStatus.view(map.get(995))).toBeNull();
    expect(exchangeStatus.view(undefined)).toBeNull();
    expect(exchangeStatus.view(null)).toBeNull();
  });
});
