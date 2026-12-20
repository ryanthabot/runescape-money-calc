import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import * as api from '../api';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed')
  });
});

import Guides from '../pages/Guides';

const WIKI_URL = 'https://runescape.wiki/w/Money-making_guide/Cleaning_guam_leaves';
const REQ_URL = 'https://runescape.wiki/w/Herblore';

// The route's public guide shape (backend/src/routes/guides.js toPublicGuide).
function guide(overrides = {}) {
  return {
    id: 3,
    wiki_key: 'Money-making guide/Cleaning guam leaves',
    origin: 'wiki',
    parent_id: null,
    name: 'Cleaning guam leaves',
    category: 'Herblore',
    members: false,
    profit_per_hour_stated: 1000,
    requirements: [
      { type: 'skill', label: 'Herblore 3', wiki: { title: 'Herblore', page_id: 2, url: REQ_URL } },
      { type: 'item', label: 'Grimy guam leaf', wiki: null }
    ],
    description: 'Clean grimy guam herbs.',
    wiki_url: WIKI_URL,
    wiki_fetched_at: '2026-12-18T10:00:00Z',
    is_modified: false,
    created_at: '2026-12-18 10:00:00',
    updated_at: '2026-12-18 10:00:00',
    ...overrides
  };
}

const GUIDES = [
  guide(),
  guide({ id: 4, name: 'Making leather', category: 'Processing', members: true, profit_per_hour_stated: 1480000 }),
  guide({ id: 5, name: 'Mystery row', category: null, members: null, profit_per_hour_stated: null, wiki_url: null })
];

const page = (guides, total = guides.length) => ({ data: { guides, total, limit: 20, offset: 0 } });
const IDLE_SYNC = { data: { status: 'idle', synced: 0, total: 0, errors: 0, last_sync: null } };

// Says where the router is, so a test can read the address the page writes.
function LocationProbe() {
  const location = useLocation();
  return <span data-testid="search">{location.search}</span>;
}

// The page reads the app layout (Ledger: the table arrangement, so a row's
// cells are there). Outside the shell it has no data status to compare with.
function renderGuides(initialEntry = '/guides') {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <LayoutProvider>
        <LocationProbe />
        <Guides />
      </LayoutProvider>
    </MemoryRouter>
  );
}

const openButtons = () => screen.findAllByRole('button', { name: 'Open this guide' });
const lastCall = (mock) => mock.mock.calls[mock.mock.calls.length - 1][0];
const search = () => screen.getByTestId('search').textContent;
const detail = () => document.querySelector('.guide-detail');

