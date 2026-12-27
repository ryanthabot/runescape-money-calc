import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Collections from '../pages/Collections';

function renderPage() {
  return render(
    <MemoryRouter>
      <Collections />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Collections load error', () => {
  it('shows the load error with a Retry, and the page recovers when it is clicked', async () => {
    api.getCollections.mockRejectedValueOnce(new Error('Database locked'));

    renderPage();

    expect(await screen.findByText('Database locked')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    api.getCollections.mockResolvedValue({
      data: { collections: [{ id: 3, collection_name: 'Gear set', item_count: 4 }] }
    });
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Gear set')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByText('Database locked')).not.toBeInTheDocument();
  });

  it('a failed load does not claim there are no collections', async () => {
    api.getCollections.mockRejectedValueOnce(new Error('Database locked'));

    renderPage();

    expect(await screen.findByText('Database locked')).toBeInTheDocument();
    expect(screen.queryByText('No collections yet')).not.toBeInTheDocument();
  });

  it('an empty load still shows the empty state', async () => {
    api.getCollections.mockResolvedValue({ data: { collections: [] } });

    renderPage();

    expect(await screen.findByText('No collections yet')).toBeInTheDocument();
  });

  it('a failed create keeps its feedback line without a Retry', async () => {
    api.getCollections.mockResolvedValue({ data: { collections: [] } });
    api.createCollection.mockRejectedValueOnce(new Error('nope'));

    renderPage();
    await screen.findByText('No collections yet');

    // The header button and the empty state's action both open the form.
    await userEvent.click(screen.getAllByRole('button', { name: 'Create Collection' })[0]);
    await userEvent.type(screen.getByPlaceholderText('Collection name'), 'Quest kit');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('nope')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });
});
