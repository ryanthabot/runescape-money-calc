import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from '../components/Dashboard';
import { ThemeProvider } from '../context/ThemeContext';

const NAV_LINKS = [
  'Search', 'Saved', 'Frequent', 'Collections',
  'Methods', 'Guides', 'Screener', 'High Alch', 'Shop Deals', 'My Methods',
];

function renderDashboard(route = '/search') {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[route]}>
        <Dashboard>
          <p>Page content</p>
        </Dashboard>
      </MemoryRouter>
    </ThemeProvider>
  );
}

function getNav() {
  return screen.getByRole('navigation', { name: 'Main navigation' });
}

describe('Dashboard', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('renders every navigation link and the page content', () => {
    renderDashboard();
    const nav = getNav();
    NAV_LINKS.forEach((link) => {
      expect(within(nav).getByRole('link', { name: link })).toBeInTheDocument();
    });
    expect(screen.getByRole('main')).toHaveTextContent('Page content');
  });

  it('marks the current route link as active and the others not', () => {
    renderDashboard('/search');
    const nav = getNav();
    expect(within(nav).getByRole('link', { name: 'Search' })).toHaveClass('active');
    expect(within(nav).getByRole('link', { name: 'Saved' })).not.toHaveClass('active');
  });

  it('opens the drawer from the menu toggle and closes it on Escape', async () => {
    renderDashboard();
    const toggle = screen.getByRole('button', { name: 'Open navigation menu' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(toggle);
    const closeToggle = screen.getByRole('button', { name: 'Close navigation menu' });
    expect(closeToggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('.sidebar-backdrop')).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Open navigation menu' })).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('.sidebar-backdrop')).not.toBeInTheDocument();
  });

  it('closes the drawer when the backdrop is pressed', async () => {
    renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    expect(screen.getByRole('button', { name: 'Close navigation menu' })).toHaveAttribute('aria-expanded', 'true');
    const backdrop = document.querySelector('.sidebar-backdrop');
    expect(backdrop).toBeInTheDocument();

    // The backdrop closes the drawer on mouse down, not on click.
    fireEvent.mouseDown(backdrop);

    expect(document.querySelector('.sidebar-backdrop')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open navigation menu' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes the drawer when a navigation link is clicked', async () => {
    renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    expect(screen.getByRole('button', { name: 'Close navigation menu' })).toBeInTheDocument();

    await userEvent.click(within(getNav()).getByRole('link', { name: 'Saved' }));
    expect(screen.getByRole('button', { name: 'Open navigation menu' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('links to Settings from the sidebar footer, above the theme toggle', () => {
    renderDashboard();
    const footer = document.querySelector('.sidebar-footer');
    const settingsLink = within(footer).getByRole('link', { name: 'Settings' });
    expect(settingsLink).toHaveAttribute('href', '/settings');
    expect(footer.firstElementChild).toBe(settingsLink);
    expect(within(footer).getByRole('button', { name: 'Switch to light mode' })).toBeInTheDocument();
  });

  it('toggles the theme and its label', async () => {
    renderDashboard();
    // ThemeProvider defaults to dark, so the toggle offers switching to light.
    const toggle = screen.getByRole('button', { name: 'Switch to light mode' });
    expect(toggle).toHaveTextContent('Light Mode');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');

    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Switch to dark mode' })).toHaveTextContent('Dark Mode');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });
});
