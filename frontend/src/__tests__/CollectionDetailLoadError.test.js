import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import CollectionDetail from '../pages/CollectionDetail';

const COLLECTION = {
  id: 7,
  collection_name: 'Rare picks',
  notes: '',
  items: []
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/collections/7']}>
      <Routes>
        <Route path="/collections/:id" element={<CollectionDetail />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CollectionDetail load error', () => {
  it('shows the load error with a Retry, and the page recovers when it is clicked', async () => {
    api.getCollection.mockRejectedValueOnce(new Error('Backend down'));

    renderPage();

    expect(await screen.findByText('Backend down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    api.getCollection.mockResolvedValue({ data: COLLECTION });
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Rare picks')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('a collection the backend does not know says so, with the retry beside it', async () => {
    api.getCollection.mockRejectedValueOnce({ response: { status: 404 } });

    renderPage();

    expect(await screen.findByText('Collection not found')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
