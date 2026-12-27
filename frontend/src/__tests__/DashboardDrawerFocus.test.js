import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from '../components/Dashboard';
import { ThemeProvider } from '../context/ThemeContext';

// The shell reads the app's data status for its footer chip: every api
// function is stubbed through the helper, so no test ever reaches a backend.
vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

function renderDashboard() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/search']}>
        <Dashboard>
          <p>Page content</p>
        </Dashboard>
      </MemoryRouter>
    </ThemeProvider>
  );
}

const sidebar = () => document.getElementById('app-sidebar');
const openToggle = () => screen.getByRole('button', { name: 'Open navigation menu' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the navigation drawer’s focus', () => {
  it('is inert while closed, so it takes no tab stop, and available once open', async () => {
    renderDashboard();
    expect(sidebar()).toHaveAttribute('inert');
    await userEvent.click(openToggle());
    expect(sidebar()).not.toHaveAttribute('inert');
  });

  it('moves focus into the drawer when it opens', async () => {
    renderDashboard();
    await userEvent.click(openToggle());
    expect(sidebar()).toContainElement(document.activeElement);
  });

  it('keeps Tab inside the open drawer, forwards and backwards', async () => {
    renderDashboard();
    await userEvent.click(openToggle());

    // The theme toggle is the drawer's last control: Tab must wrap, not leave.
    screen.getByRole('button', { name: 'Switch to light mode' }).focus();
    await userEvent.tab();
    expect(sidebar()).toContainElement(document.activeElement);

    // Quick find is its first: Shift+Tab must wrap to the last.
    screen.getByRole('button', { name: 'Quick find' }).focus();
    await userEvent.tab({ shift: true });
    expect(sidebar()).toContainElement(document.activeElement);
  });

  it('returns focus to the menu toggle when the drawer closes', async () => {
    renderDashboard();
    const toggle = openToggle();
    await userEvent.click(toggle);
    screen.getByRole('button', { name: 'Switch to light mode' }).focus();

    await userEvent.keyboard('{Escape}');
    expect(toggle).toHaveFocus();
  });

  it('traps nothing above the drawer breakpoint, where the sidebar is permanent', async () => {
    // A wide window: the media query does not match, so the sidebar is the
    // desktop navigation, never a trap (and never inert).
    vi.stubGlobal('matchMedia', (query) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    }));
    renderDashboard();
    expect(sidebar()).not.toHaveAttribute('inert');

    await userEvent.click(openToggle());
    screen.getByRole('button', { name: 'Switch to light mode' }).focus();
    await userEvent.tab();
    expect(sidebar()).not.toContainElement(document.activeElement);
  });
});
