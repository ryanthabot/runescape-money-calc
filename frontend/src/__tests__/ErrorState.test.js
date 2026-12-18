import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ErrorState from '../components/ErrorState';

describe('ErrorState', () => {
  it('calls onRetry from click and Enter', async () => {
    const onRetry = vi.fn();
    render(<ErrorState message="Boom" onRetry={onRetry} />);
    expect(screen.getByText('Boom')).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Retry' });
    await userEvent.click(btn);
    expect(onRetry).toHaveBeenCalledTimes(1);
    btn.focus();
    await userEvent.keyboard('{Enter}');
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('always shows Retry, whatever label aliases are passed', () => {
    render(
      <ErrorState
        message="Boom"
        onRetry={() => {}}
        retryLabel="Try again"
        retryText="Reload"
        buttonLabel="Go"
      />
    );
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Go' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
