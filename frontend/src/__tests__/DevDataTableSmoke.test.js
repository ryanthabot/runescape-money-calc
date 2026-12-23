import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../context/ThemeContext';
import DevDataTable from '../dev/DataTable';

const STORAGE_KEY = 'runescape-calc-theme';

function renderShowcase() {
  return render(
    <ThemeProvider>
      <MemoryRouter>
        <DevDataTable />
      </MemoryRouter>
    </ThemeProvider>
  );
}

describe('DevDataTable smoke', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });
  for (const theme of ['light', 'dark']) {
    it(`renders in ${theme}`, () => {
      // Seed the key ThemeProvider reads; its own effect sets data-theme.
      localStorage.setItem(STORAGE_KEY, theme);
      renderShowcase();
      expect(screen.getByText('Shared data table')).toBeInTheDocument();
      expect(document.documentElement).toHaveAttribute('data-theme', theme);
    });
  }

  // The showcase must show the mixed case canOpenRow exists for: a row with
  // nothing to open beside rows that open, in both arrangements.
  it('shows a canOpenRow row with no action beside rows that keep theirs', () => {
    renderShowcase();

    const table = screen.getByRole('table', { name: 'Mixed sample items (table)' });
    const rejected = within(table).getByRole('row', { name: /Unresolved drop/ });
    expect(rejected).not.toHaveClass('is-clickable');
    expect(within(rejected).queryByRole('button')).not.toBeInTheDocument();

    const openable = within(table).getByRole('row', { name: /Abyssal whip/ });
    expect(openable).toHaveClass('is-clickable');
    expect(within(openable).getByRole('button', { name: 'View details' })).toBeInTheDocument();

    const cards = screen.getByRole('list', { name: 'Mixed sample items (cards)' });
    const rejectedCard = within(cards)
      .getByRole('heading', { name: 'Unresolved drop' })
      .closest('article');
    expect(rejectedCard).not.toHaveClass('is-clickable');
    expect(within(rejectedCard).queryByRole('button')).not.toBeInTheDocument();

    const openCard = within(cards).getByRole('heading', { name: 'Abyssal whip' }).closest('article');
    expect(openCard).toHaveClass('is-clickable');
    expect(within(openCard).getByRole('button', { name: 'View details' })).toBeInTheDocument();
  });
});
