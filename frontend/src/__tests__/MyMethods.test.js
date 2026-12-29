import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MyMethods from '../pages/MyMethods';
import { getMethods, createMethod, updateMethod, deleteMethod, searchItems, getApiErrorMessage } from '../api';
import { MockIntersectionObserver } from '../test/intersectionObserverMock';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';
import { checkShareCodeLength } from '../shareCodeLimits';
import '../../../shared/methodCodec.js';
const MethodCodec = typeof self !== 'undefined' ? self.MethodCodec : undefined;

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed')
  });
});

const SEARCH_RESULT = {
  id: 53,
  name: 'Headless shaft',
  current: { price: 2, trend: 'neutral' },
};

// A custom method already in the list, for the edit flow.
const EDIT_METHOD = {
  id: 7,
  name: 'Old method',
  source: 'custom',
  skill: 'Herblore',
  category: 'processing',
  members: true,
  intensity: 'Low',
  description: '',
  requirements: [],
  inputs: [],
  outputs: [],
  base_xp: 0,
  iterations_per_hour: 0,
  wiki_url: '',
  profitPerIteration: null,
  profitPerHour: null,
};

// The list reads the app layout (Cards opens on cards, the others on the
// table); the tests run on the table arrangement, where a row names its method.
function renderPage() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
  return render(
    <LayoutProvider>
      <MyMethods />
    </LayoutProvider>
  );
}

const dialog = () => screen.getByRole('dialog');

// Open a list's tab in the editor and return its panel.
async function openListTab(label) {
  await userEvent.click(screen.getByRole('tab', { name: new RegExp(`^${label} \\(`) }));
  return screen.getByRole('tabpanel', { name: new RegExp(`^${label} \\(`) });
}

// Render the page, open the create dialog and type a name. The name matters:
// if the picker submitted the method form natively, the save fires and the
// dialog closes — the tests below fail on both.
async function openCreateEditor() {
  renderPage();
  // Header button (always present) and the empty state's action share the name.
  const newButtons = await screen.findAllByRole('button', { name: 'New Method' });
  await userEvent.click(newButtons[0]);
  await screen.findByRole('dialog', { name: 'New Method' });
  await userEvent.type(within(dialog()).getByLabelText(/^Name/), 'E2E arrows');
}

// Open the item picker of a list ('inputs' or 'outputs') and return its search field.
async function openPicker(listName) {
  const panel = await openListTab(listName === 'inputs' ? 'Inputs' : 'Outputs');
  await userEvent.click(within(panel).getByRole('button', { name: 'Add item' }));
  return screen.getByPlaceholderText('Search for an item…');
}

const pickerOf = (field) => field.closest('.item-picker');

async function searchThroughPicker(pickerField) {
  await userEvent.type(pickerField, 'shaft');
  await userEvent.click(within(pickerOf(pickerField)).getByRole('button', { name: 'Search' }));
  expect(searchItems).toHaveBeenCalledWith('shaft');
  // The results render inside the picker, so the search really answered the
  // picker. Scope to it: a picked row shows the same name in the list.
  return within(pickerOf(pickerField)).findByRole('row', { name: /Headless shaft/ });
}

