import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import ShareImport from '../pages/ShareImport';
import { createMethod } from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal(), {
    getApiErrorMessage: vi.fn((_err, fallback) => fallback || 'Request failed')
  });
});

import '../../../shared/methodCodec.js';
const MethodCodec = typeof self !== 'undefined' ? self.MethodCodec : undefined;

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

    render(
      <MemoryRouter>
        <ShareImport />
      </MemoryRouter>
    );

    const textarea = screen.getByPlaceholderText('http://.../share#RS3M1... or RS3M1...');
    await userEvent.type(textarea, code);
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));

    expect(
      screen.getByText('The wiki address in this link is not a runescape.wiki page, so it was not imported')
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Save to My Methods' }));

    await waitFor(() =>
      expect(createMethod).toHaveBeenCalledWith(expect.objectContaining({ wiki_url: '' }))
    );
    await waitFor(() => {
      const n = screen.getByText(/is now in My Methods\./);
      expect(n).toHaveAttribute('role', 'status');
    });
  });

  it('announces a failed save with role=alert', async () => {
    createMethod.mockRejectedValue(new Error('boom'));
    const code = MethodCodec.encodeMethod({
      name: 'Bad wiki method',
      wiki_url: 'https://runescape.wiki/w/Foo',
      inputs: [],
      outputs: [],
    });
    render(
      <MemoryRouter>
        <ShareImport />
      </MemoryRouter>
    );
    const textarea = screen.getByPlaceholderText('http://.../share#RS3M1... or RS3M1...');
    await userEvent.type(textarea, code);
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));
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
    render(
      <MemoryRouter>
        <ShareImport />
      </MemoryRouter>
    );
    const textarea = screen.getByPlaceholderText('http://.../share#RS3M1... or RS3M1...');
    await userEvent.type(textarea, code);
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));
    await userEvent.click(screen.getByRole('button', { name: 'Share onward' }));
    await waitFor(() => {
      const n = screen.getByText('Copied!');
      expect(n).toHaveAttribute('role', 'status');
    });
  });
});