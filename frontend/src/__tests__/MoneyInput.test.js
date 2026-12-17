import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MoneyInput from '../components/MoneyInput';

describe('MoneyInput', () => {
  it('keeps the typed text visible and reports the parsed number', async () => {
    const onValueChange = vi.fn();
    render(<MoneyInput aria-label="Max price" onValueChange={onValueChange} />);
    const input = screen.getByLabelText('Max price');

    await userEvent.type(input, '2.5m');

    expect(input).toHaveValue('2.5m');
    expect(onValueChange).toHaveBeenLastCalledWith(2500000);
  });

  it('shows an inline message and reports no value for text it cannot parse', async () => {
    const onValueChange = vi.fn();
    render(<MoneyInput aria-label="Max price" onValueChange={onValueChange} />);
    const input = screen.getByLabelText('Max price');

    await userEvent.type(input, 'abc');

    expect(input).toHaveValue('abc');
    expect(screen.getByRole('alert')).toHaveTextContent(/500, 500k or 2\.5m/i);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(onValueChange).toHaveBeenLastCalledWith(null);
    expect(onValueChange).not.toHaveBeenCalledWith(expect.any(Number));
  });

  it('clears the message and reports null again when the text is emptied', async () => {
    const onValueChange = vi.fn();
    render(<MoneyInput aria-label="Max price" onValueChange={onValueChange} />);
    const input = screen.getByLabelText('Max price');

    await userEvent.type(input, '1b');
    expect(onValueChange).toHaveBeenLastCalledWith(1e9);

    await userEvent.clear(input);
    expect(onValueChange).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('accepts a negative amount', async () => {
    const onValueChange = vi.fn();
    render(<MoneyInput aria-label="Min profit" onValueChange={onValueChange} />);

    await userEvent.type(screen.getByLabelText('Min profit'), '-500k');

    expect(onValueChange).toHaveBeenLastCalledWith(-500000);
  });
});
