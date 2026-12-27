import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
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

// The route re-uses the component between collections, so a test can walk
// the detail → detail move the way the page is written for.
function NavigateButton({ to }) {
  const navigate = useNavigate();
  return <button onClick={() => navigate(to)}>{`go to ${to}`}</button>;
}

function renderPage({ startAt = '/collections/7', navigateTo } = {}) {
  return render(
    <MemoryRouter initialEntries={[startAt]}>
      {navigateTo && <NavigateButton to={navigateTo} />}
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

  it('a collection the backend does not know says so, and leads back', async () => {
    api.getCollection.mockRejectedValueOnce({ response: { status: 404 } });

    renderPage();

    expect(await screen.findByText('Collection not found')).toBeInTheDocument();
    // A missing collection is not a failed request: the way back is the
    // action, and a Retry would only 404 again.
    expect(screen.getByRole('button', { name: 'Back to collections' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('a failed load on a route move replaces the collection already on screen', async () => {
    // The first collection loads; the one the route moves to does not.
    api.getCollection
      .mockResolvedValueOnce({ data: { ...COLLECTION, collection_name: 'First picks' } })
      .mockRejectedValueOnce(new Error('Backend down'));

    renderPage({ navigateTo: '/collections/8' });

    expect(await screen.findByText('First picks')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'go to /collections/8' }));

    // The failure is the error state with its Retry, and the previous
    // collection's title and rows are gone — never silent rows under the
    // new URL.
    expect(await screen.findByText('Backend down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('First picks')).not.toBeInTheDocument();
  });
});
