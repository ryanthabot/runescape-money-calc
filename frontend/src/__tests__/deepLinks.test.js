import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api');

import Search from '../pages/Search';
import Methods from '../pages/Methods';
import Guides from '../pages/Guides';

const ITEM = {
  id: 4151,
  name: 'Abyssal whip',
  description: 'A weapon from the abyss.',
  members: true,
  icon: null,
  wiki_url: 'https://runescape.wiki/w/Abyssal%20whip',
  current: { price: 100, trend: 'neutral' },
  highAlch: 1,
  lowAlch: 0,
  buyLimit: 1
};

const METHOD = {
  id: 7,
  name: 'Steel bars',
  skill: 'Smithing',
  source: 'seed',
  inputs: [],
  outputs: [],
  requirements: []
};

const GUIDE = {
  id: 3,
  name: 'Cleaning guam leaves',
  category: 'Herblore',
  members: false,
  profit_per_hour_stated: 1000,
  requirements: [],
  description: 'Clean grimy guam herbs.'
};

function renderAt(path, ui) {
  return render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  // Pages surface backend messages through this helper; the auto-mock would
  // otherwise return undefined for every error.
  api.getApiErrorMessage.mockImplementation(
    (err, fallback) => err?.response?.data?.error?.message || err?.message || fallback
  );
  api.getMethodsHarvestStatus.mockResolvedValue({ data: { status: 'idle' } });
  api.getGuidesSyncStatus.mockResolvedValue({ data: { status: 'idle' } });
  // The item page renders the live prices panel; keep its request resolved.
  api.getLivePrices.mockResolvedValue({ data: { prices: {} } });
  api.getMethods.mockResolvedValue({ data: { methods: [METHOD], total: 1 } });
  api.getGuides.mockResolvedValue({ data: { guides: [GUIDE], total: 1 } });
});

describe('deep links', () => {
  it('/search?item= selects the item', async () => {
    api.getSearchItem.mockResolvedValue({ data: ITEM });
    renderAt('/search?item=4151', <Search />);

    expect(await screen.findByRole('heading', { name: 'Abyssal whip' })).toBeInTheDocument();
    expect(api.getSearchItem).toHaveBeenCalledWith(4151);
  });

  it('/search?item= reports an unknown item and keeps the page', async () => {
    api.getSearchItem.mockRejectedValue({
      response: { data: { error: { message: 'Item not found' } } }
    });
    renderAt('/search?item=999', <Search />);

    expect(await screen.findByText('Item not found')).toBeInTheDocument();
    expect(screen.getByLabelText('Search items')).toBeInTheDocument();
  });

  it('/methods?method= opens the method as the active tab', async () => {
    api.getMethod.mockResolvedValue({ data: { method: METHOD } });
    renderAt('/methods?method=7', <Methods />);

    expect(await screen.findByRole('heading', { name: 'Steel bars' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Steel bars/ })).toHaveAttribute('aria-selected', 'true');
    expect(api.getMethod).toHaveBeenCalledWith(7);
  });

  it('/methods?method= reports an unknown method and keeps the page', async () => {
    api.getMethod.mockRejectedValue({
      response: { data: { error: { message: 'Method not found' } } }
    });
    renderAt('/methods?method=999', <Methods />);

    expect(await screen.findByText('Method not found')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Methods' })).toBeInTheDocument();
  });

  it('/guides?guide= opens the guide', async () => {
    api.getGuide.mockResolvedValue({ data: GUIDE });
    renderAt('/guides?guide=3', <Guides />);

    expect(await screen.findByRole('heading', { name: 'Cleaning guam leaves' })).toBeInTheDocument();
    expect(api.getGuide).toHaveBeenCalledWith(3);
  });

  it('/guides?guide= reports an unknown guide and keeps the page', async () => {
    api.getGuide.mockRejectedValue({
      response: { data: { error: { message: 'Guide not found' } } }
    });
    renderAt('/guides?guide=999', <Guides />);

    expect(await screen.findByText('Guide not found')).toBeInTheDocument();
    expect(screen.getByLabelText('Search guides')).toBeInTheDocument();
  });
});
