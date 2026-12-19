import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import MoneyInput from '../components/MoneyInput';

describe('MoneyInput', () => {
  it('keeps the typed text visible and reports the parsed number', async () => {
    const onValueChange = vi.fn();
    render(<MoneyInput aria-label="Max price" onValueChange={onValueChange} />);
    const input = screen.getByLabelText('Max price');

    await userEvent.type(input, '2.5m');

    expect(input).toHaveValue('2.5m');
    expect(onValueChange).toHaveBeenLastCalledWith(2500000, 'valid');
  });

  it('shows an inline message and reports no value for text it cannot parse', async () => {
    const onValueChange = vi.fn();
    render(<MoneyInput aria-label="Max price" onValueChange={onValueChange} />);
    const input = screen.getByLabelText('Max price');

    await userEvent.type(input, 'abc');

    expect(input).toHaveValue('abc');
    expect(screen.getByRole('alert')).toHaveTextContent(/500, 500k or 2\.5m/i);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(onValueChange).toHaveBeenLastCalledWith(null, 'invalid');
    expect(onValueChange).not.toHaveBeenCalledWith(expect.any(Number), expect.anything());
  });

  it('clears the message and reports an empty field when the text is emptied', async () => {
    const onValueChange = vi.fn();
    render(<MoneyInput aria-label="Max price" onValueChange={onValueChange} />);
    const input = screen.getByLabelText('Max price');

    await userEvent.type(input, '1b');
    expect(onValueChange).toHaveBeenLastCalledWith(1e9, 'valid');

    await userEvent.clear(input);
    expect(onValueChange).toHaveBeenLastCalledWith(null, 'empty');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('accepts a negative amount', async () => {
    const onValueChange = vi.fn();
    render(<MoneyInput aria-label="Min profit" onValueChange={onValueChange} />);

    await userEvent.type(screen.getByLabelText('Min profit'), '-500k');

    expect(onValueChange).toHaveBeenLastCalledWith(-500000, 'valid');
  });

  it('rounds a fractional amount to whole gp unless allowDecimals is set', async () => {
    const whole = vi.fn();
    const { rerender } = render(<MoneyInput aria-label="Amount" onValueChange={whole} />);
    const input = screen.getByLabelText('Amount');
    await userEvent.type(input, '19.5');
    expect(whole).toHaveBeenLastCalledWith(20, 'valid');

    const decimals = vi.fn();
    rerender(<MoneyInput aria-label="Amount" onValueChange={decimals} allowDecimals />);
    await userEvent.clear(input);
    await userEvent.type(input, '19.5');
    expect(decimals).toHaveBeenLastCalledWith(19.5, 'valid');
  });

  it('shows a page-found problem through the same message and aria wiring', async () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <MoneyInput aria-label="Charge cost" onValueChange={onValueChange} errorText="Too large." />
    );
    const input = screen.getByLabelText('Charge cost');
    expect(screen.getByRole('alert')).toHaveTextContent('Too large.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toMatch(/-error$/);

    // A parse problem wins while both stand, and clearing the page's problem
    // (errorText null) leaves the field clean again.
    await userEvent.type(input, 'x');
    expect(screen.getByRole('alert')).toHaveTextContent(/500, 500k or 2\.5m/i);
    rerender(<MoneyInput aria-label="Charge cost" onValueChange={onValueChange} />);
    await userEvent.clear(input);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('points the described-by attribute at the page\'s own description too', async () => {
    render(
      <div>
        <MoneyInput aria-label="Charge cost" aria-describedby="the-hint" onValueChange={vi.fn()} />
        <p id="the-hint">The hint.</p>
      </div>
    );
    const input = screen.getByLabelText('Charge cost');
    expect(input.getAttribute('aria-describedby')).toBe('the-hint');

    await userEvent.type(input, 'x');
    expect(input.getAttribute('aria-describedby')).toMatch(/^\S+-error the-hint$/);
  });

  it('forwards its ref to the input, so a page can refocus it', async () => {
    const ref = createRef();
    render(<MoneyInput ref={ref} aria-label="Charge cost" onValueChange={vi.fn()} />);
    expect(ref.current).toBe(screen.getByLabelText('Charge cost'));

    ref.current.focus();
    expect(screen.getByLabelText('Charge cost')).toHaveFocus();
  });
});
