import { describe, it, expect, vi, beforeEach } from 'vitest';

// The api module builds its axios instance at import time; mock the instance
// so no request ever leaves the test.
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('axios', () => ({
  default: { create: vi.fn(() => http) }
}));

import { getItemDetail, getLivePrices } from '../api';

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
