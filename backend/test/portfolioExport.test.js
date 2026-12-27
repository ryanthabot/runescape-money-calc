const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();
jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));

const request = require('supertest');
const app = require('../src/index');
const weirdgloop = require('../src/services/weirdgloop');
const { run } = require('../src/models/database');

// A fixed clock so the price age column is deterministic: one hour after the
// catalogue's fixed fetch time.
const NOW = weirdgloop.CATALOG_FETCHED_AT + 60 * 60 * 1000;
const AGE_SECONDS = 3600;

const HEADER =
  'row_type,api_item_id,item_name,quantity_held,average_cost_basis,realized_pnl,' +
  'unrealized_value,unrealized_pnl,break_even_price,price,price_kind,price_age_seconds,' +
  'prices_known,invested,realized,unrealized,net_worth';

let nowSpy;

beforeEach(() => {
  jest.clearAllMocks();
  run('DELETE FROM trades', []);
  weirdgloop.getItemMapping.mockResolvedValue([...weirdgloop.FIXTURE_ITEMS]);
  weirdgloop.getCatalogueFetchedAt.mockReturnValue(weirdgloop.CATALOG_FETCHED_AT);
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  nowSpy.mockRestore();
});

async function postTrade(body) {
  return request(app).post('/api/trades').send(body);
}

