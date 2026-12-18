import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../context/ThemeContext';
import DevComponents from '../dev/Components';

describe('DevComponents smoke', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });
  for (const theme of ['light', 'dark']) {
    it(`renders in ${theme}`, () => {
      if (theme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      render(
        <ThemeProvider>
          <MemoryRouter>
            <DevComponents />
          </MemoryRouter>
        </ThemeProvider>
      );
      expect(screen.getByText('Shared components')).toBeInTheDocument();
    });
  }
});