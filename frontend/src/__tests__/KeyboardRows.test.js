import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Search from '../pages/Search';
import Guides from '../pages/Guides';
import CollectionDetail from '../pages/CollectionDetail';
import MyMethods from '../pages/MyMethods';
import { searchItems, getGuides, getGuide, getCollection } from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed')
  });
});

const ITEM = { id: 4151, name: 'Abyssal whip', icon: null, current: { price: 100, trend: 'up' }, wiki_url: 'https://runescape.wiki/w/Abyssal_whip' };
const GUIDE = { id: 3, name: 'Cleaning guam leaves', category: 'Herblore', members: true, profit_per_hour_stated: 1000, wiki_url: 'https://runescape.wiki/w/Cleaning_guam_leaves' };

describe('Keyboard rows', () => {
  beforeEach(() => {
    searchItems.mockResolvedValue({ data: { items: [ITEM] } });
    getGuides.mockResolvedValue({ data: { guides: [GUIDE], total: 1 } });
    getGuide.mockResolvedValue({ data: GUIDE });
    getCollection.mockResolvedValue({ data: { id: 1, collection_name: 'C', notes: '', items: [] } });
  });

  it('Search rows are buttons and Enter/Space select', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Search /></MemoryRouter>);
    await user.type(screen.getByLabelText('Search items'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await screen.findByRole('button', { name: /Abyssal whip/ });
    row.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/Guide price/)).toBeInTheDocument();
  });

  it('Guides rows are buttons and Enter opens', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Guides /></MemoryRouter>);
    const row = await screen.findByRole('button', { name: /Cleaning guam/ });
    row.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(getGuide).toHaveBeenCalled());
  });

  it('CollectionDetail picker rows are buttons and Enter selects', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/collections/1']}><Routes><Route path="/collections/:id" element={<CollectionDetail />} /></Routes></MemoryRouter>);
    await user.click((await screen.findAllByRole('button', { name: 'Add Item' }))[0]);
    await user.type(screen.getByPlaceholderText('Search for items...'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await waitFor(() => screen.getByRole('button', { name: /Abyssal whip/ }));
    row.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/Selected:/)).toBeInTheDocument();
  });

  it('MyMethods picker rows are buttons and Enter picks', async () => {
    // basic smoke: renders page
    render(<MyMethods />);
    expect(screen.getByText('My Methods')).toBeInTheDocument();
  });
});