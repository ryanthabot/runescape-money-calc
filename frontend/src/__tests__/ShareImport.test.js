import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import ShareImport from '../pages/ShareImport';
import { createMethod } from '../api';
import { LayoutProvider } from '../context/LayoutContext';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed')
  });
});

import '../../../shared/methodCodec.js';
const MethodCodec = typeof self !== 'undefined' ? self.MethodCodec : undefined;

const NOT_WIKI = 'The wiki address in this link is not a runescape.wiki page, so it was not imported';
const PASTE_PLACEHOLDER = 'http://.../share#RS3M1... or RS3M1...';

function renderPage() {
  return render(
    <MemoryRouter>
      <LayoutProvider>
        <ShareImport />
      </LayoutProvider>
    </MemoryRouter>
  );
}

// A share code runs to hundreds of characters: a player pastes one, and so
// does the test (typing it key by key is what a slow machine times out on).
async function paste(code) {
  const field = screen.getByPlaceholderText(PASTE_PLACEHOLDER);
  await userEvent.click(field);
  await userEvent.paste(code);
  await userEvent.click(screen.getByRole('button', { name: 'Import' }));
  await screen.findByRole('button', { name: 'Save to My Methods' });
}

describe('ShareImport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createMethod.mockResolvedValue({ data: { method: { id: 1, name: 'Bad wiki method', source: 'custom' } } });
  });

  it('shows the note and saves an empty wiki_url for a non-wiki address', async () => {
    const code = MethodCodec.encodeMethod({
      name: 'Bad wiki method',
      wiki_url: 'javascript:alert(1)',
      inputs: [],
      outputs: [],
    });

    renderPage();
    await paste(code);

    const note = screen.getByText(NOT_WIKI);
    expect(note.closest('[role="alert"]')).not.toBeNull();
    expect(document.querySelector('a[href="javascript:alert(1)"]')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Save to My Methods' }));

    await waitFor(() =>
      expect(createMethod).toHaveBeenCalledWith(expect.objectContaining({ wiki_url: '' }))
    );
    await waitFor(() => {
      const n = screen.getByText(/is now in My Methods\./);
      expect(n).toHaveAttribute('role', 'status');
    });
    // Saved: the one primary action now leads to the list.
    expect(screen.getByRole('link', { name: 'View in My Methods' })).toHaveAttribute('href', '/my-methods');
    expect(screen.queryByRole('button', { name: 'Save to My Methods' })).not.toBeInTheDocument();
  });

  it('announces a failed save with role=alert', async () => {
    createMethod.mockRejectedValue(new Error('boom'));
    const code = MethodCodec.encodeMethod({
      name: 'Bad wiki method',
      wiki_url: 'https://runescape.wiki/w/Foo',
      inputs: [],
      outputs: [],
    });
    renderPage();
    await paste(code);
    await userEvent.click(screen.getByRole('button', { name: 'Save to My Methods' }));
    await waitFor(() => {
      const n = screen.getByText(/Failed to save method|boom/i);
      expect(n).toHaveAttribute('role', 'alert');
    });
  });

  it('announces Copied! with role=status', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    const code = MethodCodec.encodeMethod({
      name: 'Copy method',
      wiki_url: 'https://runescape.wiki/w/Foo',
      inputs: [],
      outputs: [],
    });
    renderPage();
    await paste(code);
    await userEvent.click(screen.getByRole('button', { name: 'Share onward' }));
    const share = await screen.findByRole('dialog', { name: 'Share "Copy method"' });
    await userEvent.click(within(share).getByRole('button', { name: 'Copy' }));
    await waitFor(() => {
      const n = screen.getByText('Copied!');
      expect(n).toHaveAttribute('role', 'status');
    });
  });

  it('a pasted text that does not decode is announced, and the field stays', async () => {
    renderPage();
    await userEvent.type(screen.getByPlaceholderText(PASTE_PLACEHOLDER), 'RS3M1.not-a-code');
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/paste the share code manually below/);
    expect(screen.getByPlaceholderText(PASTE_PLACEHOLDER)).toBeInTheDocument();
    expect(createMethod).not.toHaveBeenCalled();
  });
});

const SHARED = {
  name: 'Iron arrows',
  description: 'Fletch headless shafts into iron arrows.',
  skill: 'Fletching',
  members: true,
  intensity: 'Low',
  requirements: [{ type: 'skill', label: 'Fletching 30' }],
  inputs: [{ id: 53, n: 'Headless shaft', q: 1 }],
  outputs: [{ id: 884, n: 'Iron arrow', q: 15 }],
  base_xp: 34.5,
  iterations_per_hour: 800,
  wiki_url: 'https://runescape.wiki/w/Iron_arrow'
};

describe('ShareImport read-only form', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    createMethod.mockResolvedValue({ data: { method: { id: 5, name: 'Iron arrows', source: 'custom' } } });
  });

  it('decodes a share link before the first render and shows the method as the read-only form', async () => {
    const code = MethodCodec.encodeMethod(SHARED);
    window.location.hash = `#${code}`;
    renderPage();

    expect(await screen.findByDisplayValue('Iron arrows')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Fletch headless shafts into iron arrows.')).toBeInTheDocument();
    expect(screen.getByDisplayValue('https://runescape.wiki/w/Iron_arrow')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View on wiki' })).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/Iron_arrow'
    );
    expect(screen.queryByText('Data from the RuneScape Wiki')).not.toBeInTheDocument();
    window.location.hash = '';
  });

  it('is read-only: every control is disabled, nothing can be added, and Save is the one primary action', async () => {
    const code = MethodCodec.encodeMethod(SHARED);
    window.location.hash = `#${code}`;
    const { container } = renderPage();
    await screen.findByDisplayValue('Iron arrows');
    window.location.hash = '';

    for (const control of container.querySelectorAll('input, select, textarea')) {
      expect(control).toBeDisabled();
    }
    expect(screen.queryByRole('button', { name: /Add item|Add requirement/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove requirement' })).not.toBeInTheDocument();

    const primary = screen.getAllByRole('button').filter((button) => button.classList.contains('ds-btn--primary'));
    expect(primary).toHaveLength(1);
    expect(primary[0]).toHaveTextContent('Save to My Methods');

    // The lists are the form's tabs: each names its count and lists its items.
    await userEvent.click(screen.getByRole('tab', { name: 'Outputs (1)' }));
    const outputs = screen.getByRole('tabpanel', { name: 'Outputs (1)' });
    expect(within(outputs).getByText('Iron arrow')).toBeInTheDocument();
    expect(within(outputs).getByText('15')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Inputs (1)' }));
    expect(within(screen.getByRole('tabpanel', { name: 'Inputs (1)' })).getByText('Headless shaft')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Requirements (1)' }));
    const requirements = screen.getByRole('tabpanel', { name: 'Requirements (1)' });
    expect(within(requirements).getByDisplayValue('Fletching 30')).toBeDisabled();
    expect(screen.getByText(/Quantities only — prices are recalculated from the live market when you save/)).toBeInTheDocument();
  });
});