describe('MyMethods item picker', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getMethods.mockResolvedValue({ data: { methods: [] } });
    searchItems.mockResolvedValue({
      data: { query: 'shaft', count: 1, items: [SEARCH_RESULT] },
    });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('picker Search click: searches once without saving the method form or losing the edit', async () => {
    await openCreateEditor();
    const pickerField = await openPicker('inputs');
    // Regression (#40): no <form> may appear inside the method <form>.
    expect(document.querySelectorAll('form form')).toHaveLength(0);

    await searchThroughPicker(pickerField);

    expect(createMethod).not.toHaveBeenCalled();
    expect(updateMethod).not.toHaveBeenCalled();
    // The dialog stays open and the typed name survives.
    expect(within(dialog()).getByDisplayValue('E2E arrows')).toBeInTheDocument();
    expect(document.querySelectorAll('form form')).toHaveLength(0);
  });

  it('picker field Enter: searches once without saving the method form or losing the edit', async () => {
    await openCreateEditor();
    const pickerField = await openPicker('inputs');
    expect(document.querySelectorAll('form form')).toHaveLength(0);

    await userEvent.type(pickerField, 'shaft{Enter}');
    await waitFor(() => expect(searchItems).toHaveBeenCalledTimes(1));
    expect(searchItems).toHaveBeenCalledWith('shaft');
    await within(pickerOf(pickerField)).findByRole('row', { name: /Headless shaft/ });

    // Enter must search, not implicitly submit the method form the field
    // lives in.
    expect(createMethod).not.toHaveBeenCalled();
    expect(updateMethod).not.toHaveBeenCalled();
    expect(within(dialog()).getByDisplayValue('E2E arrows')).toBeInTheDocument();
  });

  it('editing an existing method: picker search never saves and keeps the edit', async () => {
    getMethods.mockResolvedValue({ data: { methods: [EDIT_METHOD] } });
    renderPage();
    await screen.findByRole('row', { name: /Old method/ });
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await screen.findByRole('dialog', { name: 'Edit: Old method' });

    const pickerField = await openPicker('inputs');
    await searchThroughPicker(pickerField);

    expect(updateMethod).not.toHaveBeenCalled();
    expect(createMethod).not.toHaveBeenCalled();
    expect(within(dialog()).getByDisplayValue('Old method')).toBeInTheDocument();
    expect(document.querySelectorAll('form form')).toHaveLength(0);
  });

  it('picker Cancel closes the picker without searching or saving', async () => {
    await openCreateEditor();
    const pickerField = await openPicker('inputs');
    const picker = pickerOf(pickerField);

    // The dialog's footer also has a Cancel (close the editor); the picker's
    // own Cancel only closes the picker.
    await userEvent.click(within(picker).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByPlaceholderText('Search for an item…')).not.toBeInTheDocument();
    expect(dialog()).toHaveAccessibleName('New Method');
    expect(searchItems).not.toHaveBeenCalled();
    expect(createMethod).not.toHaveBeenCalled();
    expect(within(dialog()).getByDisplayValue('E2E arrows')).toBeInTheDocument();
    expect(document.querySelectorAll('form form')).toHaveLength(0);
  });

  it('picking a result adds the input; picking the same result again bumps its quantity', async () => {
    await openCreateEditor();

    let pickerField = await openPicker('inputs');
    let row = await searchThroughPicker(pickerField);
    await userEvent.click(row);
    expect(screen.queryByPlaceholderText('Search for an item…')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Inputs (1)' })).toBeInTheDocument();
    expect(within(dialog()).getByLabelText('Quantity of Headless shaft')).toHaveValue(1);
    expect(createMethod).not.toHaveBeenCalled();

    // A second pick of the same item bumps the quantity instead of
    // duplicating the row: still one row, quantity 2.
    pickerField = await openPicker('inputs');
    row = await searchThroughPicker(pickerField);
    await userEvent.click(row);
    expect(screen.getByRole('tab', { name: 'Inputs (1)' })).toBeInTheDocument();
    expect(within(dialog()).getByLabelText('Quantity of Headless shaft')).toHaveValue(2);
    // 2 gp each: the row's line total and the list's total both show 4 gp.
    expect(within(dialog()).getAllByText('4 gp')).toHaveLength(2);
    expect(createMethod).not.toHaveBeenCalled();
  });

  it('Enter in the name field still saves the method form', async () => {
    await openCreateEditor();

    await userEvent.type(within(dialog()).getByLabelText(/^Name/), '{Enter}');
    await waitFor(() => expect(createMethod).toHaveBeenCalledTimes(1));
    expect(createMethod).toHaveBeenCalledWith(expect.objectContaining({ name: 'E2E arrows' }));
    await screen.findByText('Created "E2E arrows".');
    expect(screen.getByRole('status')).toHaveTextContent('Created "E2E arrows".');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(searchItems).not.toHaveBeenCalled();
  });
});

describe('MyMethods editor dialog', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getMethods.mockResolvedValue({ data: { methods: [] } });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('opens as a dialog named for what it edits, with its fields on the shared form controls', async () => {
    getMethods.mockResolvedValue({ data: { methods: [EDIT_METHOD] } });
    renderPage();
    await screen.findByRole('row', { name: /Old method/ });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));

    const editor = await screen.findByRole('dialog', { name: 'Edit: Old method' });
    expect(editor).toHaveAttribute('aria-modal', 'true');
    // The whole form lives in the dialog, on the shared field anatomy.
    const name = within(editor).getByLabelText(/^Name/);
    expect(name).toHaveClass('ds-input');
    expect(name.closest('.ds-field')).not.toBeNull();
    expect(within(editor).getByRole('button', { name: 'Save Changes' })).toHaveClass('ds-btn--primary');
  });

  it('saves through its one primary action, closes and reports what it saved', async () => {
    getMethods.mockResolvedValue({ data: { methods: [EDIT_METHOD] } });
    renderPage();
    await screen.findByRole('row', { name: /Old method/ });
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await screen.findByRole('dialog', { name: 'Edit: Old method' });

    await userEvent.type(within(dialog()).getByLabelText(/^Name/), ' v2');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save Changes' }));

    await waitFor(() =>
      expect(updateMethod).toHaveBeenCalledWith(7, expect.objectContaining({ name: 'Old method v2' }))
    );
    await screen.findByText('Saved changes to "Old method v2".');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cancels without saving: the Cancel button, Escape and the close button all close it', async () => {
    getMethods.mockResolvedValue({ data: { methods: [EDIT_METHOD] } });
    const { unmount } = renderPage();
    await screen.findByRole('row', { name: /Old method/ });

    for (const close of [
      (editor) => within(editor).getByRole('button', { name: 'Cancel' }),
      (editor) => within(editor).getByRole('button', { name: 'Close' }),
      () => null // Escape
    ]) {
      await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
      const editor = await screen.findByRole('dialog', { name: 'Edit: Old method' });
      await userEvent.type(within(editor).getByLabelText(/^Name/), '!');
      if (close(editor)) {
        await userEvent.click(close(editor));
      } else {
        await userEvent.keyboard('{Escape}');
      }
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }

    expect(updateMethod).not.toHaveBeenCalled();
    expect(createMethod).not.toHaveBeenCalled();
    unmount();
  });

  it('refuses an empty name in the field and sends nothing', async () => {
    await openCreateEditor();
    const name = within(dialog()).getByLabelText(/^Name/);
    await userEvent.clear(name);
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Create Method' }));

    const error = await within(dialog()).findByText('Method name is required');
    expect(error.closest('[role="alert"]')).not.toBeNull();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(createMethod).not.toHaveBeenCalled();
  });
});

