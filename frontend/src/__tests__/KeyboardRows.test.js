import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Search from '../pages/Search';
import Guides from '../pages/Guides';
import CollectionDetail from '../pages/CollectionDetail';
import MyMethods from '../pages/MyMethods';
import { LayoutProvider } from '../context/LayoutContext';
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

  // Search. The results are the shared table: a row's button ("Open this
  // item", described by the item it opens) is the keyboard way in, and what
  // it opens is the item's own page — the address names it and its facts are
  // on screen.
  async function searchWhip(user) {
    render(<MemoryRouter><Search /></MemoryRouter>);
    await user.type(screen.getByLabelText('Search items'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await screen.findByRole('button', { name: 'Open this item' });
    expect(row).toHaveAccessibleDescription('Abyssal whip');
    return row;
  }
  async function expectWhipPage() {
    expect(await screen.findByText(/Guide price/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Abyssal whip' })).toBeInTheDocument();
  }
  it('Search: Enter opens the item page like click', async () => {
    const user = userEvent.setup();
    const row = await searchWhip(user);
    row.focus();
    await user.keyboard('{Enter}');
    await expectWhipPage();
  });
  it('Search: Space opens the item page', async () => {
    const user = userEvent.setup();
    const row = await searchWhip(user);
    row.focus();
    await user.keyboard(' ');
    await expectWhipPage();
  });
  it('Search: click opens the item page', async () => {
    const user = userEvent.setup();
    const row = await searchWhip(user);
    await user.click(row);
    await expectWhipPage();
  });

  // Guides. The list is the shared table: a row's button ("Open this guide",
  // described by the guide it opens) is the keyboard way in, and the guide's
  // name is its wiki link, which opens the wiki page and not the guide.
  async function guideRow() {
    const row = await screen.findByRole('button', { name: 'Open this guide' });
    expect(row).toHaveAccessibleDescription('Cleaning guam leaves Herblore');
    return row;
  }
  it('Guides: Enter opens like click', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Guides /></MemoryRouter>);
    const row = await guideRow();
    row.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(getGuide).toHaveBeenCalled());
  });
  it('Guides: Space opens', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Guides /></MemoryRouter>);
    const row = await guideRow();
    row.focus();
    await user.keyboard(' ');
    await waitFor(() => expect(getGuide).toHaveBeenCalled());
  });
  it('Guides: click opens', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Guides /></MemoryRouter>);
    const row = await guideRow();
    await user.click(row);
    await waitFor(() => expect(getGuide).toHaveBeenCalled());
  });
  it('Guides: wiki link click/Enter does not open guide', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Guides /></MemoryRouter>);
    const link = await screen.findByRole('link', { name: 'Cleaning guam leaves' });
    getGuide.mockClear();
    await user.click(link);
    expect(getGuide).not.toHaveBeenCalled();
    link.focus();
    await user.keyboard('{Enter}');
    expect(getGuide).not.toHaveBeenCalled();
  });

  // CollectionDetail
  it('CollectionDetail: Enter selects like click', async () => {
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
  it('CollectionDetail: click selects', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/collections/1']}><Routes><Route path="/collections/:id" element={<CollectionDetail />} /></Routes></MemoryRouter>);
    await user.click((await screen.findAllByRole('button', { name: 'Add Item' }))[0]);
    await user.type(screen.getByPlaceholderText('Search for items...'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await waitFor(() => screen.getByRole('button', { name: /Abyssal whip/ }));
    await user.click(row);
    expect(await screen.findByText(/Selected:/)).toBeInTheDocument();
  });
  it('CollectionDetail: wiki link click does not select', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/collections/1']}><Routes><Route path="/collections/:id" element={<CollectionDetail />} /></Routes></MemoryRouter>);
    await user.click((await screen.findAllByRole('button', { name: 'Add Item' }))[0]);
    await user.type(screen.getByPlaceholderText('Search for items...'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => screen.getByRole('link', { name: 'wiki ↗' }));
    const link = screen.getByRole('link', { name: 'wiki ↗' });
    await user.click(link);
    expect(screen.queryByText(/Selected:/)).not.toBeInTheDocument();
  });
  it('CollectionDetail: name appears once', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/collections/1']}><Routes><Route path="/collections/:id" element={<CollectionDetail />} /></Routes></MemoryRouter>);
    await user.click((await screen.findAllByRole('button', { name: 'Add Item' }))[0]);
    await user.type(screen.getByPlaceholderText('Search for items...'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const row = await waitFor(() => screen.getByRole('button', { name: /Abyssal whip/ }));
    expect(row.textContent?.match(/Abyssal whip/g)?.length).toBe(1);
  });

  // MyMethods. The editor opens as a dialog and its picker is the shared
  // table, whose keyboard way into a row is that row's pick button, named
  // for what it does and described by the item.
  async function openMethodPicker(user) {
    render(
      <LayoutProvider>
        <MyMethods />
      </LayoutProvider>
    );
    await user.click(screen.getAllByRole('button', { name: 'New Method' })[0]);
    await screen.findByRole('dialog', { name: 'New Method' });
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    await user.type(screen.getByPlaceholderText('Search for an item…'), 'whip');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    return screen.findByRole('button', { name: 'Pick this item' });
  }

  it('MyMethods: Enter picks item', async () => {
    const user = userEvent.setup();
    const pick = await openMethodPicker(user);
    expect(pick).toHaveAccessibleDescription('Abyssal whip');
    pick.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Inputs (1)' })).toBeInTheDocument();
  });
  it('MyMethods: Space picks item', async () => {
    const user = userEvent.setup();
    const pick = await openMethodPicker(user);
    pick.focus();
    await user.keyboard(' ');
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();
  });
  it('MyMethods: click picks item', async () => {
    const user = userEvent.setup();
    await openMethodPicker(user);
    await user.click(screen.getByRole('row', { name: /Abyssal whip/ }));
    expect(screen.getByText('Abyssal whip')).toBeInTheDocument();
  });
});