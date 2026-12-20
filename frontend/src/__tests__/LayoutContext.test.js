import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Component } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  LayoutProvider, useLayout, useAppLayout, LAYOUTS, LAYOUT_STORAGE_KEY, normaliseLayout,
} from '../context/LayoutContext';

function LayoutProbe() {
  const { layout, setLayout, layouts } = useLayout();
  return (
    <div>
      <span data-testid="layout">{layout}</span>
      <span data-testid="layout-count">{layouts.length}</span>
      {layouts.map((option) => (
        <button key={option.id} type="button" onClick={() => setLayout(option.id)}>
          {`Use ${option.id}`}
        </button>
      ))}
      <button type="button" onClick={() => setLayout('bogus')}>Use bogus</button>
    </div>
  );
}

function AppLayoutProbe() {
  const layout = useAppLayout();
  return <span data-testid="app-layout">{layout}</span>;
}

function OutsideProbe() {
  useLayout();
  return null;
}

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return <span data-testid="error">{this.state.error.message}</span>;
    }
    return this.props.children;
  }
}

function renderWithProvider() {
  return render(
    <LayoutProvider>
      <LayoutProbe />
    </LayoutProvider>
  );
}

describe('LayoutContext', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-layout');
  });

  it('defaults to cards when nothing is saved', () => {
    renderWithProvider();
    expect(screen.getByTestId('layout')).toHaveTextContent('cards');
    expect(screen.getByTestId('layout-count')).toHaveTextContent(String(LAYOUTS.length));
    expect(document.documentElement).toHaveAttribute('data-layout', 'cards');
  });

  it('restores the saved layout from localStorage', async () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, 'panels');
    renderWithProvider();
    expect(screen.getByTestId('layout')).toHaveTextContent('panels');
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-layout', 'panels'));
  });

  it('falls back to cards for an unknown stored value', () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, 'neon');
    renderWithProvider();
    expect(screen.getByTestId('layout')).toHaveTextContent('cards');
    expect(document.documentElement).toHaveAttribute('data-layout', 'cards');
    expect(normaliseLayout('neon')).toBe('cards');
  });

  it('setLayout saves the choice and applies it to the document', async () => {
    renderWithProvider();
    await userEvent.click(screen.getByRole('button', { name: 'Use ledger' }));
    expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBe('ledger');
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-layout', 'ledger'));
  });

  it('ignores a layout it does not know', async () => {
    renderWithProvider();
    await userEvent.click(screen.getByRole('button', { name: 'Use bogus' }));
    expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBeNull();
    expect(document.documentElement).toHaveAttribute('data-layout', 'cards');
  });

  it('throws when used outside the provider', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary>
        <OutsideProbe />
      </ErrorBoundary>
    );
    expect(screen.getByTestId('error')).toHaveTextContent('useLayout must be used within a LayoutProvider');
    consoleError.mockRestore();
  });

  it('useAppLayout answers the shell’s layout, and the default outside the shell', () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, 'ledger');
    const { unmount } = render(
      <LayoutProvider>
        <AppLayoutProbe />
      </LayoutProvider>
    );
    expect(screen.getByTestId('app-layout')).toHaveTextContent('ledger');
    unmount();

    // A shared part rendered on its own (a component test) is in the default.
    render(<AppLayoutProbe />);
    expect(screen.getByTestId('app-layout')).toHaveTextContent('cards');
  });
});