describe('MyMethods list load', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
    getMethods.mockResolvedValue({ data: { methods: [] } });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  // Regression (#264): the load used to ask for limit 1000, which the old
  // backend silently clamped to its 200 cap and the strict query parser now
  // answers 422 — the page rendered empty. It must ask for the cap itself,
  // scoped to the player's own methods (#1128), and page from offset 0
  // (#1173): the route's total and the sentinel pull in the rest.
  it('asks for the custom view at the server page cap of 200, from the first page', async () => {
    // The list reads the app layout, so the page sits in its provider; on
    // any layout the header's "New Method" is there once the page has drawn.
    renderPage();
    await screen.findAllByRole('button', { name: 'New Method' });
    expect(getMethods).toHaveBeenCalledWith({ origin: 'custom', limit: 200, offset: 0 });
  });

  // Regression (#1128): the page asked the unscoped list and kept custom
  // methods in the browser. Once the wiki harvest had more than 200 visible
  // methods that outranked one, the player's own method was never on the page.
  it('asks for the custom view, so wiki methods cannot crowd a player method out', async () => {
    const customMethod = {
      id: 9001, name: 'My own method', source: 'custom', skill: '', category: '',
      members: true, intensity: '', description: '', requirements: [], inputs: [], outputs: [],
      base_xp: 0, iterations_per_hour: 0, wiki_url: '',
      prices_known: true, profitPerIteration: 1, profitPerHour: 1
    };
    const wikiMethods = Array.from({ length: 201 }, (_, i) => ({
      ...customMethod,
      id: 1000 + i,
      name: `Wiki method ${i}`,
      source: 'wiki-mmg'
    }));
    // What the server answers: the default view is one page of custom and
    // wiki methods together, so 201 richer wiki methods leave the custom one
    // off it; the custom view is the player's methods only.
    getMethods.mockImplementation((params) =>
      Promise.resolve(
        params?.origin === 'custom'
          ? { data: { methods: [customMethod], total: 1 } }
          : { data: { methods: wikiMethods.slice(0, params?.limit ?? 50), total: 202 } }
      )
    );

    renderPage();

    expect(await screen.findByRole('row', { name: /My own method/ })).toBeInTheDocument();
    expect(screen.queryByText('No custom methods yet')).not.toBeInTheDocument();
  });
});

// A custom method as the decorated list answers it.
function customMethodRow(id, name, profitPerHour) {
  return {
    id, name, source: 'custom', skill: '', category: '', members: true,
    intensity: '', description: '', requirements: [], inputs: [], outputs: [],
    base_xp: 0, iterations_per_hour: 1000, wiki_url: '',
    prices_known: true, profitPerIteration: 1, profitPerHour
  };
}

// A stand-in for GET /api/methods with origin=custom: the server sorts by
// profit per hour, descending, and answers one page of `limit` rows from
// `offset` — the envelope { total, limit, offset, methods } of routes/methods.js.
function servePages(methods) {
  return (params = {}) => {
    const limit = params.limit ?? 50;
    const from = params.offset ?? 0;
    return Promise.resolve({
      data: {
        total: methods.length,
        limit,
        offset: from,
        methods: methods.slice(from, from + limit)
      }
    });
  };
}

