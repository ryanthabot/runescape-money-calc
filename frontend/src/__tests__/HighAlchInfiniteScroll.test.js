// Infinite scroll: while the sentinel stays visible, the next chunk is
// requested, and the list stops once it has everything the server reports.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import * as api from '../api';

vi.mock('../api');

import HighAlch from '../pages/HighAlch';

class FakeObserver {
  static instances = [];
  constructor(callback) {
    this.callback = callback;
    FakeObserver.instances.push(this);
  }
  observe() {
    this.callback([{ isIntersecting: true }]);
  }
  disconnect() {}
}

const row = (id) => ({
  id,
  name: `Item ${id}`,
  icon: null,
  wiki_url: null,
  price: 100,
  highalch: 200,
  runeCost: 10,
  profit: 90,
  profitPct: 90,
  volume: 5,
  limit: 2,
  members: true
});

describe('HighAlch infinite scroll', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    FakeObserver.instances = [];
    globalThis.IntersectionObserver = FakeObserver;
  });
  afterEach(() => {
    delete globalThis.IntersectionObserver;
  });

  it('requests the next chunk while the sentinel is visible and stops at total', async () => {
    api.getAlch
      .mockResolvedValueOnce({
        data: { items: [row(1)], total: 2, natureRunePrice: 1, fireRunePrice: 1 }
      })
      .mockResolvedValueOnce({
        data: { items: [row(2)], total: 2, natureRunePrice: 1, fireRunePrice: 1 }
      });

    render(<HighAlch />);

    await screen.findByText('Item 1');
    await waitFor(() => expect(api.getAlch).toHaveBeenCalledTimes(2));
    expect(api.getAlch.mock.calls[1][0]).toMatchObject({ offset: 1 });
    await screen.findByText('Item 2');
    expect(api.getAlch).toHaveBeenCalledTimes(2);
  });
});
