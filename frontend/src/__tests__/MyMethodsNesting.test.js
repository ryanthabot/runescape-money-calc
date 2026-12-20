import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MyMethods from '../pages/MyMethods';
import { getMethods, searchItems } from '../api';
import { LayoutProvider } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed')
  });
});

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
    render(
      <LayoutProvider>
        <MyMethods />
      </LayoutProvider>
    );
    const newButtons = await screen.findAllByRole('button', { name: 'New Method' });
    await userEvent.click(newButtons[0]);
    const editor = await screen.findByRole('dialog', { name: 'New Method' });
    const panel = within(editor).getByRole('tabpanel', { name: /^Inputs \(0\)/ });
    await userEvent.click(within(panel).getByRole('button', { name: 'Add item' }));
    await screen.findByPlaceholderText('Search for an item…');

    const nesting = consoleError.mock.calls
      .map((args) => args.filter((a) => typeof a === 'string').join(' '))
      .filter((line) => line.includes('validateDOMNesting'));
    // Report whatever React logged so the failure names the exact warning.
    expect(nesting).toEqual([]);
    // The dialog renders into <body>, so the whole document is checked: no
    // form may sit inside the method form (issue #40).
    expect(document.querySelectorAll('form form')).toHaveLength(0);
    expect(document.querySelectorAll('form')).toHaveLength(1);
  });
});
