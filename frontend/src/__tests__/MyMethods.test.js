import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MyMethods from '../pages/MyMethods';
import { getMethods, createMethod, updateMethod, searchItems, getApiErrorMessage } from '../api';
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

// Render the page, open the create editor and type a name. The name matters:
// if the picker submits the method form natively, the save fires and the
// editor closes — the tests below fail on both.
async function openCreateEditor() {
  const view = render(<MyMethods />);
  // Header button (always present) and the empty-state action share the name.
  const newButtons = await screen.findAllByRole('button', { name: 'New Method' });
  await userEvent.click(newButtons[0]);
  await userEvent.type(screen.getByLabelText('Name *'), 'E2E arrows');
  return view.container;
}

// Open the item picker of the first (inputs, index 0) or second (outputs,
// index 1) io editor and return its search field.
async function openPicker(container, listIndex) {
  const editor = container.querySelectorAll('.io-editor')[listIndex];
  await userEvent.click(within(editor).getByRole('button', { name: '+ Add item' }));
  return screen.getByPlaceholderText('Search for an item...');
}

async function searchThroughPicker(pickerField) {
  await userEvent.type(pickerField, 'shaft');
  await userEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect(searchItems).toHaveBeenCalledWith('shaft');
  // The results render inside the picker panel, so the search really
  // answered the picker. Scope to the panel: a picked row shows the same
  // name in the io list.
  const panel = pickerField.closest('.picker-panel');
  await within(panel).findByText('Headless shaft');
  return panel;
}

describe('MyMethods item picker', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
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
    const container = await openCreateEditor();
    const pickerField = await openPicker(container, 0);
    // Regression (#40): no <form> may appear inside the method <form>.
    expect(container.querySelectorAll('form form')).toHaveLength(0);

    await searchThroughPicker(pickerField);

    expect(createMethod).not.toHaveBeenCalled();
    expect(updateMethod).not.toHaveBeenCalled();
    // The editor stays open and the typed name survives.
    expect(screen.getByDisplayValue('E2E arrows')).toBeInTheDocument();
    expect(container.querySelectorAll('form form')).toHaveLength(0);
  });

  it('picker field Enter: searches once without saving the method form or losing the edit', async () => {
    const container = await openCreateEditor();
    const pickerField = await openPicker(container, 0);
    expect(container.querySelectorAll('form form')).toHaveLength(0);

    await userEvent.type(pickerField, 'shaft{Enter}');
    await waitFor(() => expect(searchItems).toHaveBeenCalledTimes(1));
    expect(searchItems).toHaveBeenCalledWith('shaft');
    await screen.findByText('Headless shaft');

    // Enter must search, not implicitly submit the method form the field
    // lives in.
    expect(createMethod).not.toHaveBeenCalled();
    expect(updateMethod).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('E2E arrows')).toBeInTheDocument();
  });

  it('editing an existing method: picker search never saves and keeps the edit', async () => {
    getMethods.mockResolvedValue({ data: { methods: [EDIT_METHOD] } });
    const { container } = render(<MyMethods />);
    await screen.findByText('Old method');
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('Edit: Old method')).toBeInTheDocument();

    const pickerField = await openPicker(container, 0);
    await searchThroughPicker(pickerField);

    expect(updateMethod).not.toHaveBeenCalled();
    expect(createMethod).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Old method')).toBeInTheDocument();
    expect(container.querySelectorAll('form form')).toHaveLength(0);
  });

  it('picker Cancel closes the picker without searching or saving', async () => {
    const container = await openCreateEditor();
    const pickerField = await openPicker(container, 0);
    const panel = pickerField.closest('.picker-panel');

    // The method form also has a Cancel (close the editor); the picker's own
    // Cancel only closes the picker.
    await userEvent.click(within(panel).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByPlaceholderText('Search for an item...')).not.toBeInTheDocument();
    expect(searchItems).not.toHaveBeenCalled();
    expect(createMethod).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('E2E arrows')).toBeInTheDocument();
    expect(container.querySelectorAll('form form')).toHaveLength(0);
  });

  it('picking a result adds the input; picking the same result again bumps its quantity', async () => {
    const container = await openCreateEditor();
    const editor = container.querySelectorAll('.io-editor')[0];

    let pickerField = await openPicker(container, 0);
    let panel = await searchThroughPicker(pickerField);
    await userEvent.click(within(panel).getByText('Headless shaft'));
    expect(screen.queryByPlaceholderText('Search for an item...')).not.toBeInTheDocument();
    expect(within(editor).getByText('Inputs (1)')).toBeInTheDocument();
    expect(within(editor).getByDisplayValue('1')).toBeInTheDocument();
    expect(createMethod).not.toHaveBeenCalled();

    // A second pick of the same item bumps the quantity instead of
    // duplicating the row: still one row, quantity 2.
    pickerField = await openPicker(container, 0);
    panel = await searchThroughPicker(pickerField);
    await userEvent.click(within(panel).getByText('Headless shaft'));
    expect(within(editor).getByText('Inputs (1)')).toBeInTheDocument();
    expect(within(editor).getByDisplayValue('2')).toBeInTheDocument();
    // 2 gp each: the row total and the list sum both show 4 gp.
    expect(within(editor).getAllByText('4 gp')).toHaveLength(2);
    expect(createMethod).not.toHaveBeenCalled();
  });

  it('Enter in the name field still saves the method form', async () => {
    await openCreateEditor();

    await userEvent.type(screen.getByLabelText('Name *'), '{Enter}');
    await waitFor(() => expect(createMethod).toHaveBeenCalledTimes(1));
    expect(createMethod).toHaveBeenCalledWith(expect.objectContaining({ name: 'E2E arrows' }));
    await screen.findByText('Created "E2E arrows".');
    expect(screen.getByRole('status')).toHaveTextContent('Created "E2E arrows".');
    expect(searchItems).not.toHaveBeenCalled();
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
  // answers 422 — the page rendered empty. It must ask for the cap itself.
  it('asks for the server page cap of 200', async () => {
    render(<MyMethods />);
    await screen.findByRole('button', { name: 'New Method' });
    expect(getMethods).toHaveBeenCalledWith({ limit: 200 });
  });
});

