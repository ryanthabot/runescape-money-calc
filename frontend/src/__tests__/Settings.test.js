import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Settings from '../pages/Settings';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

function renderSettings() {
  return render(
    <LayoutProvider>
      <Settings />
    </LayoutProvider>
  );
}

describe('Settings', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
  });

  it('offers the three layouts with their descriptions', () => {
    renderSettings();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: /Cards/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Ledger/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Panels/ })).toBeInTheDocument();
    expect(screen.getByText('Dense tables with every row on one line.')).toBeInTheDocument();
  });

  it('marks Cards as the default and checks the current layout', () => {
    renderSettings();
    expect(screen.getByText('Default')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Cards/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Ledger/ })).not.toBeChecked();
  });

  it('applies a chosen layout at once through the context', async () => {
    renderSettings();
    await userEvent.click(screen.getByRole('radio', { name: /Ledger/ }));
    expect(screen.getByRole('radio', { name: /Ledger/ })).toBeChecked();
    expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBe('ledger');
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-layout', 'ledger'));
  });
});