describe('Guides page header and list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getGuidesSyncStatus.mockResolvedValue(IDLE_SYNC);
    api.getGuides.mockResolvedValue(page(GUIDES));
  });

  it("is the direction's page header: the title, the wiki attribution line, a one-line subtitle, the sync chip and the count", async () => {
    api.getGuidesSyncStatus.mockResolvedValue({ data: { status: 'done', last_sync: new Date().toISOString() } });
    renderGuides();
    const title = await screen.findByRole('heading', { level: 2, name: 'Guides' });
    const header = title.closest('.page-header');
    expect(within(header).getByText('Data from the RuneScape Wiki')).toHaveClass('wiki-attribution');
    expect(
      within(header).getByText("The RuneScape Wiki's money-making guides, with the profit each states an hour.")
    ).toHaveClass('page-lede');
    expect(within(header).getByText('Wiki guides').closest('.rs-data-status')).toHaveAttribute('data-state', 'live');
    await openButtons();
    expect(within(header).getByText('3 money-making guides')).toHaveAttribute('aria-live', 'polite');
    // The sync is the header's one action while there are guides to read.
    expect(within(header).getByRole('button', { name: 'Sync from wiki' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Sync from wiki' })).toHaveLength(1);
  });

  it('lists the guides on the shared table: the stated figure as the wiki’s, the em dash where it states none, and what the player did as badges', async () => {
    const { container } = renderGuides();
    const buttons = await openButtons();
    expect(buttons).toHaveLength(3);
    const row = (name) => [...container.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes(name));

    // The name is the wiki link; the category rides beside it.
    const nameLink = within(row('Cleaning guam leaves')).getByRole('link', { name: 'Cleaning guam leaves' });
    expect(nameLink).toHaveAttribute('href', WIKI_URL);
    expect(nameLink).toHaveClass('wiki-link');
    expect(within(row('Cleaning guam leaves')).getByText('Herblore')).toHaveClass('rs-badge--neutral');
    expect(within(row('Cleaning guam leaves')).getByText('1k')).toHaveClass('rs-money');
    expect(within(row('Cleaning guam leaves')).queryByText('1,000')).toBeNull();
    // Access is a fact in plain ink; unknown access is the em dash.
    expect(within(row('Cleaning guam leaves')).getByText('Free')).not.toHaveClass('rs-badge');
    expect(row('Mystery row').textContent).toContain('—');
    expect(row('Mystery row').querySelectorAll('a')).toHaveLength(0);

    // Edited says it differs from the wiki; a copy is the player's own.
    expect(within(row('Cleaning guam leaves')).queryByText('modified')).toBeNull();
    api.getGuides.mockResolvedValue(
      page([
        guide({ is_modified: true }),
        guide({ id: 6, name: 'My copy', origin: 'copy', parent_id: 3, wiki_key: null })
      ])
    );
    await userEvent.selectOptions(screen.getByLabelText('Order'), 'name');
    await screen.findByText('My copy');
    expect(screen.getByText('modified')).toHaveClass('rs-badge--warning');
    expect(screen.getByText('copy')).toHaveClass('rs-badge--gold');
  });

  it('opens the guide on the row’s button, names it in the address, and shows it in the reading pane', async () => {
    api.getGuide.mockResolvedValue({ data: guide() });
    renderGuides();
    const buttons = await openButtons();
    expect(screen.getByText('No guide selected')).toBeInTheDocument();
    expect(api.getGuide).not.toHaveBeenCalled();

    await userEvent.click(buttons[0]);
    await waitFor(() => expect(api.getGuide).toHaveBeenCalledWith(3));
    expect(search()).toBe('?guide=3');
    expect(screen.getByRole('row', { name: /Cleaning guam leaves/ })).toHaveAttribute('aria-current', 'true');
    const pane = detail();
    expect(pane).not.toBeNull();
    expect(within(pane).getByRole('heading', { name: 'Cleaning guam leaves' })).toHaveClass('detail-name');
    // The detail's header carries the wiki link, as an outline button, and
    // the age of this guide's own page.
    const header = pane.querySelector('.guide-header');
    expect(within(header).getByRole('link', { name: 'View on wiki' })).toHaveAttribute('href', WIKI_URL);
    expect(within(header).getByRole('link', { name: 'View on wiki' })).toHaveClass('ds-btn');
    expect(within(header).getByText('Wiki page').closest('.rs-data-status')).toBeInTheDocument();
    // The stated figure with its kind, the requirements as chips, the text.
    expect(within(pane).getByText('1,000 gp')).toHaveClass('rs-money');
    expect(within(pane).getByText('wiki-stated')).toHaveClass('rs-badge');
    expect(within(pane).getByRole('link', { name: 'Herblore 3' })).toHaveAttribute('href', REQ_URL);
    expect(within(pane).getByText('item · Grimy guam leaf').closest('.rs-badge')).toHaveClass('rs-badge--neutral');
    expect(within(pane).getByText('Clean grimy guam herbs.')).toBeInTheDocument();
  });

  it('opens the guide the address names, and says so when the address names none', async () => {
    api.getGuide.mockResolvedValue({ data: guide() });
    const first = renderGuides('/guides?guide=3');
    expect(await screen.findByRole('heading', { name: 'Cleaning guam leaves' })).toBeInTheDocument();
    expect(api.getGuide).toHaveBeenCalledWith(3);
    first.unmount();
    api.getGuide.mockClear();

    renderGuides('/guides?guide=abc');
    expect(await screen.findByText('Guide not found.')).toBeInTheDocument();
    expect(api.getGuide).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 2, name: 'Guides' })).toBeInTheDocument();
  });

  it('reads the guide that cannot be read as the red plate with Retry, keeping the page', async () => {
    api.getGuide.mockRejectedValue({ response: { status: 404 } });
    renderGuides('/guides?guide=999');
    const plate = await screen.findByRole('alert');
    expect(plate).toHaveTextContent('Failed to load guide.');
    expect(screen.getByLabelText('Search guides')).toBeInTheDocument();
    api.getGuide.mockResolvedValue({ data: guide({ id: 999 }) });
    await userEvent.click(within(plate).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Cleaning guam leaves' })).toBeInTheDocument();
  });

  it('with no guides yet, the empty state carries Sync from wiki and the reading pane waits', async () => {
    api.getGuides.mockResolvedValue(page([], 0));
    renderGuides();
    await screen.findByText('No guides yet');
    expect(screen.getAllByRole('button', { name: 'Sync from wiki' })).toHaveLength(1);
    expect(screen.queryByText('No guide selected')).toBeNull();
    expect(document.querySelector('.guides-content')).toHaveClass('is-list-only');
    // A read never starts a sync.
    expect(api.syncGuides).not.toHaveBeenCalled();
  });

  it('a failed read is the red plate with Retry, never "no guides"; filters that hide everything teach Clear filters', async () => {
    renderGuides();
    await openButtons();
    api.getGuides.mockResolvedValue(page([], 0));
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'Herblore');
    expect(api.getGuides).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'Herblore', offset: 0 }));
    expect(await screen.findByText('No guides match your search or filters')).toBeInTheDocument();
    expect(screen.getByText('0 guides match the current filters')).toHaveAttribute('aria-live', 'polite');
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(lastCall(api.getGuides).category).toBeUndefined();

    api.getGuides.mockRejectedValue({ response: { status: 502 } });
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'Herblore');
    const plate = await screen.findByRole('alert');
    expect(screen.queryByText('No guides match your search or filters')).toBeNull();
    api.getGuides.mockResolvedValue(page(GUIDES));
    await userEvent.click(within(plate).getByRole('button', { name: 'Retry' }));
    await openButtons();
  });

  it('offers the route’s two orders, as the toolbar’s one select, and sends the one chosen', async () => {
    renderGuides();
    await openButtons();
    expect(api.getGuides).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: 'profit_hr_stated', limit: 20, offset: 0 })
    );
    // The route takes no direction, so the table carries no sort controls.
    expect(screen.queryByRole('button', { name: /^Guide/ })).toBeNull();
    expect(screen.queryByText(/Click a column to sort/)).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Order'), 'name');
    expect(lastCall(api.getGuides)).toEqual(expect.objectContaining({ sort: 'name' }));
    expect(lastCall(api.getGuides).direction).toBeUndefined();
  });
});

