import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MyMethods from '../pages/MyMethods';
import { getMethods, searchItems } from '../api';

vi.mock('../api', () => ({
  getMethods: vi.fn(),
  createMethod: vi.fn(),
  updateMethod: vi.fn(),
  deleteMethod: vi.fn(),
  searchItems: vi.fn(),
  getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed'),
}));

// React validates DOM nesting once per tag pair per module instance, so this
// check lives in its own file: the first picker render here is the first in
// this module's lifetime and must carry the warning if one is produced.
describe('MyMethods DOM nesting', () => {
  let consoleError;

  beforeEach(() => {
    vi.clearAllMocks();
    getMethods.mockResolvedValue({ data: { methods: [] } });
    searchItems.mockResolvedValue({ data: { query: '', count: 0, items: [] } });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('renders no validateDOMNesting warning with the picker open', async () => {
    const { container } = render(<MyMethods />);
    const newButtons = await screen.findAllByRole('button', { name: 'New Method' });
    await userEvent.click(newButtons[0]);
    const inputsEditor = screen.getByText('Inputs (0)').closest('.io-editor');
    await userEvent.click(within(inputsEditor).getByRole('button', { name: '+ Add item' }));

    const nesting = consoleError.mock.calls
      .map((args) => args.filter((a) => typeof a === 'string').join(' '))
      .filter((line) => line.includes('validateDOMNesting'));
    // Report whatever React logged so the failure names the exact warning.
    expect(nesting).toEqual([]);
    expect(container.querySelectorAll('form form')).toHaveLength(0);
  });
});
