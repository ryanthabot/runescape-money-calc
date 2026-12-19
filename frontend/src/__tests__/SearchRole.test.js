import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import Search from '../pages/Search';
import { getSearchItem, createSavedItem, getApiErrorMessage } from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed')
  });
});

describe('Search action feedback role', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSearchItem.mockResolvedValue({
      data: { id: 42, name: 'Rune scimitar', current: { price: 1000, trend: 'neutral' } }
    });
    createSavedItem.mockResolvedValue({ data: {} });
  });

  it('announces a successful save with role=status', async () => {
    render(
      <MemoryRouter initialEntries={['/search?item=42']}>
        <Search />
      </MemoryRouter>
    );
    await screen.findByText('Rune scimitar');
    const saveBtn = screen.getByRole('button', { name: 'Save Item' });
    await userEvent.click(saveBtn);
    await waitFor(() => expect(createSavedItem).toHaveBeenCalled());
    const node = screen.getByText('Item saved successfully!');
    expect(node).toHaveAttribute('role', 'status');
  });
});