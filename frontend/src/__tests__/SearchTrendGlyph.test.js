import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Search from '../pages/Search';

beforeEach(() => {
  vi.clearAllMocks();
  api.searchItems.mockResolvedValue({
    data: { items: [
      { id: 1, name: 'Rune scimitar', current: { price: 1000, trend: 'up' } },
      { id: 2, name: 'Dragon dagger', current: { price: 2000, trend: 'down' } }
    ] }
  });
});

describe('Search row accessible name excludes trend glyph', () => {
  it('does not include the trend arrow in the row name', async () => {
    render(<MemoryRouter><Search /></MemoryRouter>);
    await userEvent.type(screen.getByLabelText('Search items'), 'rune');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    // The results are the shared table: each row's button is described by the
    // item it opens, and the row carries no trend glyph at all. The table
    // sorts by name, so a row is found by the item its button describes.
    const buttons = await screen.findAllByRole('button', { name: 'Open this item' });
    const opensItem = (name) =>
      buttons.find((button) => button.getAttribute('aria-describedby') === screen.getByText(name).closest('[id]').id);
    const upBtn = opensItem('Rune scimitar');
    const downBtn = opensItem('Dragon dagger');
    expect(upBtn).toBeDefined();
    expect(downBtn).toBeDefined();
    expect(upBtn).toHaveAccessibleDescription('Rune scimitar');
    expect(upBtn).not.toHaveAccessibleDescription(/↑|↓/);
    expect(downBtn).toHaveAccessibleDescription('Dragon dagger');
    expect(downBtn).not.toHaveAccessibleDescription(/↑|↓/);
    expect(screen.getByText('Rune scimitar').closest('article, tr')).not.toHaveTextContent(/↑|↓/);
    expect(screen.getByText('Dragon dagger').closest('article, tr')).not.toHaveTextContent(/↑|↓/);
  });
});