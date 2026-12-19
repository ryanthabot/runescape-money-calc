import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from '../components/Dashboard';
import { ThemeProvider } from '../context/ThemeContext';

const NAV_LINKS = [
  'Search', 'Saved', 'Frequent', 'Collections',
  'Methods', 'Guides', 'Screener', 'High Alch', 'Shop Deals', 'My Methods', 'Calculators',
];

// The navigation answers the vision's three questions, one group each
// (docs/design/direction.md): what is it worth, how do I make money, how am I doing.
const NAV_GROUPS = [
  ['Market', ['Search', 'Screener', 'High Alch', 'Shop Deals']],
  ['Money making', ['Methods', 'Guides', 'Calculators', 'My Methods']],
  ['Yours', ['Saved', 'Frequent', 'Collections']],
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

  it('groups the navigation by the question it answers, in that order', () => {
    renderDashboard();
    const nav = getNav();
    const labels = within(nav)
      .getAllByText(/^(Market|Money making|Yours)$/)
      .map((label) => label.textContent);
    expect(labels).toEqual(NAV_GROUPS.map(([label]) => label));
    for (const [label, links] of NAV_GROUPS) {
      const group = within(nav).getByText(label).closest('.nav-group');
      expect(group, `group ${label}`).not.toBeNull();
      for (const link of links) {
        expect(within(group).getByRole('link', { name: link })).toBeInTheDocument();
      }
    }
  });

  it('names Quick find from its visible text, so the name always matches what is on screen', () => {
    renderDashboard();
    const trigger = screen.getByRole('button', { name: 'Quick find' });
    // An aria-label that left out the visible "Ctrl K" failed axe's
    // label-content-name-mismatch on every page.
    expect(trigger).not.toHaveAttribute('aria-label');
    expect(trigger).toHaveTextContent('Quick find');
    expect(trigger).toHaveAttribute('aria-keyshortcuts', 'Control+K');
    expect(within(trigger).getByText('Ctrl K')).toHaveAttribute('aria-hidden', 'true');
  });

  it('offers a skip link whose target is the page content', () => {
    renderDashboard();
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(skip).toHaveAttribute('href', '#main-content');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    expect(screen.getByRole('main')).toHaveAttribute('tabindex', '-1');
  });

  it('marks exactly one item active in the whole shell, footer included', () => {
    renderDashboard('/settings');
    const active = document.querySelectorAll('.sidebar .nav-item.active');
    expect(active).toHaveLength(1);
    expect(active[0]).toHaveTextContent('Settings');
    expect(active[0]).toHaveAttribute('href', '/settings');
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
