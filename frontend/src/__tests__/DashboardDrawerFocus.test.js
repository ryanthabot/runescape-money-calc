import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from '../components/Dashboard';
import ConfirmModal from '../components/ConfirmModal';
import { ThemeProvider } from '../context/ThemeContext';

// The shell reads the app's data status for its footer chip: every api
// function is stubbed through the helper, so no test ever reaches a backend.
vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

function renderDashboard(children = <p>Page content</p>) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/search']}>
        <Dashboard>{children}</Dashboard>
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

  // The palette (and any Modal) carries aria-modal and sits above the drawer;
  // its own listener owns Escape, so the drawer behind it must keep still.
  it('stays open when Escape closes the Quick find palette above it', async () => {
    renderDashboard();
    await userEvent.click(openToggle());
    await userEvent.click(screen.getByRole('button', { name: 'Quick find' }));

    const palette = screen.getByRole('dialog', { name: 'Global search' });
    expect(sidebar()).not.toHaveAttribute('inert');

    await userEvent.keyboard('{Escape}');
    expect(palette).not.toBeInTheDocument();
    // The drawer is still open and still holds the focus.
    expect(sidebar()).not.toHaveAttribute('inert');
    expect(sidebar()).toContainElement(document.activeElement);

    // With the palette gone, the next Escape dismisses the drawer itself.
    await userEvent.keyboard('{Escape}');
    expect(openToggle()).toHaveFocus();
  });

  it('stays open when Escape closes a confirm dialog above it', async () => {
    // A page's own confirm dialog (ConfirmModal over the shared Modal) opened
    // while the drawer is up.
    function ModalOpener() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Open confirm</button>
          {open && (
            <ConfirmModal
              title="Remove saved item?"
              message="This cannot be undone."
              onConfirm={() => setOpen(false)}
              onCancel={() => setOpen(false)}
            />
          )}
        </>
      );
    }
    renderDashboard(<ModalOpener />);
    await userEvent.click(openToggle());
    await userEvent.click(screen.getByRole('button', { name: 'Open confirm' }));

    const dialog = screen.getByRole('alertdialog', { name: 'Remove saved item?' });
    expect(dialog).toContainElement(document.activeElement);

    await userEvent.keyboard('{Escape}');
    expect(dialog).not.toBeInTheDocument();
    // The drawer is still open — the dialog above owned that Escape. The
    // modal hands the focus back to the control that opened it (its own
    // rule); only the drawer's own closes move the drawer's focus.
    expect(sidebar()).not.toHaveAttribute('inert');
    expect(screen.getByRole('button', { name: 'Open confirm' })).toHaveFocus();
  });

  it('leaves Tab to the palette while it is open above the drawer', async () => {
    renderDashboard();
    await userEvent.click(openToggle());
    await userEvent.click(screen.getByRole('button', { name: 'Quick find' }));

    // A script (or a dialog's own focus guard) has put the focus on the
    // drawer's last control while the palette is up: the drawer's trap must
    // not act on Tab — the palette above owns the keyboard, and cycling here
    // would yank focus out from under it.
    const last = screen.getByRole('button', { name: 'Switch to light mode' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(last).toHaveFocus();
  });

  it('sends focus into the page when a nav link closes the drawer', async () => {
    renderDashboard();
    await userEvent.click(openToggle());
    await userEvent.click(screen.getByRole('link', { name: 'Methods' }));

    // The drawer closed, but this was a navigation: the focus follows the
    // user into the page, it does not go back to the menu toggle.
    expect(sidebar()).toHaveAttribute('inert');
    expect(document.getElementById('main-content')).toHaveFocus();
  });
});