describe('MyMethods wiki_url', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
    getMethods.mockResolvedValue({ data: { methods: [] } });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('shows the hint instead of the preview link for a non-wiki Wiki URL', async () => {
    const container = await openCreateEditor();
    await userEvent.type(screen.getByPlaceholderText('https://runescape.wiki/w/...'), 'javascript:alert(1)');
    expect(
      screen.getByText('Enter a runescape.wiki page address, like https://runescape.wiki/w/…')
    ).toBeInTheDocument();
    expect(container.querySelector('a[href="javascript:alert(1)"]')).toBeNull();
  });

  it('shows the API message when save fails with 422', async () => {
    createMethod.mockRejectedValue({
      response: { data: { error: { message: 'wiki_url must be a runescape.wiki page address, like https://runescape.wiki/w/Fletching' } } },
    });
    getApiErrorMessage.mockImplementation((err, fallback) => err?.response?.data?.error?.message || fallback);

    await openCreateEditor();
    await userEvent.type(screen.getByLabelText('Name *'), 'Bad');
    await userEvent.type(screen.getByPlaceholderText('https://runescape.wiki/w/...'), 'javascript:alert(1)');
    await userEvent.click(screen.getByRole('button', { name: 'Create Method' }));

    await screen.findByText('wiki_url must be a runescape.wiki page address, like https://runescape.wiki/w/Fletching');
    const node = screen.getByText('wiki_url must be a runescape.wiki page address, like https://runescape.wiki/w/Fletching');
    expect(node).toHaveAttribute('role', 'alert');
  });

  it('imports a shared method with a non-wiki wiki_url and reports it', async () => {
    const code = MethodCodec.encodeMethod({
      name: 'Bad wiki method',
      wiki_url: 'javascript:alert(1)',
      inputs: [],
      outputs: [],
    });
    createMethod.mockResolvedValue({ data: { method: { id: 1, name: 'Bad wiki method', source: 'custom' } } });

    render(<MyMethods />);
    await screen.findByText('No custom methods yet');

    const textarea = screen.getByPlaceholderText('http://.../share#RS3M1... or RS3M1...');
    await userEvent.type(textarea, code);
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(createMethod).toHaveBeenCalledWith(expect.objectContaining({ wiki_url: '' })));
    expect(
      screen.getByText(/The wiki address in this link is not a runescape.wiki page, so it was not imported/)
    ).toBeInTheDocument();
  });

  it('imports a shared method with no wiki_url without the note', async () => {
    const code = MethodCodec.encodeMethod({
      name: 'No wiki method',
      inputs: [],
      outputs: [],
    });
    createMethod.mockResolvedValue({ data: { method: { id: 2, name: 'No wiki method', source: 'custom' } } });

    render(<MyMethods />);
    await screen.findByText('No custom methods yet');

    const textarea = screen.getByPlaceholderText('http://.../share#RS3M1... or RS3M1...');
    await userEvent.type(textarea, code);
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(createMethod).toHaveBeenCalledWith(expect.objectContaining({ wiki_url: '' })));
    expect(screen.getByText('Imported "No wiki method" into My Methods.')).toBeInTheDocument();
    expect(
      screen.queryByText(/The wiki address in this link is not a runescape.wiki page, so it was not imported/)
    ).not.toBeInTheDocument();
  });
});

describe('MyMethods copied flag role', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getMethods.mockResolvedValue({ data: { methods: [{
      id: 7, name: 'M', source: 'custom', skill: '', category: '', members: true,
      intensity: '', description: '', requirements: [], inputs: [], outputs: [],
      base_xp: 0, iterations_per_hour: 0, wiki_url: '', profitPerIteration: null, profitPerHour: null,
    }] } });
  });

  it('announces Copied! with role=status', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    render(<MyMethods />);
    await screen.findByText('M');
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    const copyBtn = await screen.findByRole('button', { name: 'Copy' });
    await userEvent.click(copyBtn);
    await waitFor(() => {
      const n = screen.getByText('Copied!');
      expect(n).toHaveAttribute('role', 'status');
    });
  });
});