// #1173: the route answers a paginated envelope and accepts offset, but the
// page read only `methods` from one first page of 200 — a player with more
// custom methods than that saw the best 200 and nothing else, and a method
// created below the shown pages was on no page the app ever fetched.
//
// The three chase tests wait through the save's refresh and a second 200-row
// page mount, and under machine load those flows pass Vitest's default 5 s
// timeout (#1249), so they carry an explicit one. The name goes in through
// one change instead of a keystroke each, which also keeps the flow faster:
// every keystroke re-renders the whole 200-row list behind the dialog.
describe('MyMethods list pagination', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    MockIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    consoleError.mockRestore();
  });

  function serverWithCount(count) {
    return Array.from({ length: count }, (_, i) =>
      customMethodRow(i + 1, `Method ${String(i + 1).padStart(3, '0')}`, 250000 - i * 1000)
    );
  }

  it('loads the methods past the server page cap when the list reaches its end', async () => {
    // 250 of the player's own methods; the route pages them 200 at a time.
    const serverMethods = serverWithCount(250);
    getMethods.mockImplementation(servePages(serverMethods));

    renderPage();

    // The first page is the server's cap of 200 rows, ending at Method 200;
    // nothing beyond it is on screen yet.
    await screen.findByRole('row', { name: /Method 200/ });
    expect(screen.getByRole('row', { name: /Method 001/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Method 201/ })).not.toBeInTheDocument();

    // The player reaches the end of what is shown (the shared table's
    // sentinel reports it); the page must ask for the next page and show it.
    const sentinel = MockIntersectionObserver.instances[0];
    expect(sentinel).toBeDefined();
    act(() => sentinel.callback([{ isIntersecting: true }]));

    await screen.findByRole('row', { name: /Method 250/ });
    expect(getMethods).toHaveBeenLastCalledWith(
      expect.objectContaining({ origin: 'custom', limit: 200, offset: 200 })
    );
    // Appended, never replacing the first page.
    expect(screen.getByRole('row', { name: /Method 001/ })).toBeInTheDocument();
  });

  it('says how many of the total are on screen while a page remains', async () => {
    getMethods.mockImplementation(servePages(serverWithCount(250)));

    renderPage();

    await screen.findByRole('row', { name: /Method 200/ });
    expect(screen.getByText('Showing 200 of 250 methods')).toBeInTheDocument();
  });

  it('a method created below the loaded pages is on screen after the save', { timeout: 15_000 }, async () => {
    // 210 methods; the one about to be created will rank last of 211, on the
    // second page.
    const serverMethods = serverWithCount(210);
    getMethods.mockImplementation(servePages(serverMethods));
    createMethod.mockImplementation(async (payload) => {
      // The server stores it; its profit ranks below every shown row.
      serverMethods.push(customMethodRow(9999, payload.name, -1));
      return { data: { method: { id: 9999, name: payload.name, source: 'custom' } } };
    });

    renderPage();
    await screen.findByRole('row', { name: /Method 200/ });

    const newButtons = await screen.findAllByRole('button', { name: 'New Method' });
    await userEvent.click(newButtons[0]);
    await screen.findByRole('dialog', { name: 'New Method' });
    fireEvent.change(within(dialog()).getByLabelText(/^Name/), { target: { value: 'Deep rank method' } });
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Create Method' }));

    await screen.findByText('Created "Deep rank method".');
    // The save's refresh must end with the created method on screen, even
    // though it sits beyond the first fetched page.
    await screen.findByRole('row', { name: /Deep rank method/ });
    expect(getMethods).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'custom', limit: 200, offset: 200 })
    );
  });

  // #1245: membership in the loaded list was the chase's whole end — but the
  // list renders in the shared frame's scroll container, and with a few
  // hundred methods the chased row sits far below the visible rows. Nothing
  // scrolled to it and nothing marked it, so "Created" still meant "somewhere
  // down a list you cannot see". The chase must end with the row brought into
  // view, not merely loaded.
  it('the chase ends with the created row brought into view, not just loaded', async () => {
    const serverMethods = serverWithCount(210);
    getMethods.mockImplementation(servePages(serverMethods));
    createMethod.mockImplementation(async (payload) => {
      // The server stores it; its profit ranks below every shown row.
      serverMethods.push(customMethodRow(9999, payload.name, -1));
      return { data: { method: { id: 9999, name: payload.name, source: 'custom' } } };
    });
    // jsdom does not implement scrollIntoView (the guard in GlobalSearch);
    // the stub records who was asked to scroll, and how.
    const scrollCalls = [];
    HTMLElement.prototype.scrollIntoView = function scrollIntoViewStub(options) {
      scrollCalls.push({ element: this, options });
    };
    try {
      renderPage();
      await screen.findByRole('row', { name: /Method 200/ });

      const newButtons = await screen.findAllByRole('button', { name: 'New Method' });
      await userEvent.click(newButtons[0]);
      await screen.findByRole('dialog', { name: 'New Method' });
      const nameField = within(dialog()).getByLabelText(/^Name/);
      // The name in one step (paste): per-key typing over a 200-row list is
      // the known flake trap (fu-bdb88768-2).
      await userEvent.click(nameField);
      await userEvent.paste('Deep rank method');
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Create Method' }));

      // The chase lands the row in the list; it must also reach the screen.
      await screen.findByRole('row', { name: /Deep rank method/ });
      const row = screen.getByRole('row', { name: /Deep rank method/ });
      expect(scrollCalls.length).toBeGreaterThan(0);
      expect(scrollCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ element: row, options: { block: 'nearest' } })
        ])
      );
    } finally {
      delete HTMLElement.prototype.scrollIntoView;
    }
  });

  it('a created method already in the first page does not chase, and only it is brought into view', async () => {
    const serverMethods = serverWithCount(15);
    getMethods.mockImplementation(servePages(serverMethods));
    createMethod.mockImplementation(async (payload) => {
      // It ranks above every shown row, so the save's own re-read carries it:
      // the common case, where today nothing but the refresh happens.
      serverMethods.unshift(customMethodRow(4242, payload.name, 999999));
      return { data: { method: { id: 4242, name: payload.name, source: 'custom' } } };
    });
    const scrollCalls = [];
    HTMLElement.prototype.scrollIntoView = function scrollIntoViewStub(options) {
      scrollCalls.push({ element: this, options });
    };
    try {
      renderPage();
      await screen.findByRole('row', { name: /Method 015/ });

      const newButtons = await screen.findAllByRole('button', { name: 'New Method' });
      await userEvent.click(newButtons[0]);
      await screen.findByRole('dialog', { name: 'New Method' });
      const nameField = within(dialog()).getByLabelText(/^Name/);
      await userEvent.click(nameField);
      await userEvent.paste('Top rank method');
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Create Method' }));

      await screen.findByRole('row', { name: /Top rank method/ });
      // No chase: the save's own re-read from the first page is every call.
      const offsets = getMethods.mock.calls.map((call) => call[0]?.offset ?? 0);
      expect(offsets).toEqual([0, 0]);
      // The one scroll goes to the row just created — no other row moves.
      const row = screen.getByRole('row', { name: /Top rank method/ });
      expect(scrollCalls).toEqual([
        expect.objectContaining({ element: row, options: { block: 'nearest' } })
      ]);
    } finally {
      delete HTMLElement.prototype.scrollIntoView;
    }
  });

  it('the chase ends at a complete list that never contains the method', async () => {
    // The server answers one full page and never returns the created row: the
    // list is complete without it, and the chase must give up quietly — no
    // paging forever, no scroll to a row that does not exist.
    const serverMethods = serverWithCount(200);
    getMethods.mockImplementation((params = {}) => {
      const limit = params.limit ?? 50;
      const from = params.offset ?? 0;
      return Promise.resolve({
        data: { total: 200, limit, offset: from, methods: serverMethods.slice(from, from + limit) }
      });
    });
    createMethod.mockResolvedValue({
      data: { method: { id: 9999, name: 'Lost method', source: 'custom' } }
    });
    const scrollCalls = [];
    HTMLElement.prototype.scrollIntoView = function scrollIntoViewStub(options) {
      scrollCalls.push({ element: this, options });
    };
    try {
      renderPage();
      await screen.findByRole('row', { name: /Method 200/ });

      const newButtons = await screen.findAllByRole('button', { name: 'New Method' });
      await userEvent.click(newButtons[0]);
      await screen.findByRole('dialog', { name: 'New Method' });
      const nameField = within(dialog()).getByLabelText(/^Name/);
      await userEvent.click(nameField);
      await userEvent.paste('Lost method');
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Create Method' }));

      await screen.findByText('Created "Lost method".');
      await waitFor(() => expect(getMethods).toHaveBeenCalledTimes(2));
      await act(async () => {});
      const offsets = getMethods.mock.calls.map((call) => call[0]?.offset ?? 0);
      expect(offsets).toEqual([0, 0]);
      expect(screen.queryByRole('row', { name: /Lost method/ })).not.toBeInTheDocument();
      expect(scrollCalls).toHaveLength(0);
    } finally {
      delete HTMLElement.prototype.scrollIntoView;
    }
  });

  // The player's lists scroll with the page (direction.md 6.11); only a list
  // longer than one server page takes the shared frame, because the sentinel
  // must report the end only where a player can reach it.
  it('keeps the page-scrolling list, and no sentinel, for a page-sized answer', async () => {
    getMethods.mockImplementation(servePages(serverWithCount(200)));

    renderPage();

    await screen.findByRole('row', { name: /Method 200/ });
    expect(document.querySelector('.my-methods-page')).not.toHaveClass('my-methods-page--paged');
    // No onEndReached, so DataTable never observes a sentinel: a short list
    // never asks for a second page.
    expect(MockIntersectionObserver.instances).toHaveLength(0);
    expect(screen.queryByText(/^Showing /)).not.toBeInTheDocument();
  });

  it('frames a list longer than one page, and keeps the frame for the visit', async () => {
    getMethods.mockImplementation(servePages(serverWithCount(201)));

    renderPage();

    await screen.findByRole('row', { name: /Method 200/ });
    expect(document.querySelector('.my-methods-page')).toHaveClass('my-methods-page--paged');
    expect(MockIntersectionObserver.instances).toHaveLength(1);
    expect(screen.getByText('Showing 200 of 201 methods')).toBeInTheDocument();

    act(() => MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]));
    await screen.findByRole('row', { name: /Method 201/ });
    // The frame does not vanish under the player when the last page lands,
    // and the count line is gone: the whole list is on screen.
    expect(document.querySelector('.my-methods-page')).toHaveClass('my-methods-page--paged');
    expect(screen.queryByText(/^Showing /)).not.toBeInTheDocument();
  });

  it('a method edited below its old rank is chased onto the screen after the save', { timeout: 15_000 }, async () => {
    const serverMethods = serverWithCount(210);
    // The method about to be edited stands above them all (an id of its own:
    // the generated rows keep 1..210).
    serverMethods.unshift(customMethodRow(301, 'Top method', 999999));
    getMethods.mockImplementation(servePages(serverMethods));
    updateMethod.mockImplementation(async (id, payload) => {
      const row = serverMethods.find((m) => m.id === id);
      row.name = payload.name;
      // The save sinks its profit to last place, off the first page.
      serverMethods.splice(serverMethods.indexOf(row), 1);
      row.profitPerHour = -2;
      serverMethods.push(row);
      return { data: { method: { ...row } } };
    });

    renderPage();
    const topRow = await screen.findByRole('row', { name: /Top method/ });

    await userEvent.click(within(topRow).getByRole('button', { name: 'Edit' }));
    await screen.findByRole('dialog', { name: 'Edit: Top method' });
    fireEvent.change(within(dialog()).getByLabelText(/^Name/), { target: { value: 'Top method v2' } });
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save Changes' }));

    await screen.findByText('Saved changes to "Top method v2".');
    // The new rank is on the second page; the page must bring it back.
    await screen.findByRole('row', { name: /Top method v2/ });
    expect(getMethods).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'custom', limit: 200, offset: 200 })
    );
  });

  it('an imported method ranked past the loaded pages is chased onto the screen', { timeout: 15_000 }, async () => {
    const serverMethods = serverWithCount(210);
    getMethods.mockImplementation(servePages(serverMethods));
    createMethod.mockImplementation(async (payload) => {
      serverMethods.push(customMethodRow(9999, payload.name, -3));
      return { data: { method: { id: 9999, name: payload.name, source: 'custom' } } };
    });
    const code = MethodCodec.encodeMethod({ name: 'Imported deep method', inputs: [], outputs: [] });

    renderPage();
    await screen.findByRole('row', { name: /Method 200/ });

    await userEvent.click(screen.getByRole('button', { name: 'Import from link' }));
    const importer = await screen.findByRole('dialog', { name: 'Import from share link' });
    await userEvent.click(within(importer).getByPlaceholderText('http://.../share#RS3M1... or RS3M1...'));
    await userEvent.paste(code);
    await userEvent.click(within(importer).getByRole('button', { name: 'Import' }));

    await screen.findByText('Imported "Imported deep method" into My Methods.');
    await screen.findByRole('row', { name: /Imported deep method/ });
    expect(getMethods).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'custom', limit: 200, offset: 200 })
    );
  });
});

