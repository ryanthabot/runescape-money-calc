import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import Guides from '../pages/Guides';
import { getGuides, getGuide, duplicateGuide, getApiErrorMessage } from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed')
  });
});

const GUIDE = { id: 7, name: 'Test guide', category: 'combat', members: true, profit_per_hour_stated: 1000, is_modified: false, origin: 'wiki' };
const DETAIL = { ...GUIDE, description: 'desc' };

describe('Guides action feedback role', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getGuides.mockResolvedValue({ data: { guides: [GUIDE], total: 1, categories: [] } });
    getGuide.mockResolvedValue({ data: DETAIL });
    duplicateGuide.mockResolvedValue({ data: { guide: { ...GUIDE, id: 8, name: 'Test guide (copy)', origin: 'copy' } } });
  });

  it('announces a successful duplicate with role=status', async () => {
    render(
      <MemoryRouter initialEntries={['/guides?guide=7']}>
        <Guides />
      </MemoryRouter>
    );
    const dup = await screen.findByRole('button', { name: 'Duplicate' });
    await userEvent.click(dup);
    await waitFor(() => expect(duplicateGuide).toHaveBeenCalled());
    const node = await screen.findByText(/Duplicated as/);
    expect(node).toHaveAttribute('role', 'status');
  });

  it('announces a failed duplicate with role=alert', async () => {
    duplicateGuide.mockRejectedValue(new Error('boom'));
    render(
      <MemoryRouter initialEntries={['/guides?guide=7']}>
        <Guides />
      </MemoryRouter>
    );
    const dup = await screen.findByRole('button', { name: 'Duplicate' });
    await userEvent.click(dup);
    await waitFor(() => expect(duplicateGuide).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  });
});