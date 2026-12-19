import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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
    const upBtn = await screen.findByRole('button', { name: /Rune scimitar/ });
    expect(upBtn).not.toHaveAccessibleName(/↑/);
    const downBtn = await screen.findByRole('button', { name: /Dragon dagger/ });
    expect(downBtn).not.toHaveAccessibleName(/↓/);
  });
});