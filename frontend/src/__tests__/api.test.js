import { describe, it, expect, vi, beforeEach } from 'vitest';

// The api module builds its axios instance at import time; mock the instance
// so no request ever leaves the test.
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }));

vi.mock('axios', () => ({
  default: { create: vi.fn(() => http) }
}));

import {
  getItemDetail,
  getLivePrices,
  getMarketTable,
  getMarketTables,
  getOfferHint,
  getTrades,
  createTrade,
  updateTrade,
  deleteTrade,
  exportTrades,
  readOffer,
  ingestOffer
} from '../api';

describe('getItemDetail', () => {
  beforeEach(() => {
    http.get.mockReset();
    http.post.mockReset();
  });

  it('records the view only after the detail request succeeded', async () => {
    const detail = { data: { id: 4151, name: 'Abyssal whip' } };
    http.get.mockResolvedValue(detail);
    http.post.mockResolvedValue({ data: { message: 'Item view recorded' } });

    const res = await getItemDetail(4151);

    expect(res).toBe(detail);
    expect(http.get).toHaveBeenCalledWith('/api/search/4151');
    expect(http.post).toHaveBeenCalledWith('/api/frequent_items/4151/view');
    expect(http.get.mock.invocationCallOrder[0]).toBeLessThan(
      http.post.mock.invocationCallOrder[0]
    );
  });

  it('does not record the view when the detail request failed', async () => {
    http.get.mockRejectedValue(new Error('Item not found'));

    await expect(getItemDetail(999999)).rejects.toThrow('Item not found');
    expect(http.post).not.toHaveBeenCalled();
  });

  it('still returns the item when recording the view failed', async () => {
    const detail = { data: { id: 4151 } };
    http.get.mockResolvedValue(detail);
    http.post.mockRejectedValue(new Error('tracking failed'));

    await expect(getItemDetail(4151)).resolves.toBe(detail);
  });
});

describe('getLivePrices', () => {
  beforeEach(() => {
    http.get.mockReset();
  });

  it('hits /api/prices/live with ids joined', async () => {
    http.get.mockResolvedValue({ data: { prices: {} } });
    await getLivePrices([4151, 1513]);
    expect(http.get).toHaveBeenCalledWith('/api/prices/live', { params: { ids: '4151,1513' } });
  });
});

describe('the offer hint and the price tables', () => {
  beforeEach(() => {
    http.get.mockReset();
    http.get.mockResolvedValue({ data: {} });
  });

  it('asks for one item’s offer hint by query', async () => {
    await getOfferHint(4151);
    expect(http.get).toHaveBeenCalledWith('/api/market/offer_hint', { params: { itemId: 4151 } });
  });

  it('lists the price tables, and asks for one by its id — encoded, since an id may carry a prefix — in chunks of 200', async () => {
    await getMarketTables();
    expect(http.get).toHaveBeenCalledWith('/api/market/tables');

    await getMarketTable('boss:nex');
    expect(http.get).toHaveBeenCalledWith('/api/market/tables/boss%3Anex', { params: { limit: 200, offset: 0 } });

    await getMarketTable(1, 200);
    expect(http.get).toHaveBeenCalledWith('/api/market/tables/1', { params: { limit: 200, offset: 200 } });
  });
});

// The trade log (backend/src/routes/trades.js): the Trades page's calls.
describe('the trade log calls', () => {
  beforeEach(() => {
    http.get.mockReset();
    http.post.mockReset();
    http.put.mockReset();
    http.delete.mockReset();
  });

  it('lists one bounded page with the filters and the page as query params', async () => {
    http.get.mockResolvedValue({ data: { count: 0, trades: [], non_iso_count: 0 } });
    await getTrades({ api_item_id: 4151, from: '2026-12-01', to: '2026-12-20', limit: 200, offset: 0 });
    expect(http.get).toHaveBeenCalledWith('/api/trades', {
      params: { api_item_id: 4151, from: '2026-12-01', to: '2026-12-20', limit: 200, offset: 0 }
    });
  });

  it('reads the CSV export as a Blob, with the same filters and no page', async () => {
    const blob = new Blob(['id\n'], { type: 'text/csv' });
    http.get.mockResolvedValue({ data: blob, headers: { 'x-trades-excluded-non-iso': '0' } });
    const res = await exportTrades({ api_item_id: 4151, from: '2026-12-01' });
    expect(http.get).toHaveBeenCalledWith('/api/trades/export', {
      params: { api_item_id: 4151, from: '2026-12-01' },
      responseType: 'blob'
    });
    expect(res.data).toBe(blob);
    expect(res.headers['x-trades-excluded-non-iso']).toBe('0');
  });

  it('records, updates and deletes a trade on its own route', async () => {
    http.post.mockResolvedValue({ data: {} });
    http.put.mockResolvedValue({ data: {} });
    http.delete.mockResolvedValue({ data: {} });
    await createTrade({ item_name: 'Coal', api_item_id: 453, direction: 'buy', price_each: 100 });
    await updateTrade(7, { note: 'flipped' });
    await deleteTrade(7);
    expect(http.post).toHaveBeenCalledWith('/api/trades', expect.objectContaining({ api_item_id: 453 }));
    expect(http.put).toHaveBeenCalledWith('/api/trades/7', { note: 'flipped' });
    expect(http.delete).toHaveBeenCalledWith('/api/trades/7');
  });
});

// The offer reader's two calls (issue #1355): the crop the player confirmed
// is the only bytes the flow ever sends, as image/png to the parse half; the
// confirmed fields go to the ingest that records once.
describe('the offer reader calls', () => {
  beforeEach(() => {
    http.post.mockReset();
    http.post.mockResolvedValue({ data: {} });
  });

  it('posts one crop Blob as image/png, and nothing else, to /api/trades/offer-reader', async () => {
    const crop = new Blob(['crop'], { type: 'image/png' });
    await readOffer(crop);
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post).toHaveBeenCalledWith('/api/trades/offer-reader', crop, {
      headers: { 'Content-Type': 'image/png' }
    });
  });

  it('posts the confirmed fields, with offer_placed_at, to /api/trades/ingest', async () => {
    await ingestOffer({
      api_item_id: '4151',
      item_name: 'Abyssal whip',
      direction: 'sell',
      quantity: 5,
      price_each: 137000000,
      offer_placed_at: '2026-12-28T10:15:00'
    });
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post).toHaveBeenCalledWith(
      '/api/trades/ingest',
      expect.objectContaining({ offer_placed_at: '2026-12-28T10:15:00' })
    );
  });
});
