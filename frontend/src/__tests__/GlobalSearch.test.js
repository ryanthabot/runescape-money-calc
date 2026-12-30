import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import Dashboard from '../components/Dashboard';
import GlobalSearch from '../components/GlobalSearch';
import Modal from '../components/Modal';
import { ThemeProvider } from '../context/ThemeContext';
import * as api from '../api';

// Every api function is stubbed through the helper (the shell reads the data
// status for its footer chip); this suite sets the one it drives.
vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderApp() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/']}>
        <Dashboard>
          <LocationProbe />
        </Dashboard>
      </MemoryRouter>
    </ThemeProvider>
  );
}
const THREE_GROUPS = {
  data: {
    query: 'whip',
    items: [{ id: 4151, name: 'Abyssal whip' }],
    methods: [{ id: 7, name: 'Whip method', skill: 'Combat', source: 'seed' }],
    guides: [{ id: 3, name: 'Whip guide' }]
  }
};

describe('GlobalSearch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    api.searchAll.mockResolvedValue(THREE_GROUPS);
  });

  it('opens on Ctrl+K and closes on Escape', async () => {
    const user = userEvent.setup();
    renderApp();

    expect(screen.queryByRole('dialog', { name: 'Global search' })).not.toBeInTheDocument();

    await user.keyboard('{Control>}k{/Control}');
    expect(screen.getByRole('dialog', { name: 'Global search' })).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Global search' })).not.toBeInTheDocument();
  });

  it('opens from the sidebar button and Escape returns focus to it', async () => {
    const user = userEvent.setup();
    renderApp();
    const trigger = screen.getByRole('button', { name: 'Quick find' });
    expect(trigger).toHaveTextContent('Ctrl K');

    await user.click(trigger);
    expect(screen.getByRole('combobox')).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Global search' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('a backdrop close returns focus to the trigger that opened it', async () => {
    const user = userEvent.setup();
    renderApp();
    const trigger = screen.getByRole('button', { name: 'Quick find' });
    await user.click(trigger);
    expect(screen.getByRole('combobox')).toHaveFocus();

    await user.click(
      screen.getByRole('dialog', { name: 'Global search' }).closest('.global-search-backdrop')
    );
    expect(screen.queryByRole('dialog', { name: 'Global search' })).not.toBeInTheDocument();
    // A real mousedown's default action would move focus onto the backdrop -
    // nowhere, so <body> - blurring the trigger the close just restored. It
    // must not: Tab then continues from the trigger, not from the top of the
    // document.
    expect(trigger).toHaveFocus();
  });

  it('debounces the query, groups the results and opens the highlighted one with the keyboard', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.keyboard('{Control>}k{/Control}');
    const combobox = screen.getByRole('combobox');

    await user.type(combobox, 'whip');
    // The debounce means nothing goes out on the keystroke itself.
    expect(api.searchAll).not.toHaveBeenCalled();
    await waitFor(() => expect(api.searchAll).toHaveBeenCalledWith('whip'));

    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('Abyssal whip'),
      expect.stringContaining('Whip method'),
      expect.stringContaining('Whip guide')
    ]);
    expect(screen.getByRole('group', { name: 'Items' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Methods' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Guides' })).toBeInTheDocument();
    expect(screen.getByText('Combat · Built-in')).toBeInTheDocument();

    // Combobox semantics: the first option is active and referenced by the input.
    expect(combobox).toHaveAttribute('aria-expanded', 'true');
    expect(combobox).toHaveAttribute('aria-controls', 'global-search-listbox');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(combobox).toHaveAttribute('aria-activedescendant', options[0].id);

    await user.keyboard('{ArrowDown}');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(combobox).toHaveAttribute('aria-activedescendant', options[1].id);

    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog', { name: 'Global search' })).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/methods?method=7');
  });

  it('navigates to the item and guide deep links too', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.keyboard('{Control>}k{/Control}');
    await user.type(screen.getByRole('combobox'), 'whip');
    await screen.findAllByRole('option');
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('location')).toHaveTextContent('/search?item=4151');

    api.searchAll.mockClear();
    await user.keyboard('{Control>}k{/Control}');
    await user.type(screen.getByRole('combobox'), 'whip');
    const options = await screen.findAllByRole('option');
    await user.keyboard('{ArrowUp}'); // wraps to the last option: the guide
    expect(options[options.length - 1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('location')).toHaveTextContent('/guides?guide=3');
  });

  it('cycles Tab focus between the input and the result options inside the dialog', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.keyboard('{Control>}k{/Control}');
    const combobox = screen.getByRole('combobox');
    await user.type(combobox, 'whip');
    const options = await screen.findAllByRole('option');

    // Tab from the input reaches the active result instead of doing nothing.
    await user.tab();
    expect(options[0]).toHaveFocus();

    // Then it walks the options in list order.
    await user.tab();
    expect(options[1]).toHaveFocus();
    await user.tab();
    expect(options[2]).toHaveFocus();

    // From the last option it wraps back to the input.
    await user.tab();
    expect(combobox).toHaveFocus();

    // Shift+Tab reverses: input -> last option -> previous option.
    await user.tab({ shift: true });
    expect(options[2]).toHaveFocus();
    await user.tab({ shift: true });
    expect(options[1]).toHaveFocus();
  });

  it('sends Tab from the input to the active option, not always the first', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.keyboard('{Control>}k{/Control}');
    const combobox = screen.getByRole('combobox');
    await user.type(combobox, 'whip');
    const options = await screen.findAllByRole('option');

    await user.keyboard('{ArrowDown}');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');

    await user.tab();
    expect(options[1]).toHaveFocus();
  });

  it('badges an item that matched by a nickname and leaves a name match plain', async () => {
    api.searchAll.mockResolvedValue({
      data: {
        query: 'whip',
        items: [
          { id: 4151, name: 'Abyssal whip', matched_by: 'name' },
          { id: 11698, name: 'Saradomin godsword', matched_by: 'nickname' }
        ],
        methods: [],
        guides: []
      }
    });
    const user = userEvent.setup();
    renderApp();
    await user.keyboard('{Control>}k{/Control}');
    await user.type(screen.getByRole('combobox'), 'whip');
    const options = await screen.findAllByRole('option');

    // The nickname match wears the badge, and the badge is part of the
    // option's name (its visible text, as words).
    expect(within(options[0]).queryByText('Nickname')).toBeNull();
    const badge = within(options[1]).getByText('Nickname');
    expect(badge).toHaveClass('rs-badge');
    expect(
      screen.getByRole('option', { name: /^Saradomin godsword\s*Nickname$/ })
    ).toBe(options[1]);
    // The badge sits beside the name; the other groups' meta stays its own.
    expect(within(options[1]).queryByText(/Built-in/)).toBeNull();
  });

  it('ignores a stale response that resolves after a newer one', async () => {
    const user = userEvent.setup();
    let resolveFirst;
    let resolveSecond;
    api.searchAll
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    renderApp();
    await user.keyboard('{Control>}k{/Control}');
    const combobox = screen.getByRole('combobox');

    await user.type(combobox, 'a');
    await waitFor(() => expect(api.searchAll).toHaveBeenCalledTimes(1));
    await user.type(combobox, 'b');
    await waitFor(() => expect(api.searchAll).toHaveBeenCalledTimes(2));

    resolveSecond({
      data: { query: 'ab', items: [{ id: 2, name: 'Newer result' }], methods: [], guides: [] }
    });
    expect(await screen.findByRole('option', { name: 'Newer result' })).toBeInTheDocument();

    // The older request lands late; it must not replace the newer results.
    resolveFirst({
      data: { query: 'a', items: [{ id: 1, name: 'Stale result' }], methods: [], guides: [] }
    });
    await waitFor(() => expect(screen.queryByText('Stale result')).not.toBeInTheDocument());
    expect(screen.getByRole('option', { name: 'Newer result' })).toBeInTheDocument();
  });

  it('does not open above a modal dialog, and works again once it closes', async () => {
    const user = userEvent.setup();
    function Harness() {
      const [dialogOpen, setDialogOpen] = useState(true);
      const [searchOpen, setSearchOpen] = useState(false);
      return (
        <MemoryRouter initialEntries={['/']}>
          {dialogOpen && (
            <Modal
              title="Trade item"
              onClose={() => setDialogOpen(false)}
              footer={(
                <button type="button" onClick={() => setDialogOpen(false)}>Cancel</button>
              )}
            >
              <p>Dialog body</p>
            </Modal>
          )}
          <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} />
        </MemoryRouter>
      );
    }
    render(<Harness />);

    expect(screen.getByRole('dialog', { name: 'Trade item' })).toBeInTheDocument();

    // The shortcut is ignored while a modal dialog owns the keyboard: the
    // palette must not pop above it. Both modifiers stay blocked.
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.queryByRole('dialog', { name: 'Global search' })).not.toBeInTheDocument();
    await user.keyboard('{Meta>}k{/Meta}');
    expect(screen.queryByRole('dialog', { name: 'Global search' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Trade item' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Trade item' })).not.toBeInTheDocument();

    // With no dialog open the shortcut opens the palette as usual.
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.getByRole('dialog', { name: 'Global search' })).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveFocus();

    // Pressed again over the open palette it closes it - a close, not a
    // toggle: the palette is gone and the opener never brought it back.
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.queryByRole('dialog', { name: 'Global search' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});
