import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import ShareImport from '../pages/ShareImport';
import { createMethod } from '../api';
import { LayoutProvider } from '../context/LayoutContext';
import { checkShareCodeLength } from '../shareCodeLimits';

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

  it('share onward rebuilds a link the import admits when the text carries control characters', async () => {
    // #1160: a description with a pasted control character used to re-encode
    // into a link the app's own import refuses with "Share code is too long".
    // The builder strips them; a newline travels (it writes 2 characters).
    const code = MethodCodec.encodeMethod({
      name: 'Noisy method',
      description: 'First' + String.fromCharCode(1) + 'line' + String.fromCharCode(10) + 'Second',
      wiki_url: 'https://runescape.wiki/w/Foo',
      inputs: [],
      outputs: [],
    });
    renderPage();
    await paste(code);
    await userEvent.click(screen.getByRole('button', { name: 'Share onward' }));

    const share = await screen.findByRole('dialog', { name: 'Share "Noisy method"' });
    const url = within(share).getByLabelText('Share link').value;
    expect(() => checkShareCodeLength(url)).not.toThrow();
    expect(MethodCodec.decodeMethod(url).description).toBe(
      'Firstline' + String.fromCharCode(10) + 'Second'
    );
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

// A hand-built code: encodeMethod caps its fields, so only a code from outside
// the app can carry one past the cap.
function codeOf(payload) {
  const b64 = btoa(JSON.stringify(payload))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return 'RS3M1.' + b64;
}

function payload(overrides = {}) {
  return { v: 1, n: 'Shared', d: '', k: '', m: 1, t: '', r: [], i: [], o: [], x: 0, h: 0, u: '', ...overrides };
}

// Far past anything the app's own encoder writes: the longest code
// encodeMethod can write is about 171 000 characters (multi-byte text at the
// field caps included), so this fragment is unambiguously hostile.
const OVERSIZED = 'A'.repeat(2000000);

describe('ShareImport import limits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.location.hash = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.location.hash = '';
  });

  it('refuses an oversized URL fragment before the codec decodes it', async () => {
    const decode = vi.spyOn(self.MethodCodec, 'decodeMethod');
    window.location.hash = `#RS3M1.${OVERSIZED}`;
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/too long/i);
    expect(decode).not.toHaveBeenCalled();
  });

  it('refuses oversized pasted text before the codec decodes it', async () => {
    const decode = vi.spyOn(self.MethodCodec, 'decodeMethod');
    renderPage();
    await userEvent.click(screen.getByPlaceholderText(PASTE_PLACEHOLDER));
    await userEvent.paste(`RS3M1.${OVERSIZED}`);
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/too long/i);
    expect(decode).not.toHaveBeenCalled();
  });

  it.each([
    ['description', 'd', 5001],
    ['skill', 'k', 101],
    ['intensity', 't', 51],
    ['wiki address', 'u', 501],
  ])('refuses a link whose %s is past the encode cap', async (label, key, length) => {
    renderPage();
    await userEvent.click(screen.getByPlaceholderText(PASTE_PLACEHOLDER));
    await userEvent.paste(codeOf(payload({ [key]: 'x'.repeat(length) })));
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(new RegExp(label, 'i'));
    expect(screen.queryByRole('button', { name: 'Save to My Methods' })).not.toBeInTheDocument();
  });

  it.each([
    ['iterations_per_hour', { h: 1e12 }, /invalid iterations-per-hour rate/],
    ['base_xp', { x: -1 }, /invalid base XP/]
  ])('refuses a pasted link with %s past the encode bounds', async (_field, patch, message) => {
    renderPage();
    await userEvent.click(screen.getByPlaceholderText(PASTE_PLACEHOLDER));
    await userEvent.paste(codeOf(payload(patch)));
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(screen.queryByRole('button', { name: 'Save to My Methods' })).not.toBeInTheDocument();
    expect(createMethod).not.toHaveBeenCalled();
  });

  it('imports a link at the legitimate maximum (multi-byte text at every cap)', async () => {
    const code = MethodCodec.encodeMethod({
      name: '名'.repeat(200),
      description: 'あ'.repeat(5000),
      skill: '問'.repeat(100),
      members: true,
      intensity: '強'.repeat(50),
      requirements: Array.from({ length: 50 }, (_, i) => ({ type: 'skill', label: `${i} ` + '要'.repeat(293) })),
      inputs: Array.from({ length: 50 }, (_, i) => ({ id: i + 1, n: '物'.repeat(200), q: 1000000 })),
      outputs: Array.from({ length: 50 }, (_, i) => ({ id: i + 1, n: '具'.repeat(200), q: 1000000 })),
      base_xp: 123456.78,
      iterations_per_hour: 1000000,
      wiki_url: 'https://runescape.wiki/w/' + '頁'.repeat(475),
    });
    // Three-byte UTF-8 at every cap is what pushes the code past the old
    // 1-byte-per-character estimate (about 171 000 characters here).
    expect(code.length).toBeGreaterThan(150000);

    renderPage();
    await paste(code);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save to My Methods' })).toBeInTheDocument();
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