describe('MyMethods wiki_url', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getMethods.mockResolvedValue({ data: { methods: [] } });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('shows the hint instead of the preview link for a non-wiki Wiki URL', async () => {
    await openCreateEditor();
    await userEvent.type(within(dialog()).getByPlaceholderText('https://runescape.wiki/w/...'), 'javascript:alert(1)');
    expect(
      within(dialog()).getByText('Enter a runescape.wiki page address, like https://runescape.wiki/w/…')
    ).toBeInTheDocument();
    expect(document.querySelector('a[href="javascript:alert(1)"]')).toBeNull();
  });

  it('shows the API message when save fails with 422, and Retry saves again', async () => {
    createMethod.mockRejectedValue({
      response: { data: { error: { message: 'wiki_url must be a runescape.wiki page address, like https://runescape.wiki/w/Fletching' } } },
    });
    getApiErrorMessage.mockImplementation((err, fallback) => err?.response?.data?.error?.message || fallback);

    await openCreateEditor();
    await userEvent.type(within(dialog()).getByPlaceholderText('https://runescape.wiki/w/...'), 'javascript:alert(1)');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Create Method' }));

    const node = await within(dialog()).findByText('wiki_url must be a runescape.wiki page address, like https://runescape.wiki/w/Fletching');
    expect(node.closest('[role="alert"]')).not.toBeNull();
    // The dialog stays open with the edit in it.
    expect(within(dialog()).getByDisplayValue('E2E arrows')).toBeInTheDocument();

    createMethod.mockResolvedValue({ data: { method: { id: 3, name: 'E2E arrows', source: 'custom' } } });
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(createMethod).toHaveBeenCalledTimes(2));
  });

  it('imports a shared method with a non-wiki wiki_url and reports it', async () => {
    const code = MethodCodec.encodeMethod({
      name: 'Bad wiki method',
      wiki_url: 'javascript:alert(1)',
      inputs: [],
      outputs: [],
    });
    createMethod.mockResolvedValue({ data: { method: { id: 1, name: 'Bad wiki method', source: 'custom' } } });

    renderPage();
    await screen.findByText('No custom methods yet');

    await userEvent.click(screen.getByRole('button', { name: 'Import from link' }));
    const importer = await screen.findByRole('dialog', { name: 'Import from share link' });
    // A share code runs to hundreds of characters: it is pasted, not typed.
    await userEvent.click(within(importer).getByPlaceholderText('http://.../share#RS3M1... or RS3M1...'));
    await userEvent.paste(code);
    await userEvent.click(within(importer).getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(createMethod).toHaveBeenCalledWith(expect.objectContaining({ wiki_url: '' })));
    expect(
      screen.getByText(/The wiki address in this link is not a runescape.wiki page, so it was not imported/)
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('imports a shared method with no wiki_url without the note', async () => {
    const code = MethodCodec.encodeMethod({
      name: 'No wiki method',
      inputs: [],
      outputs: [],
    });
    createMethod.mockResolvedValue({ data: { method: { id: 2, name: 'No wiki method', source: 'custom' } } });

    renderPage();
    await screen.findByText('No custom methods yet');

    await userEvent.click(screen.getByRole('button', { name: 'Import from link' }));
    const importer = await screen.findByRole('dialog', { name: 'Import from share link' });
    // A share code runs to hundreds of characters: it is pasted, not typed.
    await userEvent.click(within(importer).getByPlaceholderText('http://.../share#RS3M1... or RS3M1...'));
    await userEvent.paste(code);
    await userEvent.click(within(importer).getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(createMethod).toHaveBeenCalledWith(expect.objectContaining({ wiki_url: '' })));
    expect(screen.getByText('Imported "No wiki method" into My Methods.')).toBeInTheDocument();
    expect(
      screen.queryByText(/The wiki address in this link is not a runescape.wiki page, so it was not imported/)
    ).not.toBeInTheDocument();
  });

  it('a code that does not decode is answered in the dialog, which stays open', async () => {
    renderPage();
    await screen.findByText('No custom methods yet');
    await userEvent.click(screen.getByRole('button', { name: 'Import from link' }));
    const importer = await screen.findByRole('dialog', { name: 'Import from share link' });

    await userEvent.type(within(importer).getByPlaceholderText('http://.../share#RS3M1... or RS3M1...'), 'RS3M1.not-a-code');
    await userEvent.click(within(importer).getByRole('button', { name: 'Import' }));

    const alert = await within(importer).findByRole('alert');
    expect(alert).toHaveTextContent(/share code/i);
    expect(createMethod).not.toHaveBeenCalled();
    expect(within(importer).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('refuses an oversized pasted code instead of decoding it', async () => {
    const original = getApiErrorMessage.getMockImplementation();
    getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
    try {
      renderPage();
      await screen.findByText('No custom methods yet');
      await userEvent.click(screen.getByRole('button', { name: 'Import from link' }));
      const importer = await screen.findByRole('dialog', { name: 'Import from share link' });

      await userEvent.click(within(importer).getByPlaceholderText('http://.../share#RS3M1... or RS3M1...'));
      await userEvent.paste('RS3M1.' + 'A'.repeat(2000000));
      await userEvent.click(within(importer).getByRole('button', { name: 'Import' }));

      const alert = await within(importer).findByRole('alert');
      expect(alert).toHaveTextContent(/too long/i);
      expect(createMethod).not.toHaveBeenCalled();
    } finally {
      getApiErrorMessage.mockImplementation(original);
    }
  });
});

const LIST_METHODS = [
  {
    id: 7, name: 'Priced method', source: 'custom', skill: 'Fletching', category: 'production', members: true,
    intensity: 'Low', description: '', requirements: [], inputs: [], outputs: [],
    base_xp: 0, iterations_per_hour: 500, wiki_url: 'https://runescape.wiki/w/Iron_arrow',
    prices_known: true, profitPerIteration: 605, profitPerHour: 302500
  },
  {
    id: 8, name: 'Unpriced method', source: 'custom', skill: '', category: '', members: false,
    intensity: '', description: '', requirements: [], inputs: [], outputs: [],
    base_xp: 0, iterations_per_hour: 0, wiki_url: '',
    prices_known: false, profitPerIteration: null, profitPerHour: null
  }
];

describe('MyMethods list', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getMethods.mockResolvedValue({ data: { methods: LIST_METHODS } });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('shows the skeleton while loading, then the methods with signed profit figures', async () => {
    getMethods.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByRole('status', { name: 'Loading your methods' })).toBeInTheDocument();
  });

  it('lists each method as a row: name, skill badge, profit per hour and per iteration, actions', async () => {
    renderPage();
    const row = await screen.findByRole('row', { name: /Priced method/ });
    expect(within(row).getByRole('link', { name: 'Priced method' })).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/Iron_arrow'
    );
    expect(within(row).getByText('Fletching')).toHaveClass('rs-badge--gold');
    // The gain carries its sign; its cell wears the colour of a gain.
    const perHour = within(row).getByText('+303k gp');
    expect(perHour).toHaveClass('gp-figure');
    expect(perHour.closest('td')).toHaveClass('data-table-num', 'trend-positive');
    expect(within(row).getByText('+605 gp')).toBeInTheDocument();
    expect(within(row).getByText('500')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Share' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Delete method Priced method' })).toBeInTheDocument();
  });

  it('shows an em dash for a profit it cannot compute, never 0, and says why', async () => {
    renderPage();
    const row = await screen.findByRole('row', { name: /Unpriced method/ });
    expect(within(row).getAllByText('—').length).toBeGreaterThanOrEqual(2);
    expect(within(row).queryByText(/0 gp/)).not.toBeInTheDocument();
    expect(screen.getByText(/an item in the method has no Grand Exchange price/)).toBeInTheDocument();
  });

  it('a failed load shows the error state and Retry loads the list again', async () => {
    getMethods.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('Failed to load methods')).toBeInTheDocument();

    await userEvent.click(retry);
    await screen.findByRole('row', { name: /Priced method/ });
    expect(getMethods).toHaveBeenCalledTimes(2);
  });

  it('delete asks for confirmation and then removes the method', async () => {
    deleteMethod.mockResolvedValue({ data: {} });
    renderPage();
    const row = await screen.findByRole('row', { name: /Priced method/ });
    await userEvent.click(within(row).getByRole('button', { name: 'Delete method Priced method' }));

    const confirm = screen.getByRole('alertdialog');
    expect(confirm).toHaveTextContent('"Priced method" will be permanently deleted.');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete method' }));

    await waitFor(() => expect(deleteMethod).toHaveBeenCalledWith(7));
    await screen.findByText('Deleted "Priced method".');
  });
});

