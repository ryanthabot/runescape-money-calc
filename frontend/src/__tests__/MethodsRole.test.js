import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Methods from '../pages/Methods';

const METHOD = {
  id: 7, name: 'Steel bars', source: 'wiki-mmg', wiki_url: null,
  inputs: [], outputs: [], requirements: [],
  skill: '', category: '', members: true, intensity: '', description: '',
  base_xp: 0, iterations_per_hour: 0, profitPerIteration: null, profitPerHour: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.getMethods.mockResolvedValue({ data: { methods: [METHOD], total: 1 } });
  api.getMethodsHarvestStatus.mockResolvedValue({ data: { status: 'idle' } });
  api.getGuidesSyncStatus.mockResolvedValue({ data: { status: 'idle' } });
});

describe('Methods transient feedback roles', () => {
  it('announces duplicate success with role=status aria-live=polite', async () => {
    api.duplicateMethod.mockResolvedValue({ data: { method: { name: 'Steel bars (copy)' } } });
    render(<MemoryRouter><Methods /></MemoryRouter>);
    await userEvent.click(await screen.findByText('Steel bars'));
    const dupBtn = screen.getByRole('button', { name: 'Duplicate to My Methods' });
    await userEvent.click(dupBtn);
    await waitFor(() => {
      const n = screen.getByText(/Duplicated/);
      expect(n).toHaveAttribute('role', 'status');
      expect(n).toHaveAttribute('aria-live', 'polite');
    });
  });

  it('announces duplicate failure with role=alert aria-live=assertive', async () => {
    api.duplicateMethod.mockRejectedValue(new Error('boom'));
    render(<MemoryRouter><Methods /></MemoryRouter>);
    await userEvent.click(await screen.findByText('Steel bars'));
    const dupBtn = screen.getByRole('button', { name: 'Duplicate to My Methods' });
    await userEvent.click(dupBtn);
    await waitFor(() => {
      const n = screen.getByText(/boom|Failed to duplicate method/i);
      expect(n).toHaveAttribute('role', 'alert');
      expect(n).toHaveAttribute('aria-live', 'assertive');
    });
  });

  it('announces Copied! with role=status (polite by its role), in the share dialog', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    render(<MemoryRouter><Methods /></MemoryRouter>);
    await userEvent.click(await screen.findByText('Steel bars'));
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    // The link is the shared share dialog, named for the method.
    const share = await screen.findByRole('dialog', { name: 'Share "Steel bars"' });
    await userEvent.click(await within(share).findByRole('button', { name: 'Copy' }));
    await waitFor(() => {
      const n = within(share).getByText('Copied!');
      expect(n).toHaveAttribute('role', 'status');
    });
    expect(within(share).queryByRole('alert')).toBeNull();
  });

  it('announces clipboard failure with role=alert (assertive by its role), in the share dialog', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('no')) },
      configurable: true,
    });
    render(<MemoryRouter><Methods /></MemoryRouter>);
    await userEvent.click(await screen.findByText('Steel bars'));
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    const share = await screen.findByRole('dialog', { name: 'Share "Steel bars"' });
    await userEvent.click(await within(share).findByRole('button', { name: 'Copy' }));
    await waitFor(() => {
      const n = within(share).getByRole('alert');
      expect(n).toHaveTextContent(/Could not access the clipboard/i);
    });
    // A copy that did not happen is never claimed.
    expect(within(share).queryByText('Copied!')).toBeNull();
  });
});