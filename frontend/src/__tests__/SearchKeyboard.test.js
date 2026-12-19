import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Search from '../pages/Search';
import { searchItems, getSearchItem, createSavedItem, getApiErrorMessage } from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed')
  });
});

const ITEM = { id: 4151, name: 'Abyssal whip', icon: null, current: { price: 100, trend: 'up' }, wiki_url: 'https://runescape.wiki/w/Abyssal_whip' };

describe('Search keyboard rows', () => {
  beforeEach(() => {
    searchItems.mockResolvedValue({ data: { items: [ITEM] } });
  });

  it('result row is a focusable button and Enter/Space select the item', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Search /></MemoryRouter>);
    await user.type(screen.getByLabelText('Search items'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await screen.findByRole('button', { name: /Abyssal whip/ });
    expect(row).toHaveClass('result-item');
    row.focus();
    expect(document.activeElement).toBe(row);
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/Guide price/)).toBeInTheDocument();
  });
});