describe('Guides actions on the open guide', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getGuidesSyncStatus.mockResolvedValue(IDLE_SYNC);
    api.getGuides.mockResolvedValue(page(GUIDES));
    api.getGuide.mockResolvedValue({ data: guide() });
  });

  it('Refresh from wiki reads the page again and says so; a failure is the alert', async () => {
    api.refreshGuide.mockResolvedValue({ data: { message: 'Guide refreshed from the wiki', guide: guide() } });
    renderGuides('/guides?guide=3');
    await screen.findByRole('heading', { name: 'Cleaning guam leaves' });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh from wiki' }));
    await waitFor(() => expect(api.refreshGuide).toHaveBeenCalledWith(3));
    expect(await screen.findByText('Guide refreshed from the wiki')).toHaveAttribute('role', 'status');

    api.refreshGuide.mockRejectedValue({ response: { status: 502 } });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh from wiki' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to refresh guide.');
  });

  it('Reset asks first and restores the wiki values', async () => {
    api.getGuide.mockResolvedValue({ data: guide({ is_modified: true }) });
    api.resetGuide.mockResolvedValue({ data: { guide: guide() } });
    renderGuides('/guides?guide=3');
    await screen.findByRole('button', { name: 'Reset to original' });
    await userEvent.click(screen.getByRole('button', { name: 'Reset to original' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('Your edits to this guide are discarded');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Reset guide' }));
    await waitFor(() => expect(api.resetGuide).toHaveBeenCalledWith(3));
    expect(await screen.findByText('Guide reset to its original wiki values.')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('button', { name: 'Reset to original' })).toBeNull();
  });

  it('Duplicate keeps the guide open, offers the copy, and the copy opens from the message', async () => {
    const copy = guide({ id: 8, name: 'Cleaning guam leaves (copy)', origin: 'copy', parent_id: 3 });
    api.duplicateGuide.mockResolvedValue({ data: { guide: copy } });
    api.getGuide.mockResolvedValue({ data: guide() });
    renderGuides('/guides?guide=3');
    await screen.findByRole('heading', { name: 'Cleaning guam leaves' });
    const reads = api.getGuides.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    await waitFor(() => expect(api.duplicateGuide).toHaveBeenCalledWith(3));
    const message = await screen.findByText(/Duplicated as/);
    expect(message).toHaveAttribute('role', 'status');
    // The list is read again so the copy joins it.
    await waitFor(() => expect(api.getGuides.mock.calls.length).toBe(reads + 1));
    api.getGuide.mockResolvedValue({ data: copy });
    await userEvent.click(within(message).getByRole('button', { name: 'Open copy' }));
    await waitFor(() => expect(api.getGuide).toHaveBeenLastCalledWith(8));
    expect(search()).toBe('?guide=8');
    expect(await screen.findByRole('heading', { name: 'Cleaning guam leaves (copy)' })).toBeInTheDocument();
    expect(screen.getByText('copy', { selector: '.guide-badges .rs-badge' })).toHaveClass('rs-badge--gold');
  });

  it('Delete is the confirm dialog’s, and clears the address with the copy', async () => {
    const copy = guide({ id: 8, name: 'A copy', origin: 'copy', parent_id: 3 });
    api.getGuide.mockResolvedValue({ data: copy });
    api.deleteGuide.mockResolvedValue({ data: { message: 'Guide deleted successfully', id: 8 } });
    renderGuides('/guides?guide=8');
    await screen.findByRole('button', { name: 'Delete' });
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('"A copy" will be permanently removed.');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete guide' }));
    await waitFor(() => expect(api.deleteGuide).toHaveBeenCalledWith(8));
    await waitFor(() => expect(search()).toBe(''));
    expect(screen.getByText('No guide selected')).toBeInTheDocument();
    expect(screen.getByText('2 money-making guides')).toBeInTheDocument();
  });
});

describe('Guides editor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getGuidesSyncStatus.mockResolvedValue(IDLE_SYNC);
    api.getGuides.mockResolvedValue(page(GUIDES));
    api.getGuide.mockResolvedValue({ data: guide() });
  });

  it('is the shared dialog over the form controls, and saves the edit: the profit from its short form, the requirements trimmed', async () => {
    api.updateGuide.mockResolvedValue({ data: { message: 'ok', guide: guide({ name: 'Cleaning herbs', profit_per_hour_stated: 1500000 }) } });
    renderGuides('/guides?guide=3');
    await screen.findByRole('heading', { name: 'Cleaning guam leaves' });
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit guide' });
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Cleaning guam leaves');
    expect(within(dialog).getByLabelText('Profit per hour (gp)')).toHaveValue('1,000');
    expect(within(dialog).getByText('wiki-stated')).toHaveClass('rs-badge');
    expect(within(dialog).getByLabelText('Description')).toHaveValue('Clean grimy guam herbs.');
    expect(within(dialog).getByRole('button', { name: 'Add requirement' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Requirement 1 type')).toHaveValue('skill');
    expect(within(dialog).getByLabelText('Requirement 1 label')).toHaveValue('Herblore 3');

    await userEvent.clear(within(dialog).getByLabelText('Name'));
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Cleaning herbs');
    await userEvent.clear(within(dialog).getByLabelText('Profit per hour (gp)'));
    await userEvent.type(within(dialog).getByLabelText('Profit per hour (gp)'), '1.5m');
    await userEvent.selectOptions(within(dialog).getByLabelText('Members'), 'true');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add requirement' }));
    await userEvent.type(within(dialog).getByLabelText('Requirement 3 type'), 'quest ');
    await userEvent.type(within(dialog).getByLabelText('Requirement 3 label'), ' Druidic Ritual');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(api.updateGuide).toHaveBeenCalledWith(3, {
      name: 'Cleaning herbs',
      category: 'Herblore',
      members: true,
      profit_per_hour_stated: 1500000,
      description: 'Clean grimy guam herbs.',
      requirements: [
        { type: 'skill', label: 'Herblore 3' },
        { type: 'item', label: 'Grimy guam leaf' },
        { type: 'quest', label: 'Druidic Ritual' }
      ]
    }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('Guide updated.')).toHaveAttribute('role', 'status');
    // The pane and the list card take the saved guide.
    expect(await screen.findByRole('heading', { name: 'Cleaning herbs' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Cleaning herbs/ })).toBeInTheDocument();
  });

  it('refuses an empty name in the field itself, and keeps the edit with the red plate inside the dialog when the save fails', async () => {
    renderGuides('/guides?guide=3');
    await screen.findByRole('heading', { name: 'Cleaning guam leaves' });
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit guide' });

    await userEvent.clear(within(dialog).getByLabelText('Name'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Name is required');
    expect(api.updateGuide).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByLabelText('Name'), 'Kept edit');
    api.updateGuide.mockRejectedValue({ response: { status: 502 } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Failed to update guide.');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Kept edit');
    expect(within(dialog).queryByRole('button', { name: 'Save changes' })).toBeInTheDocument();

    api.updateGuide.mockResolvedValue({ data: { guide: guide({ name: 'Kept edit' }) } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('heading', { name: 'Kept edit' })).toBeInTheDocument();
  });

  it('removes a requirement from its own button, and Cancel leaves the guide as it was', async () => {
    renderGuides('/guides?guide=3');
    await screen.findByRole('heading', { name: 'Cleaning guam leaves' });
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit guide' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove requirement 1' }));
    expect(within(dialog).queryByLabelText('Requirement 2 type')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.updateGuide).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Herblore 3' })).toBeInTheDocument();
  });
});
