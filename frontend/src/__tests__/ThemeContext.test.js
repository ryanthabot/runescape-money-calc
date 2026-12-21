import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, useTheme } from '../context/ThemeContext';

const STORAGE_KEY = 'runescape-calc-theme';

function ThemeProbe() {
  const { theme, toggleTheme } = useTheme();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <button type="button" onClick={toggleTheme}>
        Toggle theme
      </button>
    </div>
  );
}

function renderWithProvider() {
  return render(
    <ThemeProvider>
      <ThemeProbe />
    </ThemeProvider>
  );
}

describe('ThemeContext', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('defaults to dark when nothing is saved', () => {
    renderWithProvider();
    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('restores the saved theme from localStorage', () => {
    localStorage.setItem(STORAGE_KEY, 'light');
    renderWithProvider();
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('persists a toggle to localStorage and the document', async () => {
    renderWithProvider();
    await userEvent.click(screen.getByRole('button', { name: 'Toggle theme' }));
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  // The Settings page names each theme (section 6.20): setTheme sets one by
  // name, where toggleTheme only flips.
  describe('setTheme', () => {
    function ThemeSetter() {
      const { theme, setTheme } = useTheme();
      return (
        <div>
          <span data-testid="theme">{theme}</span>
          <button type="button" onClick={() => setTheme('light')}>
            Set light
          </button>
          <button type="button" onClick={() => setTheme('dark')}>
            Set dark
          </button>
          <button type="button" onClick={() => setTheme('neon')}>
            Set neon
          </button>
          <button type="button" onClick={() => setTheme(undefined)}>
            Set nothing
          </button>
        </div>
      );
    }

    it('sets a theme by name, persists it and puts it on the document', async () => {
      render(
        <ThemeProvider>
          <ThemeSetter />
        </ThemeProvider>
      );
      await userEvent.click(screen.getByRole('button', { name: 'Set light' }));
      expect(screen.getByTestId('theme')).toHaveTextContent('light');
      expect(localStorage.getItem(STORAGE_KEY)).toBe('light');
      expect(document.documentElement).toHaveAttribute('data-theme', 'light');

      await userEvent.click(screen.getByRole('button', { name: 'Set dark' }));
      expect(screen.getByTestId('theme')).toHaveTextContent('dark');
      expect(localStorage.getItem(STORAGE_KEY)).toBe('dark');
      expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    });

    it('changes nothing for a name that is not a theme', async () => {
      render(
        <ThemeProvider>
          <ThemeSetter />
        </ThemeProvider>
      );
      await userEvent.click(screen.getByRole('button', { name: 'Set light' }));
      await userEvent.click(screen.getByRole('button', { name: 'Set neon' }));
      await userEvent.click(screen.getByRole('button', { name: 'Set nothing' }));
      expect(screen.getByTestId('theme')).toHaveTextContent('light');
      expect(localStorage.getItem(STORAGE_KEY)).toBe('light');
      expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    });
  });
});