function addTradeDirect({ itemId, name, direction = 'buy', quantity, price, tradedAt }) {
  run(
    `INSERT INTO trades (item_name, api_item_id, direction, quantity, price_each, traded_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [name, String(itemId), direction, quantity, price, tradedAt]
  );
}

// The JSON value as its CSV cell: null/undefined are empty, booleans spell
// true/false, everything else is its string form.
function cell(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

describe('GET /api/portfolio/export', () => {
  it('answers text/csv attached as portfolio.csv', async () => {
    const res = await request(app).get('/api/portfolio/export').expect(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="portfolio.csv"');
  });

  it('pins the exact lines for mixed buys and sells', async () => {
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 200, traded_at: '2026-01-02T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-03T00:00:00Z' });

    const res = await request(app).get('/api/portfolio/export').expect(200);

    const expected = [
      HEADER,
      // held 15 at an average of 150; the sale realized 1500 - 30 tax - 750
      // cost; the guide price is 167, so 2505 unrealized value and 255 P/L;
      // break-even after tax is 153. Totals: 2250 invested, 720 realized,
      // 255 unrealized, 975 net worth.
      ['position', '453', 'Coal', '15', '150', '720', '2505', '255', '153', '167', 'dump', String(AGE_SECONDS), 'true', '', '', '', ''].join(','),
      ['totals', '', '', '', '', '', '', '', '', '', '', '', '', '2250', '720', '255', '975'].join(',')
    ].join('\r\n') + '\r\n';

    expect(res.text).toBe(expected);
  });

  it('keeps a loss a number: a signed figure carries no apostrophe', async () => {
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 200, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'sell', quantity: 10, price_each: 100, traded_at: '2026-01-02T00:00:00Z' });

    const res = await request(app).get('/api/portfolio/export').expect(200);
    const lines = res.text.trimEnd().split('\r\n');

    // Realized P/L: 1000 proceeds - 20 tax - 2000 cost basis = -1020. The
    // position is fully sold, so invested and unrealized are 0 and the net
    // worth is the loss.
    expect(lines[1]).toBe(
      ['position', '453', 'Coal', '0', '200', '-1020', '0', '0', '', '167', 'dump', String(AGE_SECONDS), 'true', '', '', '', ''].join(',')
    );
    expect(lines[2]).toBe(['totals', '', '', '', '', '', '', '', '', '', '', '', '', '0', '-1020', '0', '-1020'].join(','));
    // A spreadsheet must read the loss as a number it can sum.
    expect(res.text).not.toContain("'-1020");
  });

  it('exports the JSON figures value for value on the same data', async () => {
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', quantity: 10, price_each: 200, traded_at: '2026-01-02T00:00:00Z' });
    await postTrade({ item_name: 'Coal', api_item_id: 453, direction: 'sell', quantity: 5, price_each: 300, traded_at: '2026-01-03T00:00:00Z' });
    await postTrade({ item_name: 'Abyssal whip', api_item_id: 4151, direction: 'buy', quantity: 2, price_each: 1000, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Abyssal whip', api_item_id: 4151, direction: 'sell', quantity: 1, price_each: 2000, traded_at: '2026-01-02T00:00:00Z' });
    await postTrade({ item_name: 'Unpriced relic', api_item_id: 901, direction: 'buy', quantity: 3, price_each: 50, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Bond', api_item_id: 13190, direction: 'buy', quantity: 4, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Bond', api_item_id: 13190, direction: 'sell', quantity: 4, price_each: 300, traded_at: '2026-01-02T00:00:00Z' });
    // A losing position, so the figures compared below have both signs.
    await postTrade({ item_name: 'Magic logs', api_item_id: 1513, direction: 'buy', quantity: 10, price_each: 1000, traded_at: '2026-01-01T00:00:00Z' });
    await postTrade({ item_name: 'Magic logs', api_item_id: 1513, direction: 'sell', quantity: 10, price_each: 100, traded_at: '2026-01-02T00:00:00Z' });

    const json = (await request(app).get('/api/portfolio').expect(200)).body;
    const csv = (await request(app).get('/api/portfolio/export').expect(200)).text;
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe(HEADER);
    const rows = lines.slice(1).map((line) => line.split(','));

    expect(rows).toHaveLength(json.positions.length + 1);

    const positionColumns = [
      ['api_item_id', (p) => p.api_item_id],
      ['item_name', (p) => p.item_name],
      ['quantity_held', (p) => p.quantity_held],
      ['average_cost_basis', (p) => p.average_cost_basis],
      ['realized_pnl', (p) => p.realized_pnl],
      ['unrealized_value', (p) => p.unrealized_value],
      ['unrealized_pnl', (p) => p.unrealized_pnl],
      ['break_even_price', (p) => p.break_even_price],
      ['price', (p) => p.price],
      ['price_kind', (p) => p.current_price.kind],
      ['price_age_seconds', (p) => p.current_price.age_seconds],
      ['prices_known', (p) => p.prices_known]
    ];

    json.positions.forEach((position, i) => {
      const row = rows[i];
      expect(row[0]).toBe('position');
      positionColumns.forEach(([, read], column) => {
        expect(row[column + 1]).toBe(cell(read(position)));
      });
      // Position rows leave the totals columns empty.
      expect(row.slice(13)).toEqual(['', '', '', '']);
    });

    const totalsRow = rows[rows.length - 1];
    expect(totalsRow[0]).toBe('totals');
    expect(totalsRow.slice(1, 13)).toEqual(Array(12).fill(''));
    expect(totalsRow.slice(13)).toEqual([
      cell(json.totals.invested),
      cell(json.totals.realized),
      cell(json.totals.unrealized),
      cell(json.totals.net_worth)
    ]);
  });

  it('leaves an unpriced holding price-dependent cells empty, prices_known false, never a 0', async () => {
    await postTrade({ item_name: 'Unpriced relic', api_item_id: 901, direction: 'buy', quantity: 2, price_each: 100, traded_at: '2026-01-01T00:00:00Z' });

    const res = await request(app).get('/api/portfolio/export').expect(200);
    const line = res.text.trimEnd().split('\r\n')[1];
    // The unknown price has no instant either (#1244): its age cell is empty,
    // never the catalogue's fetch age.
    expect(line).toBe(
      ['position', '901', 'Unpriced relic', '2', '100', '0', '', '', '', '', 'unknown', '', 'false', '', '', '', ''].join(',')
    );

    const row = line.split(',');
    // unrealized_value, unrealized_pnl, break_even_price, price and
    // price_age_seconds: empty, not 0.
    for (const index of [6, 7, 8, 9, 11]) {
      expect(row[index]).toBe('');
      expect(row[index]).not.toBe('0');
    }
    expect(row[12]).toBe('false');
  });

  it('exports the stored positions with empty price cells when the catalogue read rejects (no 502) (#1165)', async () => {
    addTradeDirect({ itemId: 453, name: 'Coal', quantity: 10, price: 100, tradedAt: '2026-01-01T00:00:00Z' });

    // Cold catalogue outage: the real service's cold-failure error, nothing
    // speaks a price, and no catalogue was ever fetched this process. The
    // stored trades are all the CSV has to report, so the export must serve
    // them (#1165), not a 502 — the price-dependent cells empty with
    // prices_known false, exactly as the snapshot's unpriced shape answers.
    const outage = Object.assign(
      new Error('Item data unavailable (upstream failed recently)'),
      { status: 502 }
    );
    weirdgloop.getItemMapping.mockRejectedValue(outage);
    weirdgloop.getCatalogueFetchedAt.mockReturnValueOnce(null);

    const res = await request(app).get('/api/portfolio/export');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    // (#1197) The cold snapshot fetches no /latest prices: with the empty
    // mapping every quote would be discarded, so the export waits for none.
    expect(weirdgloop.getLatestPrices).not.toHaveBeenCalled();
    const lines = res.text.trimEnd().split('\r\n');
    expect(lines[0]).toBe(HEADER);
    expect(lines[1]).toBe(
      ['position', '453', 'Coal', '10', '100', '0', '', '', '', '', 'unknown', '', 'false', '', '', '', ''].join(',')
    );
    // The trade-derived totals stay numeric; only the priced side is unknown.
    expect(lines[2]).toBe(['totals', '', '', '', '', '', '', '', '', '', '', '', '', '1000', '0', '0', '0'].join(','));
  });

  it.each([
    ['=', '=SUM(A1)'],
    ['-', '-2+3'],
    ['tab', '\t=SUM(A1)']
  ])('neutralizes a stored name that begins with %s', async (label, name) => {
    // An unresolved id: the stored name is the served label, so the dangerous
    // cell reaches the export and must be neutralized. A resolved id shows the
    // catalogue's current name, so a stored spelling never reaches the cell.
    addTradeDirect({ itemId: 999999, name, quantity: 1, price: 100, tradedAt: '2026-01-01T00:00:00Z' });

    const res = await request(app).get('/api/portfolio/export').expect(200);
    expect(res.text).toContain(`,'${name},`);
    expect(res.text).not.toContain(`,${name},`);
  });

  it('starts no upstream work beyond the normal price path', async () => {
    await request(app).get('/api/portfolio/export').expect(200);

    expect(weirdgloop.getItemMapping).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLatestPrices).toHaveBeenCalledTimes(1);
    expect(weirdgloop.getLast90d).not.toHaveBeenCalled();
    expect(weirdgloop.getLatestEntries).not.toHaveBeenCalled();
  });
});
