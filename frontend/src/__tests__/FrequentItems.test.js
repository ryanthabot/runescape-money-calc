import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import FrequentItems from '../pages/FrequentItems';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('FrequentItems load error', () => {
  it('shows the load error with a Retry, and the page recovers when it is clicked', async () => {
    api.getFrequentItems.mockRejectedValueOnce(new Error('Database locked'));

    render(<FrequentItems />);

    expect(await screen.findByText('Database locked')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    api.getFrequentItems.mockResolvedValue({
      data: {
        items: [
          {
            id: 1,
            item_name: 'Abyssal whip',
            wiki_url: null,
            is_pinned: 0,
            last_searched: '2026-12-20T10:00:00.000Z',
            search_count: 3
          }
        ]
      }
    });
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Abyssal whip')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByText('Database locked')).not.toBeInTheDocument();
  });

  it('a failed load does not claim there are no frequent items', async () => {
    api.getFrequentItems.mockRejectedValueOnce(new Error('Database locked'));

    render(<FrequentItems />);

    expect(await screen.findByText('Database locked')).toBeInTheDocument();
    expect(screen.queryByText('No frequently searched items yet')).not.toBeInTheDocument();
  });

  it('an empty load still shows the empty state', async () => {
    api.getFrequentItems.mockResolvedValue({ data: { items: [] } });

    render(<FrequentItems />);

    expect(await screen.findByText('No frequently searched items yet')).toBeInTheDocument();
  });

  it('a failed pin keeps its feedback line without a Retry', async () => {
    api.getFrequentItems.mockResolvedValue({
      data: {
        items: [
          {
            id: 1,
            item_name: 'Abyssal whip',
            wiki_url: null,
            is_pinned: 0,
            last_searched: '2026-12-20T10:00:00.000Z',
            search_count: 3
          }
        ]
      }
    });
    api.togglePin.mockRejectedValueOnce(new Error('nope'));

    render(<FrequentItems />);
    await screen.findByText('Abyssal whip');

    await userEvent.click(screen.getByRole('button', { name: 'Pin Abyssal whip' }));

    expect(await screen.findByText('nope')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });
});
