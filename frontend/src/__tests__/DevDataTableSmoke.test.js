import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../context/ThemeContext';
import DevDataTable from '../dev/DataTable';

const STORAGE_KEY = 'runescape-calc-theme';

describe('DevDataTable smoke', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });
  for (const theme of ['light', 'dark']) {
    it(`renders in ${theme}`, () => {
      // Seed the key ThemeProvider reads; its own effect sets data-theme.
      localStorage.setItem(STORAGE_KEY, theme);
      render(
        <ThemeProvider>
          <MemoryRouter>
            <DevDataTable />
          </MemoryRouter>
        </ThemeProvider>
      );
      expect(screen.getByText('Shared data table')).toBeInTheDocument();
      expect(document.documentElement).toHaveAttribute('data-theme', theme);
    });
  }
});