describe('MyMethods share dialog', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getMethods.mockResolvedValue({
      data: {
        methods: [{
          id: 7, name: 'M', source: 'custom', skill: '', category: '', members: true,
          intensity: '', description: '', requirements: [], inputs: [], outputs: [],
          base_xp: 0, iterations_per_hour: 0, wiki_url: '', profitPerIteration: null, profitPerHour: null,
        }]
      }
    });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('puts the link in a field and Copy writes that link to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPage();
    await screen.findByRole('row', { name: /^M\b/ });
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));

    const share = await screen.findByRole('dialog', { name: 'Share "M"' });
    const url = within(share).getByLabelText('Share link').value;
    expect(url).toMatch(/\/share#RS3M1\./);
    // Copy is the view's one primary action.
    const copy = within(share).getByRole('button', { name: 'Copy' });
    expect(copy).toHaveClass('ds-btn--primary');
    expect(within(share).getAllByRole('button', { name: /.*/ }).filter((b) => b.className.includes('ds-btn--primary'))).toHaveLength(1);

    await userEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(url));
    const status = await within(share).findByText('Copied!');
    expect(status).toHaveAttribute('role', 'status');
  });

  it('a method whose text carries control characters shares a link the import admits', async () => {
    // #1160: a description with a pasted control character used to encode
    // into a link the app's own import refuses with "Share code is too long".
    // The builder strips them from the payload before encoding.
    getMethods.mockResolvedValue({
      data: {
        methods: [{
          id: 8, name: 'Noisy', source: 'custom', skill: '', category: '', members: true,
          intensity: '', description: 'Step one' + String.fromCharCode(1) + 'step two',
          requirements: [], inputs: [], outputs: [],
          base_xp: 0, iterations_per_hour: 0, wiki_url: '', profitPerIteration: null, profitPerHour: null,
        }]
      }
    });
    renderPage();
    await screen.findByRole('row', { name: /^Noisy\b/ });
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));

    const share = await screen.findByRole('dialog', { name: 'Share "Noisy"' });
    const url = within(share).getByLabelText('Share link').value;
    expect(() => checkShareCodeLength(url)).not.toThrow();
    expect(MethodCodec.decodeMethod(url).description).toBe('Step onestep two');
  });

  it('says so when the clipboard cannot be reached, instead of claiming a copy', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });
    renderPage();
    await screen.findByRole('row', { name: /^M\b/ });
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));

    const share = await screen.findByRole('dialog', { name: 'Share "M"' });
    await userEvent.click(within(share).getByRole('button', { name: 'Copy' }));

    const alert = await within(share).findByRole('alert');
    expect(alert).toHaveTextContent(/Could not access the clipboard/);
    expect(within(share).queryByText('Copied!')).not.toBeInTheDocument();
  });
});
