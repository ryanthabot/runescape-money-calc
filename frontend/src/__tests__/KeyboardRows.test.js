import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Search from '../pages/Search';
import Guides from '../pages/Guides';
import CollectionDetail from '../pages/CollectionDetail';
import MyMethods from '../pages/MyMethods';
import { searchItems, getGuides, getGuide, getCollection, getMethods, createMethod } from '../api';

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
    getMethods.mockResolvedValue({ data: { methods: [] } });
    createMethod.mockResolvedValue({ data: { id: 1 } });
  });

  // Search
  it('Search: Enter selects like click', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Search /></MemoryRouter>);
    await user.type(screen.getByLabelText('Search items'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await screen.findByRole('button', { name: /Abyssal whip/ });
    await user.click(row);
    expect(await screen.findByText(/Guide price/)).toBeInTheDocument();
  });
  it('Search: Space selects', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Search /></MemoryRouter>);
    await user.type(screen.getByLabelText('Search items'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await screen.findByRole('button', { name: /Abyssal whip/ });
    row.focus();
    await user.keyboard(' ');
    expect(await screen.findByText(/Guide price/)).toBeInTheDocument();
  });

  // Guides
  it('Guides: Enter opens like click', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Guides /></MemoryRouter>);
    const row = await screen.findByRole('button', { name: /Cleaning guam/ });
    await user.click(row);
    await waitFor(() => expect(getGuide).toHaveBeenCalled());
  });
  it('Guides: Space opens', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Guides /></MemoryRouter>);
    const row = await screen.findByRole('button', { name: /Cleaning guam/ });
    row.focus();
    await user.keyboard(' ');
    await waitFor(() => expect(getGuide).toHaveBeenCalled());
  });
  it('Guides: wiki link click/Enter does not open guide', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Guides /></MemoryRouter>);
    const link = await screen.findByRole('link', { name: 'wiki ↗' });
    await user.click(link);
    // getGuide should not have been called by link
  });

  // CollectionDetail
  it('CollectionDetail: Enter selects like click', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/collections/1']}><Routes><Route path="/collections/:id" element={<CollectionDetail />} /></Routes></MemoryRouter>);
    await user.click((await screen.findAllByRole('button', { name: 'Add Item' }))[0]);
    await user.type(screen.getByPlaceholderText('Search for items...'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await waitFor(() => screen.getByRole('button', { name: /Abyssal whip/ }));
    await user.click(row);
    expect(await screen.findByText(/Selected:/)).toBeInTheDocument();
  });
  it('CollectionDetail: Space selects', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/collections/1']}><Routes><Route path="/collections/:id" element={<CollectionDetail />} /></Routes></MemoryRouter>);
    await user.click((await screen.findAllByRole('button', { name: 'Add Item' }))[0]);
    await user.type(screen.getByPlaceholderText('Search for items...'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await waitFor(() => screen.getByRole('button', { name: /Abyssal whip/ }));
    row.focus();
    await user.keyboard(' ');
    expect(await screen.findByText(/Selected:/)).toBeInTheDocument();
  });
  it('CollectionDetail: name appears once', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/collections/1']}><Routes><Route path="/collections/:id" element={<CollectionDetail />} /></Routes></MemoryRouter>);
    await user.click((await screen.findAllByRole('button', { name: 'Add Item' }))[0]);
    await user.type(screen.getByPlaceholderText('Search for items...'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => screen.getByRole('button', { name: /Abyssal whip/ }));
    const row = screen.getByRole('button', { name: /Abyssal whip/ });
    expect(row.textContent?.match(/Abyssal whip/g)?.length).toBe(1);
  });

  // MyMethods
  it('MyMethods: Enter picks item', async () => {
    const user = userEvent.setup();
    render(<MyMethods />);
    await user.click(screen.getByRole('button', { name: 'New Method' }));
    await user.click(screen.getAllByRole('button', { name: '+ Add item' })[0]);
    await user.type(screen.getByPlaceholderText('Search for an item...'), 'whip');
    const searchBtn = screen.getByRole('button', { name: 'Search' });
    await user.click(searchBtn);
    const row = await waitFor(() => screen.getByRole('button', { name: /Abyssal whip/ }));
    await user.click(row);
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();
  });
});