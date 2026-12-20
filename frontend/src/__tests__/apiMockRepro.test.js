// Probe for issue #103: a test that stubs the api module wholesale only knows
// the api functions that existed when it was written. A page that mounts a
// child calling a newer function gets `undefined` back and throws.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Screener from '../pages/Screener';
import { LayoutProvider } from '../context/LayoutContext';

beforeEach(() => {
  vi.clearAllMocks();
  api.getMarketSummary.mockResolvedValue({
    data: { most_active: [], potential_deals: [], refresh: null, backfill: { state: null } }
  });
  api.getScreener.mockResolvedValue({ data: { items: [], total: 0, history_coverage: 0 } });
});

describe('api automock probe', () => {
  it('renders the Screener without stubbing every api function it calls', async () => {
    // getMarketIndexes and getMarketStatus are deliberately left unstubbed: the
    // bare automock answers them with undefined, as it did in
    // wikiRowLinks.test.js on 8208c98.
    render(
      <LayoutProvider>
        <Screener />
      </LayoutProvider>
    );
    expect(await screen.findByText('Market Screener')).toBeInTheDocument();
  });
});
