import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MyMethods from '../pages/MyMethods';
import { getMethods, createMethod, updateMethod, searchItems } from '../api';

vi.mock('../api', () => ({
  getMethods: vi.fn(),
  createMethod: vi.fn(),
  updateMethod: vi.fn(),
  deleteMethod: vi.fn(),
  searchItems: vi.fn(),
  getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed'),
}));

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
    expect(searchItems).not.toHaveBeenCalled();
  });
});
